import { compressPptxDownload, compressionHeaders, COMPRESSION_EXPOSE_HEADERS } from "@/services/documents/pptx-compression";
import { NextRequest, NextResponse } from "next/server";
import { pptxSessionStore } from "@/services/documents/pptx-session-store";
import { pptxTranslatorService, PptxSlideData, formatSopFileName, PptxTranslationMode } from "@/services/documents/pptx-translator";
import { recordTranslationSession, getTranslationSessionById } from "@/services/translation/translation-memory";
import { harvestTerminologyFromSlides } from "@/services/translation/harvester";

function buildContentDisposition(filename: string): string {
  const asciiFallback = filename.replace(/[^\x20-\x7E]/g, "_").replace(/"/g, '\\"');
  const utf8Encoded = encodeURIComponent(filename).replace(/['()]/g, escape).replace(/\*/g, "%2A");
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${utf8Encoded}`;
}

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");

    if (!id) {
      return NextResponse.json({ error: "Missing session ID" }, { status: 400 });
    }

    const session = pptxSessionStore.get(id);
    if (!session || !session.translatedBuffer) {
      return NextResponse.json({ error: "Session or translated file not found" }, { status: 404 });
    }

    const downloadName = formatSopFileName(session.fileName, session.targetLanguage);
    const compressed = await compressPptxDownload(session.translatedBuffer);

    return new Response(compressed.buffer as any, {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "Content-Disposition": buildContentDisposition(downloadName),
        ...compressionHeaders(compressed.stats),
        "Access-Control-Expose-Headers": COMPRESSION_EXPOSE_HEADERS,
        "Cache-Control": "no-store",
      },
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const contentType = req.headers.get("content-type") || "";
    let sessionId: string | null = null;
    let slides: PptxSlideData[] = [];
    let fileBuffer: Buffer | null = null;
    let fileName = "presentation.pptx";
    let sourceLanguage: string | undefined;
    let targetLanguage: string | undefined;

    let mode: PptxTranslationMode | undefined = undefined;

    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      sourceLanguage = String(formData.get("sourceLanguage") || "") || undefined;
      targetLanguage = String(formData.get("targetLanguage") || "") || undefined;
      sessionId = formData.get("id") as string | null;
      mode = (formData.get("mode") as PptxTranslationMode) || undefined;
      const slidesJson = formData.get("slides") as string | null;
      if (slidesJson) {
        slides = JSON.parse(slidesJson);
      }
      const file = formData.get("file") as File | null;
      if (file) {
        fileName = file.name;
        fileBuffer = Buffer.from(await file.arrayBuffer());
      }
    } else {
      const body = await req.json();
      sourceLanguage = body.sourceLanguage;
      targetLanguage = body.targetLanguage;
      sessionId = body.id || null;
      mode = (body.mode as PptxTranslationMode) || undefined;
      slides = body.slides || [];
      if (body.fileName) fileName = body.fileName;
      if (body.fileBase64) {
        fileBuffer = Buffer.from(body.fileBase64, "base64");
      }
    }

    let originalBuffer: Buffer | null = fileBuffer;
    let session = sessionId ? pptxSessionStore.get(sessionId) : null;

    if (session) {
      if (!originalBuffer) originalBuffer = session.originalBuffer;
      fileName = session.fileName;
    }

    if (!originalBuffer) {
      return NextResponse.json(
        { error: "Session expired or file not found. Please re-upload your presentation." },
        { status: 404 }
      );
    }

    const finalMode = mode || session?.mode || "ipqc_bilingual";
    const previousLog = sessionId ? getTranslationSessionById(sessionId) : null;
    sourceLanguage = session?.sourceLanguage || previousLog?.sourceLanguage || sourceLanguage || "vi";
    targetLanguage = session?.targetLanguage || previousLog?.targetLanguage || targetLanguage || "en";
    const previousPairs = new Map(previousLog?.slides.flatMap((s) => s.pairs).map((p) => [p.id, p]) || []);
    const baseline = new Map(session?.slides.flatMap((s) => s.paragraphs).map((p) => [p.id, p]) || []);
    const userCorrectedIds = slides.flatMap((s) => s.paragraphs).filter((p) => {
      const prior = previousPairs.get(p.id);
      const before = baseline.get(p.id);
      const sameSource = (before?.originalText || prior?.sourceText) === p.originalText;
      const initial = before?.translatedText || prior?.translatedText;
      return Boolean(sameSource && p.translatedText?.trim() && (prior?.userCorrected || (initial && initial !== p.translatedText)));
    }).map((p) => p.id);

    // Rebuild translated PPTX with latest slide texts and selected mode
    let downloadAudit: { passed: boolean; remainingCount: number; terminologyConflictCount: number; qualityIssueCount: number } | undefined;
    const rebuiltBuffer = await pptxTranslatorService.rebuildWithTranslations(
      originalBuffer,
      slides,
      finalMode,
      fileName,
      targetLanguage,
      undefined,
      (report) => { downloadAudit = { passed: report.passed, remainingCount: report.untranslatedRemaining?.length || 0, terminologyConflictCount: report.terminologyConsistency?.groups.length || 0, qualityIssueCount: report.translationQuality?.issues.length || 0 }; }
    );

    const compressed = await compressPptxDownload(rebuiltBuffer);

    // If session exists, update it
    if (session) {
      session.translatedBuffer = compressed.buffer;
      session.slides = slides;
      session.mode = finalMode;
      pptxSessionStore.set(session.id, session);
    }

    // Auto-sync customized reviewer translations into Translation Memory
    try {
      recordTranslationSession(
        sessionId || `custom_${Date.now()}`,
        fileName,
        slides,
        finalMode,
        sourceLanguage,
        targetLanguage,
        0,
        userCorrectedIds
      );
      harvestTerminologyFromSlides(slides, fileName, sourceLanguage, targetLanguage);
    } catch (tmErr) {
      console.warn("[DownloadPPTX] Failed to sync custom edits to TM:", tmErr);
    }

    const downloadName = formatSopFileName(fileName, targetLanguage);

    return new Response(compressed.buffer as any, {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "Content-Disposition": buildContentDisposition(downloadName),
        ...compressionHeaders(compressed.stats),
        "Cache-Control": "no-store",
        "X-Postflight-Passed": String(downloadAudit?.passed ?? false),
        "X-Audit-Unhandled-Count": String(downloadAudit?.remainingCount ?? 0),
        "X-Translation-Quality-Issue-Count": String(downloadAudit?.qualityIssueCount ?? 0),
        "X-Terminology-Conflict-Count": String(downloadAudit?.terminologyConflictCount ?? 0),
        "Access-Control-Expose-Headers": `X-Postflight-Passed, X-Audit-Unhandled-Count, X-Terminology-Conflict-Count, X-Translation-Quality-Issue-Count, ${COMPRESSION_EXPOSE_HEADERS}`,
      },
    });
  } catch (err: any) {
    console.error("Download route error:", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
