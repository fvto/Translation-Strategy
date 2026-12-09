import crypto from "crypto";
import JSZip from "jszip";
import ExcelJS from "exceljs";
import { TerminologyEntry } from "../database/types";
import { db } from "../database/db";
import {
  canonicalizeText,
  exactCanonicalKey,
  DocumentTranslationMemory,
  documentTM,
} from "./document-tm";
import { normalizeSpiTerminology, cleanTargetTerm } from "./casing";
import { INTERNAL_SOP_EXAMPLES, findInternalSopExample } from "./internal-sop";
import { polishSopText } from "./sop-polisher";
import { scanPptxTranslationIntelligence } from "./pptx-smart-audit";
import { runAiDeepAudit } from "./ai-deep-audit";
import { saveAuditTrace } from "./audit-trace";
import { languageEvidence } from "./audit-intelligence";
import {
  hasVietnameseDiacritics,
  isVietnameseText,
  isPureEnglishText,
  isSemanticBilingualPair,
} from "./vietnamese-detector";
export { isVietnameseText, isSemanticBilingualPair };

export type TextUnitStatus =
  | "ALREADY_TRANSLATED"
  | "NEEDS_TRANSLATION"
  | "TM_REUSE"
  | "LOCKED_TERMINOLOGY"
  | "NON_TRANSLATABLE"
  | "MIXED_LANGUAGE"
  | "POSSIBLE_TRANSLATION"
  | "SUSPICIOUS_TRANSLATION"
  | "TRANSLATION_CONFLICT"
  | "REVIEW_REQUIRED";

export interface BoundingBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SlideVisualElement {
  id: string;
  type: "text" | "image" | "table" | "cell";
  box: BoundingBox;
  text?: string;
  unitId?: string;
  unitIds?: string[];
  isTitle?: boolean;
  shapeName?: string;
  fill?: string;
  textColor?: string;
  fontSizePt?: number;
  isBold?: boolean;
  align?: "left" | "center" | "right";
  border?: string;
  tableRow?: number;
  tableCol?: number;
  rowSpan?: number;
  colSpan?: number;
  isMerged?: boolean;
  tableId?: string;
  tableBox?: BoundingBox;
  tableCols?: number[];
  fontScale?: number;
  lnSpcReduction?: number;
  isSpAutoFit?: boolean;
}

export interface SlideVisualLayout {
  slideIndex: number;
  widthEmu: number;
  heightEmu: number;
  aspectRatio: number;
  elements: SlideVisualElement[];
  backgroundColor?: string;
}

export interface TextUnitLocation {
  partPath?: string;
  containerId?: string;
  slideIndex?: number;
  shapeIndex?: number;
  paragraphIndex?: number;
  runIndex?: number;
  sheetName?: string;
  cellAddress?: string;
  rowNumber?: number;
  colNumber?: number;
  tableId?: string;
  isTable?: boolean;
  isTitle?: boolean;
  isInspectionItem?: boolean;
  isIsq?: boolean;
  isIsqReference?: boolean;
  pairedSlideIndex?: number;
  box?: BoundingBox;
}

export interface ScannedTextUnit {
  id: string;
  sourceText: string;
  sourceHash: string;
  canonicalText: string;
  status: TextUnitStatus;
  location: TextUnitLocation;
  existingTranslation?: string;
  pairedUnitId?: string;
  qualityIssues?: import("./translation-quality").TranslationQualityIssue[];
  qualityStatus?: "review_required" | "no_rule_issues" | "not_assessed";
  suggestedTranslation?: string;
  category?: "header" | "ctq" | "table_cell" | "acronym" | "code" | "body" | "notes";
  reason: string;
  selectedForTranslation: boolean;
  requiresTranslation?: boolean;
  confidence: number;
  safeToApply?: boolean;
  canApply?: boolean;
  matches?: import("./audit-intelligence").AuditMatch[];
  suspiciousSegments?: string[];
  glossaryCorrections?: { sourceTerm: string; expectedTarget: string }[];
  glossaryMismatches?: { sourceTerm: string; expectedTarget: string }[];
  sourceIssues?: import("./vi-source-inspector").ViSourceIssue[];
  suggestedSourceFix?: string;
}

export interface TranslationAuditGroup {
  id: string;
  type: "translation" | "consistency" | "language_quality";
  title: string;
  unitIds: string[];
  suggestedTranslation?: string;
  variants?: { text: string; count: number; approved: boolean; slides: number[] }[];
  confidence: number;
  reason: string;
  safeToApply: boolean;
}

export interface SlidePairSummary {
  enSlide: number;
  viSlide: number;
  enPath: string;
  viPath: string;
  enTitle?: string;
  viTitle?: string;
  status: "auto" | "manual";
  itemCount?: number;
}

export type SlideAutoHandlingMode = "bilingual" | "duplicate" | "keep";

export interface SlidePlanEntry {
  slideIndex: number;
  title: string;
  recommendedMode: SlideAutoHandlingMode;
  reason: string;
  hasTable: boolean;
  isIsq: boolean;
  isPaired: boolean;
  pairedWithSlide?: number;
  needsTranslationCount: number;
}

export interface SmartAuditReport {
  translationQuality?: import("./translation-quality").TranslationQualityReport;
  terminologyConsistency?: import("../terminology/document-plan").DocumentTerminologyReport;
  fileName: string;
  fileType: "pptx" | "xlsx";
  totalUnits: number;
  totalSlides: number;
  totalSheets?: number;
  alreadyTranslatedCount: number;
  needsTranslationCount: number;
  untranslatedCount?: number;
  translatableMissingCount?: number;
  tmReusableCount: number;
  lockedTerminologyCount: number;
  nonTranslatableCount: number;
  mixedLanguageCount: number;
  possibleTranslationCount: number;
  reviewRequiredCount: number;
  affectedSlides: number[];
  affectedSheets?: string[];
  estimatedGeminiRequests: number;
  units: ScannedTextUnit[];
  groups?: TranslationAuditGroup[];
  slidePairs?: SlidePairSummary[];
  slidePlan?: SlidePlanEntry[];
  attentionCount?: number;
  safeFixCount?: number;
  suspiciousTranslationCount?: number;
  translationConflictCount?: number;
  sourceIssueCount?: number;
  aiAudited?: boolean;
  aiAuditedItemCount?: number;
  requiresIsqDuplicate?: boolean;
  visualLayouts?: SlideVisualLayout[];
}

