import { compressPptxDownload, compressionHeaders, COMPRESSION_EXPOSE_HEADERS } from "@/services/documents/pptx-compression";
import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { pptxTranslatorService, PptxSlideData, PptxExtractionStats } from "@/services/documents/pptx-translator";
import { db } from "@/services/database/db";
import { verifySessionToken } from "@/services/security/auth";
import { getTranslationProvider } from "@/services/translation";
import { GoogleTranslationProvider } from "@/services/translation/google";
import { GeminiTranslationProvider } from "@/services/translation/gemini";
import { AntigravityCliTranslationProvider } from "@/services/translation/antigravity";

import { pptxSessionStore, PptxSession } from "@/services/documents/pptx-session-store";
import { recordTranslationSession } from "@/services/translation/translation-memory";
import { applyPptxAuditSuggestions } from "@/services/translation/pptx-smart-audit";
import { harvestTerminologyFromSlides } from "@/services/translation/harvester";
import { auditPptxGaps, runAiDeepAudit } from "@/services/translation/smart-detector";
import { auditAndRepairPptxPostFlight } from "@/services/qa/pptx-postflight-gate";

export async function POST(req: NextRequest) {
  const startTime = Date.now();
  pptxSessionStore.cleanup();

  try {
    const token =
      req.cookies.get("secure_session")?.value ||
      req.headers.get("authorization")?.replace("Bearer ", "");
    const session = token ? verifySessionToken(token) : null;

    const userEmail = session?.email || "anonymous@secure.local";
    const userId = session?.id || "anonymous";

    const formData = await req.formData();
    const file = formData.get("file") as File | null;
    const action = (formData.get("action") as string) || "translate"; // "crawl" | "translate" | "audit"
    const sourceLanguage = (formData.get("sourceLanguage") as string) || "vi";
    const targetLanguage = (formData.get("targetLanguage") as string) || "en";
    const providerType = formData.get("provider") as string | null;
    const mode = ((formData.get("mode") as string) || "ipqc_bilingual") as any;
    const stage = (formData.get("stage") as string) || "auto";
    const translateMissingOnly = formData.get("translateMissingOnly") === "true";
    const selectedUnitIdsRaw = formData.get("selectedUnitIds") as string | null;
    let selectedUnitIds: string[] | undefined;
    if (selectedUnitIdsRaw) {
      try {
        selectedUnitIds = JSON.parse(selectedUnitIdsRaw);
        if (!Array.isArray(selectedUnitIds) || selectedUnitIds.some((id) => typeof id !== "string")) throw new Error("Invalid selection");
      } catch {
        return NextResponse.json({ error: "Danh sách vị trí đã chọn không hợp lệ. Hãy quét lại." }, { status: 400 });
      }
    }

    const customTranslationsRaw = formData.get("customTranslations") as string | null;
    let customTranslations: Record<string, string> | undefined;
    if (customTranslationsRaw) {
      try {
        customTranslations = JSON.parse(customTranslationsRaw);
      } catch {}
    }

    const customFontSizesRaw = formData.get("customFontSizes") as string | null;
    let customFontSizes: Record<string, number> | undefined;
    if (customFontSizesRaw) {
      try {
        customFontSizes = JSON.parse(customFontSizesRaw);
      } catch {}
    }

    const customSourceFixesRaw = formData.get("customSourceFixes") as string | null;
    let customSourceFixes: Record<string, string> | undefined;
    if (customSourceFixesRaw) {
      try {
        const parsed = JSON.parse(customSourceFixesRaw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const sanitized: Record<string, string> = {};
          const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
          for (const [k, v] of Object.entries(parsed)) {
            if (FORBIDDEN_KEYS.has(k) || typeof v !== "string") continue;
            const cleaned = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim();
            if (cleaned && cleaned.length <= 4000) {
              sanitized[k] = cleaned;
            }
          }
          if (Object.keys(sanitized).length > 0) {
            customSourceFixes = sanitized;
          }
        }
      } catch {}
    }

    const slideRange = (formData.get("slideRange") as string | null) || undefined;
    const selectedSlideIndicesRaw = formData.get("selectedSlideIndices") as string | null;
    let selectedSlideIndices: number[] | undefined;
    if (selectedSlideIndicesRaw) {
      try {
        selectedSlideIndices = JSON.parse(selectedSlideIndicesRaw);
      } catch {}
    }

    const viRefAction = ((formData.get("viRefAction") as string) || "duplicate") as "duplicate" | "overwrite" | "bilingual" | "keep";
    const slideViHandlingRaw = formData.get("slideViHandling") as string | null;
    let slideViHandling: Record<number, "duplicate" | "overwrite" | "bilingual" | "keep"> | undefined;
    if (slideViHandlingRaw) {
      try {
        slideViHandling = JSON.parse(slideViHandlingRaw);
      } catch {}
    }

    const sessionId = `pptx_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;

    if (action === "ai_deep_audit") {
      let auditReport = null;
      const reportJson = formData.get("auditReport");
      if (reportJson) {
        try {
          auditReport = JSON.parse(String(reportJson));
        } catch {}
      }

      // If auditReport wasn't provided directly, extract from file if provided
      if (!auditReport) {
        if (!file) {
          return NextResponse.json({ error: "Thiếu dữ liệu auditReport hoặc file PowerPoint (.pptx)." }, { status: 400 });
        }
        if (!file.name.toLowerCase().endsWith(".pptx")) {
          return NextResponse.json({ error: "Only .pptx PowerPoint presentations are supported" }, { status: 400 });
        }
        const arrayBuffer = await file.arrayBuffer();
        const buffer = Buffer.from(arrayBuffer);
        if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b || buffer[2] !== 0x03 || buffer[3] !== 0x04) {
          return NextResponse.json({ error: "Invalid PPTX file: invalid binary zip header" }, { status: 400 });
        }
        auditReport = await auditPptxGaps(buffer, file.name, {
          sourceLang: sourceLanguage,
          targetLang: targetLanguage,
          mode,
        });
      }

      if (!auditReport) {
        return NextResponse.json({ error: "Thiếu dữ liệu auditReport hoặc file PowerPoint." }, { status: 400 });
      }

      const settings = db.getSettings();
      const deepResult = await runAiDeepAudit(auditReport, {
        apiKey: settings.geminiApiKey || process.env.GEMINI_KEY || process.env.GEMINI_API_KEY,
        model: process.env.GEMINI_MODEL || settings.geminiModel || "gemini-3.5-flash-lite",
        sourceLang: sourceLanguage,
        targetLang: targetLanguage,
      });

      return NextResponse.json({
        success: true,
        sessionId,
        action: "ai_deep_audit",
        auditReport: deepResult.report,
        pairedCount: deepResult.pairedCount,
        immuneCount: deepResult.immuneCount,
        verifiedCount: deepResult.verifiedCount,
        error: deepResult.error,
      });
    }

    if (!file) {
      return NextResponse.json({ error: "No PowerPoint (.pptx) file provided" }, { status: 400 });
    }

    if (!file.name.toLowerCase().endsWith(".pptx")) {
      return NextResponse.json({ error: "Only .pptx PowerPoint presentations are supported" }, { status: 400 });
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    // Verify ZIP magic bytes (PK\x03\x04)
    if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b || buffer[2] !== 0x03 || buffer[3] !== 0x04) {
      return NextResponse.json({ error: "Invalid PPTX file: invalid binary zip header" }, { status: 400 });
    }

    if (action === "apply_audit") {
      if (!Array.isArray(selectedUnitIds) || !selectedUnitIds.length || selectedUnitIds.some((id) => typeof id !== "string")) {
        return NextResponse.json({ error: "Chọn ít nhất một gợi ý để áp dụng." }, { status: 400 });
      }
      try {
        const expectedSuggestions = JSON.parse(String(formData.get("auditPreview") || "null"));
        const selectedIdSet = new Set(selectedUnitIds);
        if (
          !Array.isArray(expectedSuggestions) ||
          expectedSuggestions.length !== selectedIdSet.size ||
          expectedSuggestions.some(
            (u) =>
              !u ||
              typeof u.id !== "string" ||
              !selectedIdSet.has(u.id) ||
              typeof u.sourceText !== "string" ||
              typeof u.suggestedTranslation !== "string"
          )
        ) {
          return NextResponse.json({ error: "Thiếu nội dung xem trước. Hãy quét lại." }, { status: 400 });
        }

        const effectiveCustomTranslations: Record<string, string> = { ...(customTranslations || {}) };
        if (Array.isArray(expectedSuggestions)) {
          for (const u of expectedSuggestions) {
            if (u && u.id && u.suggestedTranslation && effectiveCustomTranslations[u.id] === undefined) {
              effectiveCustomTranslations[u.id] = u.suggestedTranslation;
            }
          }
        }

        let auditProvider = getTranslationProvider();
        if (providerType === "antigravity_cli") {
          auditProvider = new AntigravityCliTranslationProvider();
        } else if (providerType === "gemini") {
          const settings = db.getSettings();
          const geminiKey = settings.geminiApiKey || process.env.GEMINI_KEY || process.env.GEMINI_API_KEY;
          if (geminiKey) {
            auditProvider = new GeminiTranslationProvider(
              geminiKey,
              process.env.GEMINI_MODEL || settings.geminiModel || "gemini-3.5-flash-lite"
            );
          } else {
            auditProvider = new GoogleTranslationProvider();
          }
        } else if (providerType === "google_translate" || !auditProvider || auditProvider.name === "airgapped") {
          auditProvider = new GoogleTranslationProvider();
        }

        const translationResult = await pptxTranslatorService.translate(buffer, {
          sourceLanguage,
          targetLanguage,
          provider: auditProvider,
          mode,
          fileName: file.name,
          translateMissingOnly: true,
          selectedUnitIds,
          customTranslations: effectiveCustomTranslations,
          customSourceFixes,
          customFontSizes,
          viRefAction,
          slideViHandling,
        });

        // The service already audited only the requested scope. A second full-deck repair
        // would translate cells the user explicitly excluded.
        const postFlight = translationResult.postFlight || { passed: false, untranslatedRemaining: [] };
        const unhandledSlides = [...new Set(postFlight.untranslatedRemaining?.map((u: { slide: string; text: string }) => u.slide) || [])];

        const outputFileName = file.name.replace(/\.pptx$/i, "-audited.pptx");
        const asciiFallback = outputFileName.replace(/[^\x20-\x7E]/g, "_").replace(/"/g, '\\"');
        const utf8Encoded = encodeURIComponent(outputFileName).replace(/['()]/g, escape).replace(/\*/g, "%2A");

        const compressed = await compressPptxDownload(translationResult.translatedBuffer);
        return new Response(compressed.buffer as any, {
          headers: {
            "Content-Type": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            ...compressionHeaders(compressed.stats),
            "Cache-Control": "no-store",
            "X-Audit-Applied-Count": String(selectedUnitIds.length),
            "X-Audit-Unhandled-Count": String(postFlight.untranslatedRemaining?.length || 0),
            "X-Audit-Unhandled-Slides": JSON.stringify(unhandledSlides),
            "X-Postflight-Passed": String(postFlight.passed),
            "X-Translation-Quality-Issue-Count": String(translationResult.postFlight?.translationQuality?.issues.length || 0),
            "X-Terminology-Conflict-Count": String(translationResult.postFlight?.terminologyConsistency?.groups.length || 0),
            "X-Translation-Fallback-Notice": translationResult.fallbackNotice ? encodeURIComponent(translationResult.fallbackNotice) : "",
            "Access-Control-Expose-Headers": `X-Audit-Applied-Count, X-Audit-Unhandled-Count, X-Audit-Unhandled-Slides, X-Postflight-Passed, X-Terminology-Conflict-Count, X-Translation-Quality-Issue-Count, X-Translation-Fallback-Notice, ${COMPRESSION_EXPOSE_HEADERS}`,
            "Content-Disposition": `attachment; filename="${asciiFallback}"; filename*=UTF-8''${utf8Encoded}`,
          },
        });
      } catch (error: any) {
        return NextResponse.json({ error: error.message }, { status: 409 });
      }
    }

    if (action === "audit") {
      const auditReport = await auditPptxGaps(buffer, file.name, {
        sourceLang: sourceLanguage,
        targetLang: targetLanguage,
        mode,
      });

      return NextResponse.json({
        success: true,
        sessionId,
        fileName: file.name,
        action: "audit",
        auditReport,
      });
    }

    if (action === "crawl") {
      // Crawl only
      const crawled = await pptxTranslatorService.crawl(buffer, { includeMarkitdown: true });

      const pptxSession: PptxSession = {
        id: sessionId,
        fileName: file.name,
        originalBuffer: buffer,
        slides: crawled.slides,
        stats: crawled.stats,
        createdAt: Date.now(),
      };
      pptxSessionStore.set(sessionId, pptxSession);

      return NextResponse.json({
        success: true,
        sessionId,
        fileName: file.name,
        action: "crawl",
        stats: crawled.stats,
        slides: crawled.slides,
        imageShieldActive: true,
      });
    }

    // Full translation
    let provider = getTranslationProvider();
    if (providerType === "antigravity_cli") {
      provider = new AntigravityCliTranslationProvider();
    } else if (providerType === "gemini") {
      const settings = db.getSettings();
      const geminiKey = settings.geminiApiKey || process.env.GEMINI_KEY || process.env.GEMINI_API_KEY;
      if (geminiKey) {
        provider = new GeminiTranslationProvider(
          geminiKey,
          process.env.GEMINI_MODEL || settings.geminiModel || "gemini-3.5-flash-lite"
        );
      } else {
        console.warn("Gemini API key is not configured. Falling back to GoogleTranslationProvider with glossary.");
        provider = new GoogleTranslationProvider();
      }
    } else if (providerType === "google_translate" || !provider || provider.name === "airgapped") {
      provider = new GoogleTranslationProvider();
    }

    const wantStream =
      req.nextUrl.searchParams.get("stream") === "true" ||
      req.headers.get("accept")?.includes("text/event-stream");

    if (wantStream) {
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        async start(controller) {
          const sendEvent = (event: string, data: any) => {
            try {
              controller.enqueue(
                encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
              );
            } catch (e) {}
          };

          try {
            const translationResult = await pptxTranslatorService.translate(buffer, {
              sourceLanguage,
              targetLanguage,
              provider,
              mode,
              fileName: file.name,
              stage,
              translateMissingOnly,
              selectedUnitIds,
              slideRange,
              selectedSlideIndices,
              customTranslations,
              customSourceFixes,
              customFontSizes,
              viRefAction,
              slideViHandling,
              onProgress: (progressUpdate) => {
                sendEvent("progress", progressUpdate);
              },
            });

            const pptxSession: PptxSession = {
              id: sessionId,
              fileName: file.name,
              originalBuffer: buffer,
              translatedBuffer: translationResult.translatedBuffer,
              slides: translationResult.slides,
              stats: translationResult.stats,
              mode,
              sourceLanguage,
              targetLanguage,
              createdAt: Date.now(),
              unmappedTerms: translationResult.unmappedTerms || [],
            };
            pptxSessionStore.set(sessionId, pptxSession);

            db.addAuditLog({
              userId,
              userEmail,
              operation: "PPTX_TRANSLATED",
              status: translationResult.postFlight?.passed === false ? "WARNING" : "SUCCESS",
              durationMs: Date.now() - startTime,
              details: {
                fileName: file.name,
                totalSlides: translationResult.stats.totalSlides,
                totalParagraphs: translationResult.stats.totalParagraphs,
                totalImagesProtected: translationResult.stats.totalImagesProtected,
                imagesSentToAi: 0,
                sourceLanguage,
                targetLanguage,
              },
            });

            // Auto-harvest terminology pairs into database for continuous learning
            let harvestStats = { added: [] as any[], skipped: 0 };
            try {
              harvestStats = harvestTerminologyFromSlides(
                translationResult.slides,
                file.name,
                sourceLanguage,
                targetLanguage
              );
            } catch (hErr: any) {
              console.error("[TranslatePPTX] Auto-harvest error:", hErr);
            }

            // Record full bilingual session log in Translation Memory
            try {
              recordTranslationSession(
                sessionId,
                file.name,
                translationResult.slides,
                mode,
                sourceLanguage,
                targetLanguage,
                harvestStats.added.length
              );
            } catch (tmErr: any) {
              console.error("[TranslatePPTX] Translation memory log error:", tmErr);
            }

            sendEvent("complete", {
              success: true,
              sessionId,
              fileName: file.name,
              stats: translationResult.stats,
              slides: translationResult.slides,
              unmappedTerms: translationResult.unmappedTerms || [],
              durationMs: translationResult.durationMs,
              imageShieldActive: true,
              harvestedCount: harvestStats.added.length,
              downloadUrl: `/api/documents/translate-pptx/download?id=${sessionId}`,
              auditReport: translationResult.auditReport,
              aiStudioMetrics: translationResult.aiStudioMetrics,
              fallbackNotice: translationResult.fallbackNotice,
              postFlight: translationResult.postFlight,
            });
            controller.close();
          } catch (err: any) {
            console.error("PPTX streaming error:", err);
            sendEvent("error", { error: err.message || "Failed to translate presentation" });
            controller.close();
          }
        },
      });

      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          "Connection": "keep-alive",
        },
      });
    }

    const translationResult = await pptxTranslatorService.translate(buffer, {
      sourceLanguage,
      targetLanguage,
      provider,
      mode,
      fileName: file.name,
      stage,
      translateMissingOnly,
      selectedUnitIds,
      slideRange,
      selectedSlideIndices,
      customTranslations,
      customSourceFixes,
      customFontSizes,
      viRefAction,
      slideViHandling,
    });

    const pptxSession: PptxSession = {
      id: sessionId,
      fileName: file.name,
      originalBuffer: buffer,
      translatedBuffer: translationResult.translatedBuffer,
      slides: translationResult.slides,
      stats: translationResult.stats,
      mode,
      sourceLanguage,
      targetLanguage,
      createdAt: Date.now(),
      unmappedTerms: translationResult.unmappedTerms || [],
    };
    pptxSessionStore.set(sessionId, pptxSession);

    // Zero-Leak Audit Log
    db.addAuditLog({
      userId,
      userEmail,
      operation: "PPTX_TRANSLATED",
      status: translationResult.postFlight?.passed === false ? "WARNING" : "SUCCESS",
      durationMs: Date.now() - startTime,
      details: {
        fileName: file.name,
        totalSlides: translationResult.stats.totalSlides,
        totalParagraphs: translationResult.stats.totalParagraphs,
        totalImagesProtected: translationResult.stats.totalImagesProtected,
        imagesSentToAi: 0, // Explicit zero-leak proof
        sourceLanguage,
        targetLanguage,
      },
    });

    // Auto-harvest terminology pairs into database for continuous learning
    let harvestStats = { added: [] as any[], skipped: 0 };
    try {
      harvestStats = harvestTerminologyFromSlides(
        translationResult.slides,
        file.name,
        sourceLanguage,
        targetLanguage
      );
    } catch (hErr: any) {
      console.error("[TranslatePPTX] Auto-harvest error:", hErr);
    }

    // Record full bilingual session log in Translation Memory
    try {
      recordTranslationSession(
        sessionId,
        file.name,
        translationResult.slides,
        mode,
        sourceLanguage,
        targetLanguage,
        harvestStats.added.length
      );
    } catch (tmErr: any) {
      console.error("[TranslatePPTX] Translation memory log error:", tmErr);
    }

    return NextResponse.json({
      success: true,
      sessionId,
      fileName: file.name,
      stats: translationResult.stats,
      slides: translationResult.slides,
      unmappedTerms: translationResult.unmappedTerms || [],
      durationMs: translationResult.durationMs,
      imageShieldActive: true,
      harvestedCount: harvestStats.added.length,
      downloadUrl: `/api/documents/translate-pptx/download?id=${sessionId}`,
      auditReport: translationResult.auditReport,
      aiStudioMetrics: translationResult.aiStudioMetrics,
      fallbackNotice: translationResult.fallbackNotice,
      postFlight: translationResult.postFlight,
    });
  } catch (error: any) {
    console.error("PPTX translation error:", error);
    db.addAuditLog({
      userId: "unknown",
      userEmail: "unknown",
      operation: "PPTX_TRANSLATE_FAILED",
      status: "FAILURE",
      durationMs: Date.now() - startTime,
      errorCode: error.message,
    });

    return NextResponse.json(
      { error: error.message || "Failed to process and translate PowerPoint file" },
      { status: 500 }
    );
  }
}
