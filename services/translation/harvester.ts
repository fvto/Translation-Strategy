import { db } from "@/services/database/db";
import { TerminologyEntry } from "@/services/database/types";
import { isShoeModelName, isInspectionStatusLabel, isNonTranslatable, hasViDiacritics } from "./smart-detector";

export interface HarvestResult {
  added: TerminologyEntry[];
  skipped: number;
}

const VI_DIACRITICS_REGEX = /[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/i;

/**
 * Normalizes text for clean dictionary storage.
 */
function cleanTerm(text: string): string {
  return text
    .replace(/^[\s\*\-\•\#\d+\.\:\)]+/, "") // strip bullet, numbers, asterisk at start
    .replace(/[\:\.\;\,\s]+$/, "")          // strip punctuation at end
    .trim();
}

/**
 * Checks whether a text is a concise specialized domain term rather than a full sentence or explanatory phrase.
 */
function isSpecializedTerm(text: string): boolean {
  if (!text || text.length < 2 || text.length > 40) return false;
  // Reject sentence ending punctuation or newlines
  if (/[\.\?\!\;\n\r]/.test(text)) return false;
  // Reject full sentences with modal/grammatical connectors
  if (/\b(phải|cần|nên|để|để không|không bị|sau đó|tiến hành|thực hiện|nhằm|nếu|khi|trong khi|bởi vì|trước khi|sau khi|tuyệt đối|chú ý|lưu ý|hãy|bị|được)\b/i.test(text)) {
    return false;
  }
  // Word count: specialized terminology is concise (1 to 5 words max)
  const words = text.trim().split(/\s+/);
  if (words.length < 1 || words.length > 5) return false;
  return true;
}

/**
 * Extracts and auto-feeds standardized footwear terminology from translated presentation slides.
 * All harvested terms enter with status "review" so the user must approve them in Glossary Review.
 */
export function harvestTerminologyFromSlides(
  slides: any[],
  fileName: string,
  sourceLanguage: string = "vi",
  targetLanguage: string = "en"
): HarvestResult {
  const existingTerms = db.getGlossaryReviewTerminology(sourceLanguage, targetLanguage);
  const existingSourceMap = new Map<string, string>();
  const approvedSourceSet = new Set<string>();
  for (const t of existingTerms) {
    const k = t.sourceTerm.trim().toLowerCase();
    existingSourceMap.set(k, t.targetTerm.trim().toLowerCase());
    if (t.status === "approved") {
      approvedSourceSet.add(k);
    }
  }

  const candidateEntries: Omit<TerminologyEntry, "id" | "createdAt" | "updatedAt">[] = [];
  const seenInBatch = new Set<string>();
  let skipped = 0;

  const pushCandidate = (
    srcRaw: string,
    tgtRaw: string,
    category: string = "Auto-Harvested SOP",
    status: "approved" | "review" = "review",
    confidence: number = 0.95
  ) => {
    let src = cleanTerm(srcRaw);
    let tgt = cleanTerm(tgtRaw);

    // Rule: Strip shoe model codes from conditional prefixes: "Đối với [Model]" -> only harvest "Đối với" -> "For"
    const doiVoiSrcMatch = src.match(/^(\*?\s*)(?:đối\s*với|áp\s*dụng\s*cho|dành\s*cho)\s+(.+)$/i);
    const doiVoiTgtMatch = tgt.match(/^(\*?\s*)(?:for|apply\s*to)\s+(.+)$/i);
    if (doiVoiSrcMatch && doiVoiTgtMatch) {
      const srcModel = doiVoiSrcMatch[2].trim();
      const tgtModel = doiVoiTgtMatch[2].trim();
      if (!hasViDiacritics(srcModel) || isShoeModelName(srcModel) || isShoeModelName(tgtModel) || /^[A-Z0-9\-\/\.\s\(\)\'\"\#\:\,]+$/i.test(srcModel)) {
        src = "Đối với";
        tgt = "For";
      }
    } else if (doiVoiSrcMatch) {
      const srcModel = doiVoiSrcMatch[2].trim();
      if (!hasViDiacritics(srcModel) || isShoeModelName(srcModel) || /^[A-Z0-9\-\/\.\s\(\)\'\"\#\:\,]+$/i.test(srcModel)) {
        return;
      }
    }

    // Validation & Hygiene rules: Only specialized terms, strictly NO full sentences
    if (!src || !tgt) return;
    if (!isSpecializedTerm(src) || !isSpecializedTerm(tgt)) return;

    // Strict Zero-Image Policy: Không feed hình ảnh, media paths, base64 hay file ảnh vào dữ liệu
    if (/\.(png|jpe?g|gif|bmp|webp|svg|tiff|emf|wmf|ico)$/i.test(src) || /\.(png|jpe?g|gif|bmp|webp|svg|tiff|emf|wmf|ico)$/i.test(tgt)) {
      return;
    }
    if (/^(data:image\/|image\d+|media\/|ppt\/media\/|rId\d+)/i.test(src) || /^(data:image\/|image\d+|media\/|ppt\/media\/|rId\d+)/i.test(tgt)) {
      return;
    }
    if (/\b(base64|image\/png|image\/jpeg|image\/webp|figure\s*\d+|picture\s*\d+)\b/i.test(src) || /\b(base64|image\/png|image\/jpeg)\b/i.test(tgt)) {
      return;
    }

    // Rule 1: Zero identical source/target, shoe model names, inspection labels, or non-translatables
    if (src.toLowerCase() === tgt.toLowerCase()) return;
    if (isShoeModelName(src) || isShoeModelName(tgt)) return;
    if (isInspectionStatusLabel(src) || isInspectionStatusLabel(tgt)) return;
    if (isNonTranslatable(src) || isNonTranslatable(tgt)) return;

    // Rule 2: If translating VI -> EN, target must not leak Vietnamese diacritics
    if (sourceLanguage === "vi" && targetLanguage === "en") {
      if (VI_DIACRITICS_REGEX.test(tgt)) return;
      // Source must have Vietnamese characters or technical footwear terms
      if (!VI_DIACRITICS_REGEX.test(src) && !/\b(pfc|spi|eva|tpu|pu|airbag|jig|pallet|strobel|vamp|sole|foxing|in\s*sơn|mũi|gót)\b/i.test(src)) {
        return;
      }
    }

    const key = src.toLowerCase();
    if (seenInBatch.has(key)) return;

    // Never overwrite or add competing variants for terms that already have an approved translation
    if (approvedSourceSet.has(key)) {
      skipped++;
      return;
    }

    // If identical term with identical translation already in DB, skip
    if (existingSourceMap.get(key) === tgt.toLowerCase()) {
      skipped++;
      return;
    }

    seenInBatch.add(key);
    candidateEntries.push({
      sourceTerm: src,
      targetTerm: tgt,
      sourceLanguage,
      targetLanguage,
      category,
      context: `SOP: ${fileName}`,
      definition: `Đề xuất thuật ngữ chuyên ngành từ tài liệu ${fileName}`,
      status: "review", // STRICT USER RULE: Terms from files must be reviewed and approved by user
      priority: 1,
      confidence,
      createdBy: "Auto-Harvester",
      sourceDocument: fileName,
      version: "v1.0",
    });
  };

  for (const slide of slides) {
    if (!Array.isArray(slide.paragraphs)) continue;

    for (const p of slide.paragraphs) {
      const orig = (p.originalText || "").trim();
      const trans = (p.translatedText || "").trim();
      if (!orig || !trans) continue;

      // 1. Process Headings: Only extract the specific process term (e.g. from "*Ép lạnh: thời gian 15\"" -> "Ép lạnh" / "Cold pressing")
      if (orig.startsWith("*")) {
        const cleanOrig = orig.replace(/^\*\s*/, "");
        const cleanTrans = trans.replace(/^\*\s*/, "");

        if (cleanOrig.includes(":") && cleanTrans.includes(":")) {
          const [oHead] = cleanOrig.split(":").map((s: string) => s.trim());
          const [tHead] = cleanTrans.split(":").map((s: string) => s.trim());
          if (oHead && tHead && isSpecializedTerm(oHead) && isSpecializedTerm(tHead)) {
            pushCandidate(oHead, tHead, "Quy trình (Process)", "review", 0.98);
          }
        } else if (isSpecializedTerm(cleanOrig) && isSpecializedTerm(cleanTrans)) {
          pushCandidate(cleanOrig, cleanTrans, "Quy trình (Process)", "review", 0.98);
        }
      }

      // 2. Inspection CTQ Criteria (e.g. "Hình dạng mũi", "Chất lượng logo in sơn", "Độ bám dính")
      if (/^(hình\s*dạng|chất\s*lượng|độ\s*bám\s*dính|tiêu\s*chuẩn|độ\s*bo|độ\s*lệch)\b/i.test(orig)) {
        const oClause = orig.split(/[:\-\–\n]/)[0].trim();
        const tClause = trans.split(/[:\-\–\n]/)[0].trim();
        if (isSpecializedTerm(oClause) && isSpecializedTerm(tClause)) {
          pushCandidate(oClause, tClause, "Tiêu chuẩn CTQ", "review", 0.96);
        }
      }

      // 3. Standard Defect Phrases (không lem sơn, không tưa liệu, tràn keo, trề biên, hở keo)
      if (/\b(không\s+lem|không\s+tưa|không\s+hở|tràn\s+keo|trề\s+biên|hở\s+keo|nhăn\s+da|bỏ\s+mũi|đứt\s+chỉ)\b/i.test(orig)) {
        const oClause = orig.split(/[:\-\–\n\.]/)[0].trim();
        const tClause = trans.split(/[:\-\–\n\.]/)[0].trim();
        if (isSpecializedTerm(oClause) && isSpecializedTerm(tClause)) {
          pushCandidate(oClause, tClause, "Lỗi chất lượng (Defect)", "review", 0.95);
        }
      }
    }
  }

  let added: TerminologyEntry[] = [];
  if (candidateEntries.length > 0) {
    added = db.addTerminology(candidateEntries);
    console.log(`[TerminologyHarvester] Harvested ${added.length} new candidate terms from "${fileName}" into review queue.`);
  }

  return { added, skipped };
}

/**
 * Extracts footwear terminology directly from SmartAuditReport paired slides and bilingual units.
 */
export function harvestTerminologyFromAuditReport(
  auditReport: import("./smart-detector").SmartAuditReport,
  fileName: string,
  sourceLanguage: string = "vi",
  targetLanguage: string = "en"
): HarvestResult {
  const existingTerms = db.getGlossaryReviewTerminology(sourceLanguage, targetLanguage);
  const existingSourceMap = new Map<string, string>();
  const approvedSourceSet = new Set<string>();
  for (const t of existingTerms) {
    const k = t.sourceTerm.trim().toLowerCase();
    existingSourceMap.set(k, t.targetTerm.trim().toLowerCase());
    if (t.status === "approved") {
      approvedSourceSet.add(k);
    }
  }

  const candidateEntries: Omit<TerminologyEntry, "id" | "createdAt" | "updatedAt">[] = [];
  const seenInBatch = new Set<string>();
  let skipped = 0;

  const pushCandidate = (
    srcRaw: string,
    tgtRaw: string,
    category: string,
    status: "approved" | "review" = "review",
    confidence: number = 0.95
  ) => {
    const src = cleanTerm(srcRaw);
    const tgt = cleanTerm(tgtRaw);
    if (!src || !tgt || src === tgt) return;
    if (isShoeModelName(src) || isShoeModelName(tgt)) return;
    if (sourceLanguage === "vi" && !VI_DIACRITICS_REGEX.test(src)) return;

    const lowerSrc = src.toLowerCase();
    if (seenInBatch.has(lowerSrc)) return;
    if (existingSourceMap.has(lowerSrc)) {
      skipped++;
      return;
    }

    seenInBatch.add(lowerSrc);
    candidateEntries.push({
      sourceTerm: src,
      targetTerm: tgt,
      category,
      sourceLanguage,
      targetLanguage,
      status,
      priority: 1,
      confidence,
      context: `SOP: ${fileName}`,
      definition: `Đề xuất thuật ngữ từ Smart Audit: ${fileName}`,
      createdBy: "SmartAudit-Harvester",
      sourceDocument: fileName,
      version: "v1.0",
    });
  };

  for (const unit of auditReport.units) {
    const orig = (unit.sourceText || "").trim();
    const trans = (unit.existingTranslation || unit.suggestedTranslation || "").trim();
    if (!orig || !trans || orig === trans) continue;

    // 1. Process Headings (*Ép nosew mặt trước -> Vamp nosew pressing)
    if (orig.startsWith("*")) {
      const cleanOrig = orig.replace(/^\*\s*/, "");
      const cleanTrans = trans.replace(/^\*\s*/, "");
      if (cleanOrig.includes(":") && cleanTrans.includes(":")) {
        const [oHead] = cleanOrig.split(":").map((s) => s.trim());
        const [tHead] = cleanTrans.split(":").map((s) => s.trim());
        if (oHead && tHead && isSpecializedTerm(oHead) && isSpecializedTerm(tHead)) {
          pushCandidate(oHead, tHead, "Quy trình (Process)", "review", 0.98);
        }
      } else if (isSpecializedTerm(cleanOrig) && isSpecializedTerm(cleanTrans)) {
        pushCandidate(cleanOrig, cleanTrans, "Quy trình (Process)", "review", 0.98);
      }
    }

    // 2. Inspection CTQ Criteria (Hình dạng mũi, Chất lượng in)
    if (/^(hình\s*dạng|chất\s*lượng|độ\s*bám\s*dính|tiêu\s*chuẩn|độ\s*bo|độ\s*lệch|mũi|gót|vamp|mudguard|collar|tongue)\b/i.test(orig)) {
      const oClause = orig.split(/[:\-\–\n]/)[0].trim();
      const tClause = trans.split(/[:\-\–\n]/)[0].trim();
      if (isSpecializedTerm(oClause) && isSpecializedTerm(tClause)) {
        pushCandidate(oClause, tClause, "Tiêu chuẩn CTQ", "review", 0.96);
      }
    }

    // 3. Defect Phrases (không lem, không tưa, tràn keo)
    if (/\b(không\s+lem|không\s+tưa|không\s+hở|tràn\s+keo|trề\s+biên|hở\s+keo|nhăn\s+da|bỏ\s+mũi|đứt\s+chỉ)\b/i.test(orig)) {
      const oClause = orig.split(/[:\-\–\n\.]/)[0].trim();
      const tClause = trans.split(/[:\-\–\n\.]/)[0].trim();
      if (isSpecializedTerm(oClause) && isSpecializedTerm(tClause)) {
        pushCandidate(oClause, tClause, "Lỗi chất lượng (Defect)", "review", 0.95);
      }
    }
  }

  let added: TerminologyEntry[] = [];
  if (candidateEntries.length > 0) {
    added = db.addTerminology(candidateEntries);
  }

  return { added, skipped };
}