export function hasViDiacritics(str: string): boolean {
  return hasVietnameseDiacritics(str);
}

/**
 * Checks whether text contains pure English characters and no Vietnamese diacritics or words
 */
export function isPureEnglish(str: string): boolean {
  if (!str || !str.trim()) return false;
  if (hasViDiacritics(str)) return false;
  if (isVietnameseText(str)) return false;
  if (languageEvidence(str).vi.length > 0) return false;
  return isPureEnglishText(str);
}

/**
 * Known technical footwear acronyms and abbreviations that must never be treated as untranslated English.
 */
const TECHNICAL_ACRONYMS = new Set([
  "IPQC",
  "ISQ",
  "SPI",
  "CTQ",
  "QC",
  "QA",
  "QAM",
  "CAPA",
  "PFC",
  "SOP",
  "QMS",
  "ASTM",
  "PPM",
  "ERP",
  "MES",
  "OEE",
  "FMEA",
  "SPC",
  "TPU",
  "EVA",
  "PU",
  "RB",
  "LED",
  "UV",
  "N/A",
  "NA",
  "OK",
  "NG",
  "PASS",
  "FAIL",
  "ID",
  "NO",
  "NO.",
  "REV",
  "REV.",
  "STD",
  "MM",
  "CM",
  "KG",
  "PSI",
  "BAR",
  "SEC",
  "MIN",
  "HR",
  "DEG",
  "P/O",
  "PO",
  "BOM",
  "CFM",
  "DEV",
  "PROD",
  "PLC", "USB", "WI-FI", "HTTP", "HTTPS", "TCP", "IP", "AC", "DC",
]);

/**
 * Known footwear brands that produce SOP technical manuals
 */
export const FOOTWEAR_BRANDS = new Set([
  "NIKE",
  "JORDAN",
  "CONVERSE",
  "VANS",
  "ADIDAS",
  "PUMA",
  "REEBOK",
  "ASICS",
  "NEW BALANCE",
  "BALANCE",
  "CHING LUH",
  "CHINGLUH",
  "HOKA",
  "SALOMON",
  "ON",
  "RUNNING",
  "BROOKS",
  "SAUCONY",
  "MIZUNO",
  "UNDER ARMOUR",
  "ARMOUR",
  "TIMBERLAND",
  "SKECHERS",
  "LI-NING",
  "ANTA",
  "FILA",
  "CROCS",
  "BIRKENSTOCK",
  "MERRELL",
]);

/**
 * Recognized shoe model series, technologies, silhouette names, and SOP model attributes
 */
export const FOOTWEAR_MODEL_TOKENS = new Set([
  // Lines & Tech
  "SB", "ZOOM", "AIR", "MAX", "PRO", "RETRO", "FORCE", "DUNK", "PEGASUS", "VAPORMAX",
  "METCON", "REACT", "BLAZER", "INVINCIBLE", "VOMERO", "CORTEZ", "WAFFLE", "DOWNSHIFTER",
  "REVOLUTION", "STRUCTURE", "WINFLO", "INFINITYRN", "INFINITY", "FLYKNIT", "FREE", "FLEX",
  // Signature Lines & Silhouettes
  "NYJAH", "GIANNIS", "FREAK", "LEBRON", "KOBE", "PROTRO", "KD", "JA", "BOOK", "SABRINA",
  "LUKA", "TATUM", "ZION", "GT", "CUT", "JUMP", "VAPORFLY", "ALPHAFLY", "STREAKFLY",
  "TIEMPO", "MERCURIAL", "PHANTOM", "CHUCK", "TAYLOR", "ALL-STAR", "ONE-STAR", "SK8-HI", "OLD-SKOOL",
  // Multi-brand lines & models
  "CPFM", "FLEA", "KAYANO", "NIMBUS", "GEL", "BONDI", "CLIFTON", "SPEEDGOAT", "XT-6", "GHOST",
  "ADRENALINE", "SAMBA", "GAZELLE", "CAMPUS", "STAN", "SMITH", "ULTRABOOST", "SUPERSTAR", "SUEDE",
  // Cuts, tiers, season & document tags
  "LOW", "MID", "HIGH", "OG", "SE", "QS", "SP", "NRG", "PRM", "PREMIUM", "PLUS",
  "FA24", "FA25", "FA26", "SP24", "SP25", "SP26", "SU24", "SU25", "SU26", "HO24", "HO25", "HO26",
  "SAMPLE", "STAGE", "CFM", "DEV", "PROD", "QA", "ISQ", "IPQC", "SOP", "MANUAL",
  "MODEL", "STYLE", "COLOR", "COLORWAY", "CODE", "REV", "ROUND", "SPEC"
]);

/**
 * Known brand names, shoe models, or standard series that are non-translatable
 */
const BRAND_AND_MODELS = new Set([
  ...FOOTWEAR_BRANDS,
  ...FOOTWEAR_MODEL_TOKENS,
]);

/**
 * Detects whether a string is a shoe model name, brand title, or footwear product specification code.
 * Shoe names must never be translated into Vietnamese or sent to the LLM.
 * Dynamically handles any factory development code, style-color code, or generic model without hardcoding.
 * E.g.
 * - "NIKE SB ZOOM NYJAH 4"
 * - "NIKE SB ZOOM NYJAH 4(SB-077-A)"
 * - "FD0736-001" (Nike 9-char style code)
 * - "CW2288-111"
 * - "LQ-075W-1", "SB-077-A-1", "W-088", "(SB-077-C)"
 * - "Model A", "Model X-99", "Mẫu 1"
 * - "ASICS GEL-KAYANO 31", "NEW BALANCE 1906R", "HOKA CLIFTON 9"
 */
