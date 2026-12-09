import {
  TranslationProvider,
  TranslationRequest,
  TranslationResponse,
  BatchTranslationRequest,
  BatchTranslationResponse,
} from "./types";
import { AirGappedTranslationProvider } from "./offline";
import { matchTerminology } from "../terminology/matcher";
import { enforceTerminologyCompliance } from "../terminology/enforcer";
import { adaptTermCasing, formatUppercaseStructure, normalizeSourcePunctuation } from "./casing";

/**
 * Google Translate Provider with Custom Glossary Enforcement
 * 
 * Combines Google's state-of-the-art Neural Machine Translation (NMT)
 * with strict adherence to custom approved terminology (e.g. Cuu-am-chan-kinh.xlsx).
 * 
 * Modes:
 * 1. Free instant Google Translation (Zero setup, 0 API key required)
 * 2. Enterprise Google Cloud Translation API (when apiKey is supplied)
 * 3. Automatic offline fallback to Air-Gapped CAT engine if network drops
 */
export class GoogleTranslationProvider implements TranslationProvider {
  name = "google_translate";
  private apiKey?: string;
  private fallbackProvider: AirGappedTranslationProvider;

  constructor(apiKey?: string) {
    this.apiKey = apiKey;
    this.fallbackProvider = new AirGappedTranslationProvider();
  }

