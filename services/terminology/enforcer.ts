import { TerminologyEntry } from "../database/types";
import { matchTerminology } from "./matcher";
import { approvedTargetForms } from "./usage";
import { adaptTermCasing, cleanTargetTerm, formatUppercaseStructure, KNOWN_ACRONYMS, normalizeSpiTerminology } from "../translation/casing";
import { polishSopText } from "../translation/sop-polisher";
import { isApprovedToleranceSource, APPROVED_TIP_QUARTER_NOTE } from "../translation/quality-tolerance";
import { repairMistranslatedAcronyms } from "./acronym-resolver";
import { hasVietnameseDiacritics, isVietnameseText } from "../translation/vietnamese-detector";

export interface EnforcementReplacement {
  sourceTerm: string;
  expectedTarget: string;
  originalText: string;
  replacementText: string;
}

export interface EnforcementResult {
  text: string;
  replacements: EnforcementReplacement[];
}

/**
 * Built-in synonym & variation patterns for high-frequency domain and QA terminology.
 * When an LLM or NMT engine ignores the glossary and uses a known synonym or literal
 * translation, this map allows immediate, accurate verbatim substitution.
 */
const KNOWN_SYNONYM_PATTERNS: { [canonicalTargetLower: string]: RegExp } = {
  // Activated only when a matched source term has the approved target X-ray.
  "x-ray": /\b(?:being\s+lumpy|lumpy\s+feeling|lumpy|lumps?|lumping|lumpiness|bulg(?:es?|ing|ed)?|protrusion[s]?|protrud(?:es?|ing|ed)?|bump[s]?|bumpy|swelling|swollen|knot[s]?|thickening)\b/gi,
  "quality standard": /\b(?:inspection\s+standards?|production\s+standards?|work\s+standards?|standards?)\b/gi,
  "finished shoe": /\b(?:finished\s+shoes?|complete\s+shoes?|completed\s+shoes?)\b/gi,
  "material edge": /\b(?:edge\s+material|material\s+borders?|edge\s+of\s+material)\b/gi,
  "jig fitting": /\b(?:fit\s+jig|fitting\s+jig|match\s+jig|matching\s+jig)\b/gi,
  "gauge marking line": /\bthreads?\s+lines?(?:\s+drawing)?\b/gi,
  // Footwear Defects VI -> EN
  "air bubble": /\b(?:air\s+)?bubbles?\b|\bblisters?\b|\bgas\s+bubbles?\b|\bfoaming\b/gi,
  "bond gap": /\b(?:open\s+glue|glue\s+opening|glue\s+open|glue\s+gap|gap\s+glue|unbonded|delamination|debonding|unglued|glue\s+separation|peeled\s+off\s+glue|loose\s+glue|un-bonded)\b/gi,
  "rocking": /\b(?:unevenness|stability|roughness|wobble|wobbling|instability|rocking\s+motion)\b/gi,
  "run-off stitching": /\b(?:collapsed\s+edge|dropped\s+stitch(?:es)?|run-off\s+seam|run\s+off\s+seam|skip\s+stitch(?:es)?|missed\s+stitch(?:es)?|stitch\s+drop|runoff\s+stitching|run\s+off\s+stitching)\b/gi,
  "run off stitching": /\b(?:collapsed\s+edge|dropped\s+stitch(?:es)?|run-off\s+seam|run\s+off\s+seam|skip\s+stitch(?:es)?|missed\s+stitch(?:es)?|stitch\s+drop|runoff\s+stitching)\b/gi,
  "over buffing": /\b(?:high\s+buffing|high\s+grinding|over\s+grinding|over-buffing|excessive\s+buffing|buffing\s+high)\b/gi,
  "swapped feet": /\b(?:material\s+folding|turn\s+inside\s+out|inside\s+out|inverted\s+feet|wrong\s+foot|wrong\s+feet|reversed\s+feet|swapped\s+shoes|reversed\s+shoes)\b/gi,
  "over cement": /\b(?:high\s+glue|excess\s+glue|overflow\s+glue|over\s+gluing|cement\s+higher|over-cement)\b/gi,
  "collar lining": /\b(?:collar\s+opening\s+lining|neck\s+lining|collar\s+pad)\b/gi,
  "stitching collar lining": /\b(?:stitch(?:ing)?\s+collar\s+pad|stitch(?:ing)?\s+neck\s+lining)\b/gi,
  "collar opening": /\b(?:neck\s+opening|collar\s+rim)\b/gi,
  "vamp": /\b(?:front\s+face|front\s+upper|front\s+surface|shoe\s+tip|tip\s+of\s+shoe)\b/gi,
  "visible mark": /\b(?:slight\s+mark|crease|indentation|dent|groove\s+mark|demolding\s+mark)\b/gi,
  "demolding mark": /\b(?:slight\s+mark|crease|indentation|dent|groove\s+mark|visible\s+mark)\b/gi,
  "hammering flat": /\b(?:flatten\s+stamping|flat\s+hammering|hammering\s+evenly|stamping\s+flat)\b/gi,
  "margin": /\b(?:margin\s+edge|border\s+margin|edge\s+allowance)\b/gi,
  "lasting": /\b(?:forming\s+last|shoe\s+lasting|putting\s+on\s+last|molding\s+into\s+shape)\b/gi,
  "toe curve": /\b(?:toe\s+bend|curvature\s+of\s+toe)\b/gi,
  "toe/heel alignment": /\b(?:toe\s+and\s+heel\s+aligned|toe\s+and\s+heel\s+straight)\b/gi,
  "laser etching": /\b(?:laser\s+cutting|lazer\s+cutting)\b/gi,
  "tip shape": /\b(?:shape\s+tip)\b/gi,
  "toe shape": /\b(?:shape\s+toe|shape\s+tip)\b/gi,
  "collar shape": /\b(?:shape\s+collar)\b/gi,
  "heel shape": /\b(?:shape\s+heel)\b/gi,
  "perforation holes": /\b(?:decorative\s+holes|embellishment\s+holes|pattern\s+holes)\b/gi,
  "cement overflow": /\b(?:glue\s+overflow|overflowing\s+cement|spill\s+cement|excess\s+cement)\b/gi,
  "used together without color matching": /\b(?:(?:printed|assembled|used)\s+together\s+without\s+(?:color\s+)?matching|printed\s+together\s+without\s+coordination)\b/gi,
  "no no-sew bond gap": /\b(?:no\s+(?:no-sew|nosew)\s+glue\s+opening|without\s+(?:no-sew|nosew)\s+bond\s+gap|not\s+open\s+(?:no-sew|nosew)\s+glue)\b/gi,
  "note": /\b(?:caution|attention|notice)\b/gi,
  "color shade variation": /\b(?:placement\s+with\s+color\s+variation|shade\s+fluctuation)\b/gi,
  "color different": /\b(?:color\s+migration|shade\s+variation|different\s+color|color\s+shade\s+variation)\b/gi,
  "operation": /\b(?:workers?'\s+work|worker\s+action|handling|manipulation|procedure|work(?:\s+step)?)\b/gi,
  "operator": /\b(?:worker\s+operating|operation\s+staff|person\s+in\s+charge)\b/gi,
  "sole heating": /\b(?:(?:the\s+)?right\s+(?:foot|shoulder)|heating\s+(?:the\s+)?(?:sole|right\s+shoe)|heating\s+pads?|heat\s+exchanger|warm\s+sole)\b/gi,
  "smoothly and evenly": /\b(?:scanning\s+the\s+sole|smooth\s+and\s+(?:smooth|even)|evenly\s+smooth)\b/gi,
  "cement line": /\b(?:glue\s+path|glue\s+line|glue\s+trace)\b/gi,
  // Footwear Tooling, Mold & Plate Terminology VI -> EN
  "top plate": /\b(?:top\s+(?:molds?|moulds?|toolings?)|upper\s+(?:molds?|moulds?|toolings?|plates?))\b/gi,
  "bottom plate": /\b(?:bottom\s+(?:molds?|moulds?|toolings?)|lower\s+(?:molds?|moulds?|toolings?|plates?))\b/gi,
  "pin holes": /\b(?:position(?:ing)?\s+holes?|locating\s+holes?|marking\s+holes?|guide\s+holes?|gauge\s+holes?)\b/gi,
  "fit": /\b(?:align(?:ed)?\s+(?:with|to)|match(?:es|ed)?\s+with)\b/gi,

  // Footwear Defects EN -> VI
  "bọt khí": /(?<![\p{L}\p{N}])(?:bong\s+bóng(?:\s+khí)?|bọt)(?![\p{L}\p{N}])/giu,
  "hở keo": /(?<![\p{L}\p{N}])(?:bong\s+keo|tách\s+keo|khe\s+hở\s+keo|hở\s+dán|bung\s+keo)(?![\p{L}\p{N}])/giu,
  "độ gập ghềnh": /(?<![\p{L}\p{N}])(?:độ\s+lắc\s+lư|độ\s+bấp\s+bênh|độ\s+nghiêng|độ\s+bền\s+vững|sự\s+ổn\s+định)(?![\p{L}\p{N}])/giu,
  "độ ổn định": /(?<![\p{L}\p{N}])(?:độ\s+lắc\s+lư|độ\s+bấp\s+bênh|độ\s+nghiêng|sự\s+ổn\s+định)(?![\p{L}\p{N}])/giu,
  "sụp mí": /(?<![\p{L}\p{N}])(?:sụt\s+mí|tuột\s+mí|lệch\s+mí|rơi\s+mí|sụp\s+đường\s+may)(?![\p{L}\p{N}])/giu,
  "mài cao": /(?<![\p{L}\p{N}])(?:mài\s+quá\s+mức|mài\s+lồi|mài\s+sâu)(?![\p{L}\p{N}])/giu,
  "lộn chân": /(?<![\p{L}\p{N}])(?:lộn\s+ngược|sai\s+chân|đổi\s+chân|ngược\s+chân)(?![\p{L}\p{N}])/giu,
  "nguyên liệu mũ giày": /(?<![\p{L}\p{N}])(?:vật\s+liệu\s+(?:phía\s+trên|phần\s+trên|mặt\s+trên|mũ(?:\s+giày)?)|nguyên\s+liệu\s+phần\s+trên)(?![\p{L}\p{N}])/giu,
  "kiểm tra kim": /(?<![\p{L}\p{N}])(?:phát\s+hiện\s+kim(?:\s+loại)?|dò\s+kim|kiểm\s+tra\s+kim\s+loại)(?![\p{L}\p{N}])/giu,
};

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Checks whether the expected target term is present in translatedText.
 * Handles singular/plural variations and hyphenation (e.g. "air bubble" / "air bubbles", "run-off" / "run off").
 */
function isTermPresentInTranslation(targetTerm: string, text: string): boolean {
  if (!targetTerm || !text) return false;
  const cleaned = cleanTargetTerm(targetTerm).trim();
  if (!cleaned) return false;

  // Direct case-insensitive substring
  const textLower = text.toLowerCase();
  const cleanedLower = cleaned.toLowerCase();
  if (textLower.includes(cleanedLower)) return true;

  // Word boundary regex with optional plural
  const escaped = escapeRegex(cleanedLower).replace(/\\\s+/g, "\\s+").replace(/-/g, "[-\\s]");
  const pattern = `(?<![\\p{L}\\p{N}])${escaped}(?:es|s)?(?![\\p{L}\\p{N}])`;
  try {
    const re = new RegExp(pattern, "iu");
    return re.test(text);
  } catch {
    return textLower.includes(cleanedLower);
  }
}

/**
 * Enforces 100% strict compliance with approved terminology in the translated text.
 * 
 * 1. Matches all approved terms in the source text using longest-phrase-first matcher.
 * 2. Checks if each approved target term is present in the translated text.
 * 3. If a target term is missing (due to LLM synonym substitution or free translation):
 *    - Replaces known synonym patterns with the approved target term.
 *    - Uses context-aware casing (Initial capital at sentence start, lowercase in mid-sentence, acronyms in ALL-CAPS).
 * 4. Normalizes sewing SPI formats and typography.
 */
export function enforceTerminologyCompliance(
  sourceText: string,
  translatedText: string,
  approvedGlossary: TerminologyEntry[],
  sourceLanguage = "vi",
  targetLanguage = "en"
): EnforcementResult {
  if (!sourceText || !translatedText || !approvedGlossary || approvedGlossary.length === 0) {
    return { text: repairMistranslatedAcronyms(normalizeSpiTerminology(translatedText)), replacements: [] };
  }

  // 1. Identify all matched approved terms occurring in the source text
  const matchedTerms = matchTerminology(sourceText, approvedGlossary);
  if (matchedTerms.length === 0) {
    return { text: repairMistranslatedAcronyms(normalizeSpiTerminology(translatedText)), replacements: [] };
  }

  // Group matched terms by source term to support polysemy (multiple approved target meanings)
  const groupedMatchesMap = new Map<string, TerminologyEntry[]>();
  for (const match of matchedTerms) {
    const key = match.entry.sourceTerm.toLowerCase().trim();
    if (!groupedMatchesMap.has(key)) {
      groupedMatchesMap.set(key, []);
    }
    groupedMatchesMap.get(key)!.push(match.entry);
  }

  let currentText = translatedText;
  const replacements: EnforcementReplacement[] = [];

  // A confirmed thread defect has one label throughout the document. Do not
  // confuse a noun label with the predicate in "threads are breaking/broken".
  // Run this before the generic presence check: one correct occurrence must not
  // hide another occurrence that still says "thread breakage".
  const threadDefect = sourceLanguage === "vi" && targetLanguage === "en"
    ? matchedTerms.find(({ entry }) => entry.status === "approved" &&
      /đứt\s+chỉ/iu.test(entry.sourceTerm) && /^broken threads?$/i.test(cleanTargetTerm(entry.targetTerm)))?.entry
    : undefined;
  if (threadDefect) {
    const target = cleanTargetTerm(threadDefect.targetTerm);
    const replaceLabel = (originalText: string, offset: number, text: string) => {
      const preceding = text.slice(0, offset);
      const sentenceStart = /(?:^|\n)\s*[*•#-]*\s*(?:\d+[.)]\s*)?$/.test(preceding) || /[.!?]\s*$/.test(preceding);
      const replacementText = adaptTermCasing(target, sentenceStart);
      replacements.push({ sourceTerm: threadDefect.sourceTerm, expectedTarget: target, originalText, replacementText });
      return replacementText;
    };
    const isDefectLabel = sourceText.length <= 100 &&
      !/(?:kiểm tra|không|cần|phải|được|khi|nếu|lực|độ bền)/iu.test(sourceText);
    if (isDefectLabel) {
      currentText = currentText.replace(/\b(?:threads?\s+(?:breakage|breaking)|(?:breakage|breaking)\s+of\s+(?:the\s+)?threads?)\b/gi, replaceLabel);
    }
    // Bare "breaking" can also describe a needle/material. Only normalize a
    // standalone item in a short VI defect list without another broken object.
    const isThreadDefectList = isDefectLabel &&
      !/(?:gãy|vỡ|nứt|đứt\s+(?!chỉ))/iu.test(sourceText);
    if (isThreadDefectList) {
      currentText = currentText.replace(/(^\s*|[,;/&]\s*|\band\s+)(breaking|breakage)(?=\s*(?:$|[,;/&]|\band\b))/gi,
        (full, prefix: string, label: string, offset: number, text: string) => prefix + replaceLabel(label, offset + prefix.length, text));
    }
  }

  // A sentence-level approved exception must never consume additional criteria or measurements.
  if (sourceLanguage === "vi" && targetLanguage === "en" && isApprovedToleranceSource(sourceText)) {
    const fixed = APPROVED_TIP_QUARTER_NOTE + (sourceText.trim().endsWith(".") ? "." : "");
    if (currentText !== fixed) {
      replacements.push({ sourceTerm: sourceText, expectedTarget: fixed, originalText: currentText, replacementText: fixed });
      currentText = fixed;
    }
  }

  // Proactive Compound Tooling Auto-Repair:
  // e.g. "Khuôn trên - dưới" / "khuôn trên/dưới" -> "top and bottom plates"
  if (
    /\bkhuôn\s+trên\s*[-–—\/]\s*dưới\b/i.test(sourceText) ||
    (/\bkhuôn\s+trên\b/i.test(sourceText) && /\b(?:khuôn\s+)?dưới\b/i.test(sourceText))
  ) {
    const compoundPlate = currentText.replace(
      /\b(?:top\s+(?:and|&|-|\/)\s*bottom|upper\s+(?:and|&|-|\/)\s*lower)\s+(?:molds?|moulds?|plates?)\b/gi,
      "top and bottom plates"
    );
    if (compoundPlate !== currentText) {
      replacements.push({
        sourceTerm: "khuôn trên - dưới",
        expectedTarget: "top and bottom plates",
        originalText: currentText,
        replacementText: compoundPlate,
      });
      currentText = compoundPlate;
    }
  }

  for (const entries of groupedMatchesMap.values()) {
    // If ANY of the approved polysemous targets is already present in the translation, proceed
    const isAnyPresent = entries.some((entry) => {
      return approvedTargetForms(entry).some((target) => {
        const clean = cleanTargetTerm(target);
        return clean && isTermPresentInTranslation(clean, currentText);
      });
    });
    if (isAnyPresent) {
      // Normalize casing of the matched approved target in currentText
      for (const entry of entries) {
        for (const target of approvedTargetForms(entry)) {
          const clean = cleanTargetTerm(target);
          if (!clean || KNOWN_ACRONYMS.has(clean.toUpperCase()) || clean.toLowerCase() === "x-ray") continue;
          const cleanLower = clean.toLowerCase();
          const escaped = escapeRegex(cleanLower).replace(/\\\s+/g, "\\s+").replace(/-/g, "[-\\s]");
          const termPattern = new RegExp(`(?<![\\p{L}\\p{N}])(${escaped})(?:es|s)?(?![\\p{L}\\p{N}])`, "giu");
          currentText = currentText.replace(termPattern, (matchedStr, _p1, offset, fullStr) => {
            const preceding = fullStr.slice(0, offset);
            const isSentenceStart =
              /(?:^|\n)\s*[*•\-#]*\s*(?:\d+[.)]|[a-zA-Z][.)])?\s*["'(]*$/.test(preceding) ||
              /[.!?]\s*["')]*\s*$/.test(preceding) ||
              /:\s*["'(]*\s*$/.test(preceding);
            return adaptTermCasing(matchedStr, isSentenceStart);
          });
        }
      }
      continue;
    }

    const entry = entries[0];
    const rawTarget = entry.targetTerm;
    const cleanTarget = cleanTargetTerm(rawTarget);
    if (!cleanTarget) continue;

    const cleanTargetLower = cleanTarget.toLowerCase();

    // Check if we have known synonym patterns for this approved target or its core sub-phrase
    let synonymRegex = KNOWN_SYNONYM_PATTERNS[cleanTargetLower];
    let effectiveTarget = cleanTarget;
    if (!synonymRegex) {
      for (const [key, regex] of Object.entries(KNOWN_SYNONYM_PATTERNS)) {
        const keyPattern = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(key)}(?![\\p{L}\\p{N}])`, "iu");
        if (keyPattern.test(cleanTargetLower)) {
          synonymRegex = regex;
          effectiveTarget = key;
          break;
        }
      }
    }

    if (synonymRegex) {
      // Reset lastIndex for stateful regex
      synonymRegex.lastIndex = 0;
      if (synonymRegex.test(currentText)) {
        synonymRegex.lastIndex = 0;
        let replacedAny = false;
        currentText = currentText.replace(synonymRegex, (matchedStr, offset, fullStr) => {
          replacedAny = true;
          const preceding = fullStr.slice(0, offset);
          const isSentenceStart =
            /(?:^|\n)\s*[\*•\-\#]*\s*(?:\d+[\.\)]|[a-zA-Z][\.\)])?\s*$/.test(preceding) ||
            /[.!?]\s*$/.test(preceding) ||
            /:\s*$/.test(preceding);

          const casedTarget = cleanTargetLower === "x-ray" ? cleanTarget : adaptTermCasing(effectiveTarget, isSentenceStart);
          replacements.push({
            sourceTerm: entry.sourceTerm,
            expectedTarget: effectiveTarget,
            originalText: matchedStr,
            replacementText: casedTarget,
          });
          return casedTarget;
        });

        if (replacedAny) {
          continue;
        }
      }
    }

    // Contextual auto-repair for compound defect pairs (e.g. ngấn/cộm -> visible mark/X-ray)
    if (!isTermPresentInTranslation(cleanTarget, currentText)) {
      if (cleanTargetLower === "x-ray") {
        if (/\b(?:visible\s+mark|demolding\s+mark|mark|indentation|dent)s?\s*\/\s*[a-zA-Z]+/i.test(currentText)) {
          currentText = currentText.replace(/(\b(?:visible\s+mark|demolding\s+mark|mark|indentation|dent)s?\s*\/)\s*[a-zA-Z]+/gi, `$1${cleanTarget}`);
          replacements.push({
            sourceTerm: entry.sourceTerm,
            expectedTarget: cleanTarget,
            originalText: "compound slash defect",
            replacementText: cleanTarget,
          });
        } else if (/\b(?:visible\s+mark|demolding\s+mark)\b/i.test(currentText) && !/\bx-ray\b/i.test(currentText) && /ngấn\s*[\/,]\s*cộm/i.test(sourceText)) {
          currentText = currentText.replace(/\b(visible\s+mark|demolding\s+mark)\b/i, `$1/${cleanTarget}`);
          replacements.push({
            sourceTerm: entry.sourceTerm,
            expectedTarget: cleanTarget,
            originalText: "missing /X-ray",
            replacementText: cleanTarget,
          });
        }
      }

      // Direct Vietnamese leak repair: if the source term leaked verbatim into translated text, replace it
      // Only apply if entry.sourceTerm is genuine Vietnamese (contains diacritics or distinctive Vietnamese)
      const isEnglishLoanword = /^(?:logo|size|pfc|tpu|eva|pu|ok|ng|ctq|spi|ipqc|isq|sop)$/i.test(entry.sourceTerm.trim());
      if (!isEnglishLoanword && (hasVietnameseDiacritics(entry.sourceTerm) || isVietnameseText(entry.sourceTerm))) {
        const leakedRegex = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(entry.sourceTerm)}(?![\\p{L}\\p{N}])`, "iu");
        if (leakedRegex.test(currentText)) {
          currentText = currentText.replace(leakedRegex, (matchedStr, offset, fullStr) => {
            const preceding = fullStr.slice(0, offset);
            const isSentenceStart =
              /(?:^|\n)\s*[*•\-#]*\s*(?:\d+[.)]|[a-zA-Z][.)])?\s*["'(]*$/.test(preceding) ||
              /[.!?]\s*["')]*\s*$/.test(preceding) ||
              /:\s*["'(]*\s*$/.test(preceding);
            const adapted = adaptTermCasing(cleanTarget, isSentenceStart);
            replacements.push({
              sourceTerm: entry.sourceTerm,
              expectedTarget: cleanTarget,
              originalText: matchedStr,
              replacementText: adapted,
            });
            return adapted;
          });
        }
      }
    }
  }

  // Final typography, SPI normalization, Acronym protection and SOP Grammar Polish
  const polishedText = polishSopText(currentText, { sourceText });
  const finalText = repairMistranslatedAcronyms(formatUppercaseStructure(normalizeSpiTerminology(polishedText)));

  return {
    text: finalText,
    replacements,
  };
}