export function isShoeModelName(text: string): boolean {
  if (!text) return false;
  let trimmed = text.trim();
  if (!trimmed) return false;

  // Strip common label prefixes like "Model:", "Tên hình thể:", "Hình thể:", "Tên giày:", "Tên mẫu:"
  const viLabelMatch = trimmed.match(/^(?:tên\s*(?:hình\s*thể|giày|mẫu)|hình\s*thể|mẫu\s*giày|model(?:\s*name)?)\s*[:：\-]\s*/i);
  if (viLabelMatch) {
    trimmed = trimmed.slice(viLabelMatch[0].length).trim();
  } else if (hasViDiacritics(trimmed)) {
    return false;
  }

  // 1. Generic Model labels: "Model A", "Model 01", "Model X-99", "Mẫu 1", "Sample #1"
  if (/^(?:model|mẫu|sample|hình\s*thể|style|code|art(?:icle)?)\s*[:#\-]?\s*([A-Z0-9\-\.\/]+)$/i.test(trimmed)) {
    return true;
  }

  // 2. Standard Footwear Style/Color Codes (e.g. Nike 9-character code "FD0736-001", "CW2288-111", "315122-111", "DD1391-100")
  if (/^\(?[A-Z0-9]{5,8}[-_/]\d{3}\)?$/i.test(trimmed)) {
    return true;
  }

  // 3. Dynamic Factory Development / Sample / Spec codes (e.g. "LQ-075W-1", "SB-077-A-1", "W-088", "HF-001", "FB-100-2", "(SB-077-C)", "SBQ-083-6", "DEV-2025-1")
  // Requires at least one digit and one separator (- / . _) to avoid catching English hyphenated words like no-sew
  if (/\d/.test(trimmed) && /^\(?#?[A-Z0-9]{1,8}(?:[-_/\.][A-Z0-9]{1,8})+\)?$/i.test(trimmed)) {
    return true;
  }

  // 4. Check if string contains at least one recognized footwear brand or prominent model keyword
  const upper = trimmed.toUpperCase();
  const hasBrandOrModelKeyword =
    /\b(?:NIKE|JORDAN|CONVERSE|VANS|ADIDAS|PUMA|REEBOK|ASICS|NEW\s*BALANCE|CHING\s*LUH|HOKA|SALOMON|ON|BROOKS|SAUCONY|MIZUNO|UNDER\s*ARMOUR|TIMBERLAND|SKECHERS|LI-NING|ANTA|AIR\s*FORCE|AIR\s*MAX|ZOOM|PEGASUS|VOMERO|METCON|BLAZER|DUNK|NYJAH|LEBRON|KOBE|GIANNIS|VAPORMAX|FREE\s*METCON|INVINCIBLE|INFINITYRN|KAYANO|NIMBUS|GEL|BONDI|CLIFTON|SPEEDGOAT|XT-6|GHOST|ADRENALINE|SAMBA|GAZELLE|STAN\s*SMITH|ULTRABOOST|CPFM|FLEA)\b/i.test(upper);

  if (!hasBrandOrModelKeyword) {
    return false;
  }

  // Tokenize by spaces and enclosing punctuation, preserving hyphens
  const rawTokens = trimmed
    .replace(/[\(\)\[\]\{\}\<\>\"\'\,]/g, " ")
    .split(/\s+/)
    .filter(Boolean);

  if (rawTokens.length === 0) return false;

  // Every token must belong to brands, model lines, numbers, or alphanumeric spec codes
  const allTokensValid = rawTokens.every((token) => {
    const cleanToken = token.replace(/^[#\.\:\-]+|[\.\:\-]+$/g, "").toUpperCase();
    if (!cleanToken) return true;
    if (FOOTWEAR_BRANDS.has(cleanToken) || FOOTWEAR_MODEL_TOKENS.has(cleanToken) || TECHNICAL_ACRONYMS.has(cleanToken)) {
      return true;
    }
    // Numbers: 1, 2, 4, 90, 95, 270, etc.
    if (/^\d+$/.test(cleanToken)) return true;
    // Roman numerals: I, II, III, IV, V, VI, etc.
    if (/^[IVXLCDM]+$/i.test(cleanToken)) return true;
    // Year/model year: '07, 77, 2025
    if (/^(?:'\d{2}|\d{2,4})$/.test(cleanToken)) return true;
    // Product codes with numbers & letters: SB-077-A, SB-077-P-1, SBQ-083, CW2288-111, FD0736-001, W-088
    if (/\d/.test(cleanToken) && /^[A-Z0-9\-\.\/]+$/.test(cleanToken)) return true;
    // Short alphanumeric tokens (e.g. SB, OG, SE, A, P, C)
    if (cleanToken.length <= 4 && /^[A-Z0-9]+$/.test(cleanToken)) return true;
    // Hyphenated composite tokens (e.g. GEL-KAYANO, AIR-MAX, OLD-SKOOL)
    const subParts = cleanToken.split(/[-_/]/);
    if (
      subParts.length > 1 &&
      subParts.every((p) => {
        const up = p.toUpperCase();
        return (
          FOOTWEAR_BRANDS.has(up) ||
          FOOTWEAR_MODEL_TOKENS.has(up) ||
          TECHNICAL_ACRONYMS.has(up) ||
          /^\d+$/.test(up) ||
          /^[IVXLCDM]+$/i.test(up) ||
          up.length <= 4 ||
          (/\d/.test(up) && /^[A-Z0-9]+$/.test(up))
        );
      })
    ) {
      return true;
    }
    return false;
  });

  return allTokensValid;
}

/**
 * Robust non-translatable detection.
 * Identifies:
 * - ISO standards (e.g., ISO 9001, ISO 14001)
 * - Footwear technical acronyms (e.g., IPQC, ISQ, SPI, CTQ, QC, QA, CAPA)
 * - Brand names & shoe models (e.g., Nike, Air Jordan, Nike SB Zoom Nyjah 4)
 * - Model numbers & product codes (e.g., Model XYZ-100, ABC-123, SB-077-A-1, (SBQ-083-6))
 * - Pure numbers, percentages, dates, measurements (e.g., 2026, 98.5%, 12/05/2024, 1.5mm, 10-12)
 * - Solitary punctuation, bullets, symbols (*, #, -, •)
 */
export function isNonTranslatable(text: string): boolean {
  if (!text) return false;
  const trimmed = text.trim();
  if (!trimmed) return true;

  // 0. Shoe models & footwear brand series (Ching Luh SOP Rule: never translate model names)
  if (isShoeModelName(trimmed)) return true;

  // Text with Vietnamese diacritics or recognized Vietnamese phrases contains translatable words
  if (hasViDiacritics(trimmed) || isVietnameseText(trimmed)) return false;

  if (/^(?:AC|DC)\s*\d+(?:[.,]\d+)?\s*V$/i.test(trimmed)) return true;
  if (/^[A-Z]{2,6}\s+[A-Z]{1,6}\d+[A-Z0-9-]*$/.test(trimmed)) return true;
  if (/^https?:\/\/\S+$|^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(trimmed)) return true;

  // 1. Solitary bullets or symbols
  if (/^[\*•\-\#\:\/\,\.\(\)\[\]\{\}\_]+$/.test(trimmed)) return true;

  // 2. Pure numbers, decimals, percentages, ranges, or numeric codes (e.g. "2026", "98.5%", "10-12", "1.5mm")
  if (/^\d+(?:[.,]\d+)?(?:\s*(?:%|mm|cm|m|kg|g|spi|bar|psi|°c|°f|s|sec|min|h|hrs?))?$/i.test(trimmed)) {
    return true;
  }
  if (/^\d+(?:[.,]\d+)?\s*[-–—~]\s*\d+(?:[.,]\d+)?(?:\s*(?:%|mm|cm|m|kg|g|spi|bar|psi|°c|°f|s|sec|min|h|hrs?))?$/i.test(trimmed)) {
    return true;
  }

  // 3. Dates (e.g., "12/05/2024", "2026-10-02", "22/9/2026")
  if (/^\d{1,4}[-\/\.]\d{1,2}[-\/\.]\d{1,4}$/.test(trimmed)) return true;

  // 4. ISO standards (e.g., "ISO 9001", "ISO 14001", "ISO/IEC 17025")
  if (/^ISO(?:\s*|\/IEC\s*)\d+(?:[-:]\d+)?$/i.test(trimmed)) return true;

  // 5. Standard Model / Product code patterns (e.g., "Model XYZ-100", "ABC-123", "SB-077-A-1", "(SBQ-083-6)")
  if (/\d/.test(trimmed) && /^(?:model\s+)?[A-Z0-9]{1,6}(?:[-_][A-Z0-9]+)+(?:\s*\([A-Z0-9\-]+\))?$/i.test(trimmed)) {
    return true;
  }
  if (/^\(?[A-Z]{2,4}[-_]\d{2,4}(?:[-_][A-Z0-9]+)*\)?$/i.test(trimmed)) {
    return true;
  }

  // Purchase order, production batch, and style code patterns (e.g. "P/O 2026-X1", "PO #123", "LOT-45A", "COLOR #101", "SIZE 9.5")
  // Must contain at least one digit or '#' so normal English phrases like "Color matching", "Style guide", "Item list" are not classified as non-translatable codes.
  if (/^(?:P\/O|PO|BOM|LOT|STYLE|COLOR|SIZE|ITEM)(?:\s*[\#:]\s*|\s+)[A-Z0-9\-_\/]*\d[A-Z0-9\-_\/]*$/i.test(trimmed)) {
    return true;
  }
  if (/^(?:P\/O|PO|BOM|LOT|STYLE|COLOR|SIZE|ITEM)\s*\#[A-Z0-9\-_\/]+$/i.test(trimmed)) {
    return true;
  }

  // 6. Single acronym / technical token (e.g., "IPQC", "ISQ", "SPI", "QC", "Nike")
  const cleanWord = trimmed.replace(/^[#\(\[\{\.\:]+|[\)\]\}\.\:\,]+$/g, "").trim().toUpperCase();
  if (TECHNICAL_ACRONYMS.has(cleanWord)) return true;
  if (BRAND_AND_MODELS.has(cleanWord)) return true;

  // 7. Multi-word Brand / Model combinations (e.g., "Nike Air Jordan", "Model XYZ-100")
  if (/^(?:Model\s+[A-Z0-9\-]+|Nike(?:\s+[A-Za-z0-9\-]+)*)$/i.test(trimmed)) {
    const tokens = trimmed.split(/\s+/).map((t) => t.toUpperCase());
    if (tokens.every((t) => BRAND_AND_MODELS.has(t) || /^[A-Z0-9\-]+$/.test(t))) {
      return true;
    }
  }

  // 8. SPI Stitch density canonical pattern (e.g., "SPI 9-10 stitches/inch")
  if (/^SPI\s+\d+(?:-\d+)?\s+stitches\/inch$/i.test(trimmed)) return true;

  // 9. Inspection photo evaluation labels (GOOD, NO GOOD, OK, NG, PASS, FAIL)
  if (isInspectionStatusLabel(trimmed)) return true;

  return false;
}

/**
 * Detects universal inspection photo labels (GOOD, NO GOOD, OK, NG, PASS, FAIL)
 */
export function isInspectionStatusLabel(text: string): boolean {
  if (!text) return false;
  const rawClean = text.replace(/^[#\(\[\{\.\:\*]+|[\)\]\}\.\:\,]+$/g, "").trim();
  const strippedNumberClean = text
    .replace(/^(?:\s*[\*•\-#\d+\.\:\)\(\[\]\{\}①-⑳]+\s*)+/, "")
    .replace(/[\)\]\}\.\:\,]+$/g, "")
    .trim();
  const pattern = /^(?:GOOD|NO\s*GOOD|OK|NG|PASS|FAIL|REJECT|ACCEPT|SAMPLE|DEFECT|CORRECT|INCORRECT|N\/A)$/i;
  return pattern.test(rawClean) || (strippedNumberClean.length > 0 && pattern.test(strippedNumberClean));
}

/**
 * English Immunity Shield:
 * Identifies tokens and phrases that are already English, technical standards,
 * shoe models, or inspection labels in footwear manufacturing SOPs,
 * which MUST NEVER be translated, modified, or re-translated by AI.
 */
export function isEnglishImmunityProtected(text: string, sourceLang: string = "vi"): boolean {
  if (!text || !text.trim()) return false;
  const trimmed = text.trim();

  // If text is recognized Vietnamese (accented or unaccented), it CANNOT be immune from translation!
  if (sourceLang === "vi" && isVietnameseText(trimmed)) return false;

  // 1. Universal inspection evaluation labels (GOOD, NO GOOD, OK, NG, PASS, FAIL...)
  if (isInspectionStatusLabel(trimmed)) return true;

  // 2. Technical acronyms, shoe models, standard symbols, ISO, SPI
  if (isNonTranslatable(trimmed) || isShoeModelName(trimmed)) return true;

  // 3. When translating VI -> EN, any text without Vietnamese diacritics that is pure English
  if (sourceLang === "vi" && !hasViDiacritics(trimmed) && isPureEnglish(trimmed)) {
    return true;
  }

  return false;
}

/**
 * Checks whether a short token is merely an item/step number prefix rather than actual substantive text
 * (e.g. "CTQ 1", "CTP 5", "Step 2", "1.", "#1")
 */
export function isItemPrefixOrCode(str: string): boolean {
  if (!str) return false;
  const clean = str.replace(/^[#\(\[\{\.\:\*\-\s]+|[\)\]\}\.\:\,\-\s]+$/g, "").trim();
  return /^(?:CTQ|CTP|SOP|QC|QA|STEP|ITEM|PART|NO|STT)?\s*#?\d+[a-z]?$/i.test(clean);
}

/**
 * Detects whether a string is genuine parallel bilingual text containing both English and Vietnamese components
 * (e.g. "Final Inspection\nKiểm tra cuối cùng", or "Toe shape - Hình dạng mũi", or "Color matching-Phối màu liệu")
 * Distinguishes genuine parallel bilingual pairs from Vietnamese sentences with embedded loanwords/parentheses
 * (e.g. "Kiểm tra vị trí logo (Tongue label) - Phải cân đối hai bên", "May viền (Collar stitch): Mũi may đều").
 */
export function isBilingualText(text: string): boolean {
  if (!text) return false;
  const trimmed = text.trim();

  // Model condition / header lines are never inline bilingual text
  if (/^\s*\*?\s*(?:đối\s*với|áp\s*dụng\s*cho|dành\s*cho|model\s*[:\s\-]|mẫu\s*[:\s\-])/i.test(trimmed)) {
    return false;
  }

  // Multi-line bilingual check: at least one line pure English and at least one line with Vietnamese diacritics
  if (trimmed.includes("\n")) {
    const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length >= 2) {
      const hasEn = lines.some((l) => isPureEnglish(l) && !isItemPrefixOrCode(l));
      const hasVi = lines.some((l) => hasViDiacritics(l));
      if (hasEn && hasVi) return true;
    }
  }

  // Standalone Parenthetical bilingual check: e.g. "Toe shape (Hình dạng mũi)" or "Hình dạng mũi (Toe shape)"
  // The ENTIRE string is of the form Term1 (Term2) with no additional clauses/instructions
  const parenMatch = trimmed.match(/^([^\(\)]+?)\s*\(([^\(\)]+?)\)$/);
  if (parenMatch) {
    const part1 = parenMatch[1].trim();
    const part2 = parenMatch[2].trim();
    const p1En = isPureEnglish(part1) && !isNonTranslatable(part1) && !isItemPrefixOrCode(part1);
    const p1Vi = hasViDiacritics(part1);
    const p2En = isPureEnglish(part2) && !isNonTranslatable(part2) && !isItemPrefixOrCode(part2);
    const p2Vi = hasViDiacritics(part2);
    if ((p1En && p2Vi) || (p1Vi && p2En)) {
      return true;
    }
  }

  // Single-line hyphen / slash / pipe delimited bilingual check
  // Note: Parentheses are NOT delimiters for this check; strip parenthesized loanwords/specs first
  const textWithoutParens = trimmed.replace(/\([^\(\)]*\)/g, " ").replace(/\s+/g, " ").trim();

  const MEASUREMENT_UNITS = new Set([
    "inch", "inches", "cm", "mm", "m", "kg", "g", "spi", "sec", "min", "hr", "hour", "hours",
    "bar", "psi", "rpm", "prs", "pair", "pairs", "deg", "degree", "c", "f", "cm2", "cm²", "m2", "m²",
    "kg/cm²", "m/s", "lỗ", "mũi"
  ]);

  if (/[-–—\/\|]/.test(textWithoutParens)) {
    // Delimit by hyphen, dash, slash, or pipe
    const parts = textWithoutParens.split(/\s*[-–—\/\|]\s*|[-–—\/\|]/).map((p) => p.trim()).filter(Boolean);
    if (parts.length === 2) {
      const p0Lower = parts[0].toLowerCase();
      const p1Lower = parts[1].toLowerCase();
      if (MEASUREMENT_UNITS.has(p0Lower) || MEASUREMENT_UNITS.has(p1Lower)) {
        return false;
      }
      const lenRatio = Math.min(parts[0].length, parts[1].length) / Math.max(parts[0].length, parts[1].length);
      if (lenRatio < 0.28) {
        return false;
      }

      const p0En = isPureEnglish(parts[0]) && !isNonTranslatable(parts[0]) && !isItemPrefixOrCode(parts[0]);
      const p0Vi = hasViDiacritics(parts[0]);
      const p1En = isPureEnglish(parts[1]) && !isNonTranslatable(parts[1]) && !isItemPrefixOrCode(parts[1]);
      const p1Vi = hasViDiacritics(parts[1]);

      // Exactly one side must be English and the other side must have Vietnamese diacritics
      if ((p0En && p1Vi && !p0Vi) || (p1En && p0Vi && !p1En)) {
        return true;
      }
    } else if (parts.length > 2) {
      const viParts = parts.filter(hasViDiacritics);
      const enParts = parts.filter((p) => isPureEnglish(p) && !isNonTranslatable(p) && !isItemPrefixOrCode(p) && !MEASUREMENT_UNITS.has(p.toLowerCase()));
      if (enParts.length >= 1 && viParts.length === 1 && (enParts.length + viParts.length === parts.length)) {
        const totalViLen = viParts.reduce((acc, p) => acc + p.length, 0);
        const totalEnLen = enParts.reduce((acc, p) => acc + p.length, 0);
        const lenRatio = Math.min(totalViLen, totalEnLen) / Math.max(totalViLen, totalEnLen);
        if (lenRatio >= 0.28) {
          return true;
        }
      }
    }
  }

  return false;
}

/**
 * Generates an MD5 source hash of canonical text for stable tracking across slides
 */
export function computeSourceHash(text: string): string {
  const canon = canonicalizeText(text);
  return crypto.createHash("md5").update(canon).digest("hex").slice(0, 16);
}

/**
 * Core text-unit classifier.
 * Categorizes each text unit into one of 8 statuses with high confidence and safety guardrails.
 */
export function classifyTextUnit(
  sourceText: string,
  location: TextUnitLocation,
  options: {
    sourceLang?: string;
    targetLang?: string;
    docTM?: DocumentTranslationMemory;
    approvedGlossary?: TerminologyEntry[];
    existingTranslation?: string;
    containerBilingual?: boolean;
    containerHasVietnamese?: boolean;
    containerHasEnglish?: boolean;
    isInspectionItem?: boolean;
  }
): {
  status: TextUnitStatus;
  reason: string;
  suggestedTranslation?: string;
  confidence: number;
} {
  const text = sourceText.trim();
  const sourceLang = options.sourceLang || "vi";
  const targetLang = options.targetLang || "en";

  // 0. Non-translatable Check (Numbers, Acronyms, Model Codes, ISO, Shoe Models, Status Labels)
  if (isInspectionStatusLabel(text)) {
    return {
      status: "NON_TRANSLATABLE",
      reason: "Ký hiệu nhãn kiểm tra hình ảnh đạt chuẩn (GOOD/NO GOOD/OK/NG); bảo toàn nguyên trạng.",
      confidence: 1.0,
    };
  }

  if (isNonTranslatable(text)) {
    const isShoe = isShoeModelName(text);
    return {
      status: "NON_TRANSLATABLE",
      reason: isShoe
        ? "Tên thương hiệu, hình thể giày hoặc mã mẫu kỹ thuật (giữ nguyên, không dịch lại)"
        : "Technical acronym, standard, model code, ID, date, or numeric value",
      confidence: 1.0,
    };
  }

  // 1. English Immunity Shield: Pure English content
  if (isEnglishImmunityProtected(text, sourceLang)) {
    return {
      status: "ALREADY_TRANSLATED",
      reason: isPureEnglish(text)
        ? "Nội dung đã ở tiếng Anh; giữ nguyên. Chưa xác nhận độ đầy đủ và đúng nghĩa."
        : isShoeModelName(text)
        ? "Tên thương hiệu, hình thể giày hoặc mã mẫu kỹ thuật; giữ nguyên."
        : "Thuật ngữ kỹ thuật/mã chuẩn/số liệu; giữ nguyên.",
      confidence: 1.0,
    };
  }

  // 2. Inspection Item Column Handling (Production Rule #3 & SOP standard)
  if (options.isInspectionItem) {
    if (isBilingualText(text)) {
      return {
        status: "ALREADY_TRANSLATED",
        reason: "Inspection item already contains bilingual EN-VI specification",
        confidence: 0.98,
      };
    }
  }

  // 3. Container-level Bilingual Check (e.g. English title with Vietnamese below in same shape/cell)
  if (options.containerBilingual) {
    return {
      status: "ALREADY_TRANSLATED",
      reason: "Text container already has bilingual pair (English & Vietnamese)",
      suggestedTranslation: options.existingTranslation && options.existingTranslation.trim().toLowerCase() !== text.toLowerCase() ? polishSopText(options.existingTranslation) : undefined,
      confidence: 0.95,
    };
  }

  // 4. Explicit Existing Target Translation check (Priority over in-text mixed words like 'mũi /inch')
  if (options.existingTranslation && options.existingTranslation.trim()) {
    const ext = options.existingTranslation.trim();
    if (ext.toLowerCase() !== text.toLowerCase()) {
      return {
        status: "ALREADY_TRANSLATED",
        reason: "Slide or cell already provides a distinct translated version",
        suggestedTranslation: polishSopText(ext),
        confidence: 0.95,
      };
    }
  }

  // 5. In-text Bilingual Check
  if (isBilingualText(text)) {
    return {
      status: "MIXED_LANGUAGE",
      reason: "Text unit contains mixed English and Vietnamese content",
      confidence: 0.92,
    };
  }

  // 6. Locked Terminology / Company Glossary Check (Priority 1)
  const canonKey = canonicalizeText(text);
  const exactKey = exactCanonicalKey(text);

  if (options.approvedGlossary && options.approvedGlossary.length > 0) {
    for (const entry of options.approvedGlossary) {
      if (!entry.sourceTerm || !entry.targetTerm) continue;
      const srcClean = entry.sourceTerm.trim();
      const tgtClean = cleanTargetTerm(entry.targetTerm).trim();
      if (!srcClean || !tgtClean) continue;

      if (exactCanonicalKey(srcClean) === exactKey || canonicalizeText(srcClean) === canonKey) {
        return {
          status: "LOCKED_TERMINOLOGY",
          reason: `Exact match in approved company glossary (${entry.category || "General"})`,
          suggestedTranslation: tgtClean,
          confidence: 1.0,
        };
      }
    }
  }

  // 6.5. Internal SOP Approved Examples Check (Workspace & Database Sync)
  try {
    const internalExamples = [
      ...(typeof db !== "undefined" && db.getInternalSopExamples ? db.getInternalSopExamples(sourceLang, targetLang) : []),
      ...INTERNAL_SOP_EXAMPLES.filter((e) => e.sourceLanguage === sourceLang && e.targetLanguage === targetLang),
    ];
    const internalMatch = findInternalSopExample(text, internalExamples);
    if (internalMatch) {
      return {
        status: "LOCKED_TERMINOLOGY",
        reason: "Mẫu câu SOP nội bộ đã duyệt từ Không gian làm việc (Workspace)",
        suggestedTranslation: polishSopText(internalMatch),
        confidence: 1.0,
      };
    }
  } catch {}

  // 7. Translation Memory (TM) Check (Priority 2)
  if (options.docTM) {
    const tmPlan = options.docTM.planTranslations([
      {
        id: "probe",
        sourceText: text,
        slideIndex: location.slideIndex,
        shapeIndex: location.shapeIndex,
        paragraphIndex: location.paragraphIndex,
        sheetName: location.sheetName,
        cellAddress: location.cellAddress,
      },
    ]);

    if (tmPlan.preResolved.has("probe")) {
      const match = tmPlan.preResolved.get("probe")!;
      return {
        status: "TM_REUSE",
        reason: "Exact or canonical match in Document Translation Memory",
        suggestedTranslation: polishSopText(match),
        confidence: 0.95,
      };
    }
  }

  // 8. Language Target Analysis
  // Scenario A: Document translation is Vietnamese -> English (SOP standard)
  if (sourceLang === "vi" && targetLang === "en") {
    // If text has Vietnamese diacritics or is recognized as Vietnamese, it definitely needs translation!
    if (hasViDiacritics(text) || isVietnameseText(text)) {
      return {
        status: "NEEDS_TRANSLATION",
        reason: "Vietnamese text requiring translation to English",
        confidence: 0.95,
      };
    }

    // If pure English and not non-translatable:
    if (isPureEnglish(text)) {
      // If the surrounding container already has both English and Vietnamese,
      // this English line is already the translated English counterpart!
      if (options.containerHasVietnamese) {
        return {
          status: "ALREADY_TRANSLATED",
          reason: "English line paired with Vietnamese in the same container",
          confidence: 0.95,
        };
      }

      // In an already translated 80-slide deck, English text on translated slides (e.g. 1-62)
      // represents already translated output!
      // But new English content in newly added slides (e.g. 63-68) or new boxes might be
      // English-source needing translation into Vietnamese (or vice-versa).
      // If pure English without any paired translation and not acronym:
      return {
        status: "ALREADY_TRANSLATED",
        reason: "Already translated English text",
        confidence: 0.9,
      };
    }
  }

  // Scenario B: Document translation is English -> Vietnamese (New English content arriving from HQ)
  if (sourceLang === "en" && targetLang === "vi") {
    // If text has Vietnamese diacritics, it is ALREADY translated into Vietnamese!
    if (hasViDiacritics(text)) {
      return {
        status: "ALREADY_TRANSLATED",
        reason: "Already in Vietnamese target language",
        confidence: 0.95,
      };
    }

    // Pure English text without translation:
    if (isPureEnglish(text)) {
      // If container already has Vietnamese counterpart:
      if (options.containerHasVietnamese) {
        return {
          status: "ALREADY_TRANSLATED",
          reason: "English source text already paired with Vietnamese translation",
          confidence: 0.95,
        };
      }

      // Genuinely new English content requiring translation:
      return {
        status: "NEEDS_TRANSLATION",
        reason: "New English content requiring translation to Vietnamese",
        confidence: 0.95,
      };
    }
  }

  // 9. Ambiguous or Mixed State -> REVIEW_REQUIRED (Conservative safety guardrail)
  return {
    status: "REVIEW_REQUIRED",
    reason: "Ambiguous language state or mixed format requiring user verification",
    confidence: 0.6,
  };
}

/**
 * Intelligent PPTX Gap Scanner.
 * Scans all slides in the presentation, inspects shapes, text containers, and tables,
 * builds Document TM, and classifies every text unit.
 */
export async function auditPptxGaps(
  buffer: Buffer,
  fileNameOrOptions: string | any = "presentation.pptx",
  options?: {
    sourceLang?: string;
    targetLang?: string;
    sourceLanguage?: string;
    targetLanguage?: string;
    mode?: string;
    customDocTM?: DocumentTranslationMemory;
    approvedGlossary?: TerminologyEntry[];
    terminologyPlan?: import("../terminology/document-plan").DocumentTerminologyPlan;
    terminologyScopeByPart?: Record<string, string>;
    additionalTerminologyObservations?: import("../terminology/document-plan").TerminologyObservation[];
    apiKey?: string;
    autoAiCascade?: boolean;
  }
): Promise<SmartAuditReport> {
  const fileName = typeof fileNameOrOptions === "string" ? fileNameOrOptions : "presentation.pptx";
  const rawOpts = typeof fileNameOrOptions === "object" ? fileNameOrOptions : (options || {});
  const effOptions = {
    ...rawOpts,
    sourceLang: rawOpts.sourceLang || rawOpts.sourceLanguage || "en",
    targetLang: rawOpts.targetLang || rawOpts.targetLanguage || "vi",
  };
  const report = await scanPptxTranslationIntelligence(buffer, fileName, effOptions);

  // Smart Cascading Scan:
  // If presentation has complex signals (model headings, ISQ slides, or duplicate steps),
  // and Gemini API key is available, automatically invoke AI Studio cascade.
  const hasModelSection = report.units.some((u) =>
    /^\s*\*?\s*(?:đối\s*với|for|áp\s*dụng\s*cho|dành\s*cho|model\s*[:\s]|mẫu\s*[:\s])\s+/i.test(u.sourceText)
  );
  const hasIsq = Boolean(
    report.requiresIsqDuplicate ||
    report.units.some((u) => u.location.isIsq) ||
    /(?:^|[^a-z0-9])(?:isq|ctq|ctp|strategy)(?:[^a-z0-9]|$)/i.test(fileName) ||
    effOptions.mode === "isq_duplicate"
  );
  const isComplex = hasModelSection || hasIsq;

  if (isComplex && effOptions.autoAiCascade !== false) {
    const geminiKey =
      effOptions.apiKey ||
      process.env.GEMINI_KEY ||
      process.env.GEMINI_API_KEY ||
      (typeof db !== "undefined" && db.getSettings ? db.getSettings()?.geminiApiKey : undefined);
    if (geminiKey) {
      const deep = await runAiDeepAudit(report, {
        apiKey: geminiKey,
        sourceLang: effOptions.sourceLang,
        targetLang: effOptions.targetLang,
      });
      const finalDeep: SmartAuditReport = {
        ...deep.report,
        requiresIsqDuplicate: hasIsq,
      };
      saveAuditTrace(fileName, finalDeep, {
        mode: effOptions.mode,
        sourceLang: effOptions.sourceLang,
        targetLang: effOptions.targetLang,
      });
      return finalDeep;
    }
  }

  const finalReport: SmartAuditReport = {
    ...report,
    requiresIsqDuplicate: hasIsq,
  };
  saveAuditTrace(fileName, finalReport, {
    mode: effOptions.mode,
    sourceLang: effOptions.sourceLang,
    targetLang: effOptions.targetLang,
  });
  return finalReport;
}

/**
 * Intelligent XLSX Gap Scanner.
 * Scans all sheets in the workbook, inspects formulas and text cells,
 * builds Document TM, and classifies every cell unit.
 */
export async function auditXlsxGaps(
  buffer: Buffer,
  fileName: string,
  options?: {
    sourceLang?: string;
    targetLang?: string;
    mode?: string;
    customDocTM?: DocumentTranslationMemory;
    approvedGlossary?: TerminologyEntry[];
  }
): Promise<SmartAuditReport> {
  const sourceLang = options?.sourceLang || "en";
  const targetLang = options?.targetLang || "vi";

  const workbook = new ExcelJS.Workbook();
  // @ts-ignore
  await workbook.xlsx.load(buffer);

  const rawApprovedGlossary =
    options?.approvedGlossary || db.getGlossaryReviewTerminology(sourceLang, targetLang);
  const approvedGlossary = rawApprovedGlossary.filter((e) => e.sourceTerm && e.targetTerm);

  const docTM = options?.customDocTM || new DocumentTranslationMemory();

  interface ExtractedCellUnit {
    id: string;
    sourceText: string;
    location: TextUnitLocation;
    hasAdjacentTranslation?: boolean;
    adjacentTargetText?: string;
  }

  const rawUnits: ExtractedCellUnit[] = [];
  const affectedSheetsSet = new Set<string>();

  workbook.eachSheet((worksheet) => {
    worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        // Skip formulas
        if (
          cell.type === ExcelJS.ValueType.Formula ||
          (cell.value && typeof cell.value === "object" && "formula" in (cell.value as any))
        ) {
          return;
        }

        let strVal = "";
        if (typeof cell.value === "string") {
          strVal = cell.value;
        } else if (cell.value && typeof cell.value === "object" && "richText" in (cell.value as any)) {
          const rich = (cell.value as any).richText;
          if (Array.isArray(rich)) {
            strVal = rich.map((r: any) => r.text || "").join("");
          }
        } else if (cell.value && typeof cell.value === "object" && "text" in (cell.value as any)) {
          strVal = String((cell.value as any).text || "");
        }

        const text = strVal.trim();
        if (!text) return;

        // Check if next column has a translation
        const nextCell = row.getCell(colNumber + 1);
        let nextText = "";
        if (typeof nextCell.value === "string") nextText = nextCell.value.trim();
        const hasAdjacent =
          Boolean(nextText) &&
          ((isPureEnglish(text) && hasViDiacritics(nextText)) ||
            (hasViDiacritics(text) && isPureEnglish(nextText)));

        rawUnits.push({
          id: `cell_${worksheet.name}_r${rowNumber}_c${colNumber}`,
          sourceText: text,
          location: {
            sheetName: worksheet.name,
            cellAddress: cell.address,
            rowNumber,
            colNumber,
          },
          hasAdjacentTranslation: hasAdjacent,
          adjacentTargetText: hasAdjacent ? nextText : undefined,
        });
      });
    });
  });

  // Pre-seed Document TM with existing translated pairs found within the spreadsheet
  const establishedPairs: { source: string; target: string }[] = [];
  for (const r of rawUnits) {
    if (r.hasAdjacentTranslation && r.adjacentTargetText) {
      establishedPairs.push({
        source: r.sourceText,
        target: r.adjacentTargetText,
      });
    }
  }

  docTM.initializeDocumentTM(
    rawUnits.map((r) => ({
      id: r.id,
      sourceText: r.sourceText,
      sheetName: r.location.sheetName,
      cellAddress: r.location.cellAddress,
      rowNumber: r.location.rowNumber,
      colNumber: r.location.colNumber,
    })),
    approvedGlossary,
    establishedPairs.map((p) => ({
      source: p.source,
      target: p.target,
      origin: "DOCUMENT",
    }))
  );

  const scannedUnits: ScannedTextUnit[] = [];

  let alreadyTranslatedCount = 0;
  let needsTranslationCount = 0;
  let tmReusableCount = 0;
  let lockedTerminologyCount = 0;
  let nonTranslatableCount = 0;
  let mixedLanguageCount = 0;
  let possibleTranslationCount = 0;
  let reviewRequiredCount = 0;

  for (const r of rawUnits) {
    const classification = classifyTextUnit(r.sourceText, r.location, {
      sourceLang,
      targetLang,
      docTM,
      approvedGlossary,
      existingTranslation: r.adjacentTargetText,
    });

    const isSelected = classification.status === "NEEDS_TRANSLATION";

    switch (classification.status) {
      case "ALREADY_TRANSLATED":
        alreadyTranslatedCount++;
        break;
      case "NEEDS_TRANSLATION":
        needsTranslationCount++;
        if (r.location.sheetName) affectedSheetsSet.add(r.location.sheetName);
        break;
      case "TM_REUSE":
        tmReusableCount++;
        break;
      case "LOCKED_TERMINOLOGY":
        lockedTerminologyCount++;
        break;
      case "NON_TRANSLATABLE":
        nonTranslatableCount++;
        break;
      case "MIXED_LANGUAGE":
        mixedLanguageCount++;
        break;
      case "POSSIBLE_TRANSLATION":
        possibleTranslationCount++;
        break;
      case "REVIEW_REQUIRED":
        reviewRequiredCount++;
        break;
    }

    scannedUnits.push({
      id: r.id,
      sourceText: r.sourceText,
      sourceHash: computeSourceHash(r.sourceText),
      canonicalText: canonicalizeText(r.sourceText),
      status: classification.status,
      location: r.location,
      suggestedTranslation: classification.suggestedTranslation,
      reason: classification.reason,
      selectedForTranslation: isSelected,
      confidence: classification.confidence,
    });
  }

  const affectedSheets = Array.from(affectedSheetsSet);
  const estimatedGeminiRequests =
    needsTranslationCount > 0 ? Math.max(1, Math.ceil(needsTranslationCount / 25)) : 0;

  return {
    fileName,
    fileType: "xlsx",
    totalUnits: scannedUnits.length,
    totalSlides: 0,
    totalSheets: workbook.worksheets.length,
    alreadyTranslatedCount,
    needsTranslationCount,
    tmReusableCount,
    lockedTerminologyCount,
    nonTranslatableCount,
    mixedLanguageCount,
    possibleTranslationCount,
    reviewRequiredCount,
    affectedSlides: [],
    affectedSheets,
    estimatedGeminiRequests,
    units: scannedUnits,
  };
}

export { runAiDeepAudit } from "./ai-deep-audit";