  async translate(request: TranslationRequest): Promise<TranslationResponse> {
    const startTime = Date.now();
    // Pre-normalize source text punctuation (e.g. ".Do" -> ". Do", "thẳng,đường" -> "thẳng, đường")
    // while strictly safeguarding technical measurements (1.8m, 1.8mm, etc.)
    const sourceText = normalizeSourcePunctuation(request.sourceText);
    const hasViChars = /[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/i.test(sourceText);

    // The caller has selected the document direction. Never reverse it from a
    // text heuristic: bilingual slides contain English terms, and the old
    // heuristic could translate an EN-deck paragraph back into Vietnamese.
    const srcLang = request.sourceLanguage;
    const tgtLang = request.targetLanguage;

    try {
      // 1. Identify approved glossary terms to protect
      const approved = request.approvedTerminology || [];
      const matched = matchTerminology(sourceText, approved);
      
      // Sort matches from end to start so replacements don't invalidate indices
      const sortedMatches = [...matched].sort((a, b) => b.startIndex - a.startIndex);
      
      let workingText = sourceText;
      const locks: { placeholder: string; targetTerm: string }[] = [];

      for (let i = 0; i < sortedMatches.length; i++) {
        const m = sortedMatches[i];
        // Use non-translatable alphanumeric token that Google Translate preserves as-is
        const placeholder = `ZX${i}K`;
        locks.push({
          placeholder,
          targetTerm: m.entry.targetTerm,
        });

        // Defensive guard: ensure placeholder never directly glues to sentence-ending punctuation (.ZX1K),
        // which would cause Google's NMT sentence splitter to truncate decoding.
        const charBefore = m.startIndex > 0 ? workingText[m.startIndex - 1] : "";
        const charAfter = m.endIndex < workingText.length ? workingText[m.endIndex] : "";
        const prefix = /[.!?]/.test(charBefore) ? " " : "";
        const suffix = /[.!?]/.test(charAfter) ? " " : "";

        workingText = workingText.slice(0, m.startIndex) + prefix + placeholder + suffix + workingText.slice(m.endIndex);
      }

      // 2. Call Google Translate with timeout + dual-endpoint resilience
      const fetchWithTimeout = async (url: string, init: RequestInit, timeoutMs = 10_000): Promise<Response> => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          return await fetch(url, { ...init, signal: controller.signal });
        } finally {
          clearTimeout(timer);
        }
      };

      const browserHeaders = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Accept": "*/*",
      };

      let rawTranslated = "";
      if (this.apiKey) {
        // Official Google Cloud Translation API v2
        const res = await fetchWithTimeout(
          `https://translation.googleapis.com/language/translate/v2?key=${this.apiKey}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              q: workingText,
              source: srcLang,
              target: tgtLang,
              format: "text",
            }),
          }
        );
        if (!res.ok) {
          throw new Error(`Google Cloud API returned status ${res.status}`);
        }
        const data = await res.json();
        rawTranslated = data.data?.translations?.[0]?.translatedText || "";
      } else {
        // Dual free Google NMT endpoints: try gtx first (faster, higher reliability), then clients5 fallback
        let lastErr: Error | null = null;
        try {
          const gtxUrl = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${srcLang}&tl=${tgtLang}&dt=t&q=${encodeURIComponent(workingText)}`;
          const res = await fetchWithTimeout(gtxUrl, { headers: browserHeaders }, 10_000);
          if (!res.ok) {
            throw new Error(`Google GTX endpoint returned status ${res.status}`);
          }
          const json = await res.json();
          if (Array.isArray(json) && Array.isArray(json[0])) {
            rawTranslated = json[0]
              .map((seg: any) => (Array.isArray(seg) && typeof seg[0] === "string" ? seg[0] : ""))
              .join("");
          }
        } catch (gtxErr: any) {
          lastErr = gtxErr instanceof Error ? gtxErr : new Error(String(gtxErr));
        }

        if (!rawTranslated) {
          try {
            const url = `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=${srcLang}&tl=${tgtLang}&q=${encodeURIComponent(workingText)}`;
            const res = await fetchWithTimeout(url, { headers: browserHeaders }, 10_000);
            if (!res.ok) {
              throw new Error(`Google Translate endpoint returned status ${res.status}`);
            }
            const json = await res.json();
            rawTranslated = Array.isArray(json) ? json.filter(Boolean).join(" ") : String(json);
          } catch (c5Err: any) {
            throw lastErr || (c5Err instanceof Error ? c5Err : new Error(String(c5Err)));
          }
        }
      }

      if (!rawTranslated) {
        throw new Error("Empty response from Google Translate");
      }

      // 3. Restore protected glossary terms with context-aware casing
      let finalResult = rawTranslated;
      for (const item of locks) {
        const regex = new RegExp(`(\\b${item.placeholder}\\b|${item.placeholder})`, "gi");
        finalResult = finalResult.replace(regex, (match, p1, offset, string) => {
          // Check preceding characters to determine if this placeholder is at sentence/item start
          const preceding = string.slice(0, offset);
          const isSentenceStart =
            /(?:^|\n)\s*[\*•\-\#]*\s*(?:\d+[\.\)]|[a-zA-Z][\.\)])?\s*$/.test(preceding) ||
            /[.!?]\s*$/.test(preceding) ||
            /:\s*$/.test(preceding);
          return adaptTermCasing(item.targetTerm, isSentenceStart);
        });
      }

      // 4. Complete typographical uppercase and sentence structure formatting
      finalResult = formatUppercaseStructure(finalResult);

      // 5. Strict post-translation terminology enforcement
      const enforced = enforceTerminologyCompliance(
        request.sourceText,
        finalResult,
        request.approvedTerminology || [],
        srcLang,
        tgtLang
      );
      finalResult = enforced.text;

      return {
        translatedText: finalResult,
        provider: "Google Translate + Glossary CAT",
        durationMs: Date.now() - startTime,
        modelName: this.apiKey
          ? "Google Cloud Translation API (NMT + Glossary Enforcement)"
          : "Google Neural Machine Translation (NMT + Glossary Enforcement)",
      };
    } catch (err: any) {
      console.warn("Google Translate failed or offline, falling back to Air-Gapped engine:", err.message);
      const fallbackResponse = await this.fallbackProvider.translate(request);
      return {
        ...fallbackResponse,
        provider: "Offline CAT (Google Translate Fallback)",
        modelName: `Offline Fallback (${err.message})`,
      };
    }
  }

  async translateBatch(request: BatchTranslationRequest): Promise<BatchTranslationResponse> {
    const startTime = Date.now();
    const results = new Map<string, string>();
    if (!request.items || request.items.length === 0) {
      return {
        results,
        provider: "Google Translate + Glossary CAT",
        durationMs: 0,
        modelName: "Google Neural Machine Translation (Batch)",
      };
    }

    const concurrency = 4;
    let offlineFallbackCount = 0;
    for (let i = 0; i < request.items.length; i += concurrency) {
      const slice = request.items.slice(i, i + concurrency);
      await Promise.all(
        slice.map(async (item) => {
          try {
            const res = await this.translate({
              sourceText: item.sourceText,
              sourceLanguage: request.sourceLanguage,
              targetLanguage: request.targetLanguage,
              approvedTerminology: request.approvedTerminology,
              context: request.context,
            });
            if (/offline/i.test(res.provider || "") || /offline/i.test(res.modelName || "")) {
              offlineFallbackCount++;
            }
            results.set(item.id, res.translatedText);
          } catch (e) {
            offlineFallbackCount++;
            results.set(item.id, item.sourceText);
          }
        })
      );
      if (i + concurrency < request.items.length) {
        await new Promise((r) => setTimeout(r, 120));
      }
    }

    const allOffline = offlineFallbackCount > 0 && offlineFallbackCount >= request.items.length;
    return {
      results,
      provider: allOffline
        ? "Offline CAT (Google Translate Fallback)"
        : offlineFallbackCount > 0
        ? "Google Translate + Partial Offline Fallback"
        : "Google Translate + Glossary CAT",
      durationMs: Date.now() - startTime,
      modelName: allOffline
        ? "Offline Fallback (Google Translate unreachable)"
        : "Google Neural Machine Translation (Batch)",
    };
  }
}
