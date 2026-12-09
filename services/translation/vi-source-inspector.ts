/**
 * Vietnamese Source Inspector & Intent Normalizer for Footwear SOPs
 *
 * Layer 1 (Source Normalization & Typo Detection):
 *   Detects typos, missing diacritics, and run-on clause structures in Vietnamese
 *   shop-floor input before translation, producing both:
 *   - Clean semantic guidance for LLM translation (intent-first, never literal)
 *   - Actionable source warnings for Smart Audit so the user can optionally
 *     fix typos in the original Vietnamese PPTX text with 1 click.
 *
 * Layer 2 (Row/Cell Context Grouping):
 *   Builds compact sibling context (same cell & same table row) so shorthand
 *   references like "vùng da loại bỏ" resolve cleanly against neighboring steps
 *   (e.g. step 1 defining marked rejected coating-peel leather areas).
 */

export type ViSourceIssueType = "typo" | "shorthand" | "grammar_ambiguity";

export interface ViSourceIssue {
  type: ViSourceIssueType;
  severity: "warning" | "info";
  originalFragment: string;
  suggestedSourceFix?: string;
  intendedMeaningEn?: string;
  explanationVi: string;
  canFixSource: boolean;
}

export interface ViSourceInspectionResult {
  originalText: string;
  normalizedViText: string;
  hasFixableSourceTypo: boolean;
  issues: ViSourceIssue[];
  translationHint?: string;
}

interface TypoRule {
  pattern: RegExp;
  replacement: string | ((match: string, ...args: any[]) => string);
  labelFrom: (match: string, ...args: any[]) => string;
  labelTo: (match: string, ...args: any[]) => string;
  explanationVi: string;
}

function matchCasing(source: string, replacement: string): string {
  if (!source) return replacement;
  if (source === source.toUpperCase() && source !== source.toLowerCase()) {
    return replacement.toUpperCase();
  }
  const first = source[0];
  if (first && first === first.toUpperCase() && first !== first.toLowerCase()) {
    return replacement[0].toUpperCase() + replacement.slice(1);
  }
  return replacement;
}

const VI_TYPO_RULES: TypoRule[] = [
  // Context-aware "phản" -> "phải" when acting as modal verb (safe against "phản hồi", "phản xạ", "phản quang")
  {
    pattern: /(?<![\p{L}\p{N}])(phản)(\s+(?:được|có|nằm|bằng|khớp|thẳng|đạt|đảm\s+bảo|trong\s+tiêu\s+chuẩn|kiểm\s+tra|đánh\s+dấu|tuân\s+thủ|sử\s+dụng|không\s+được|bị|giữ|làm|chặt|ép|may|dán|quét|phun))(?![\p{L}\p{N}])/giu,
    replacement: (_m, word: string, tail: string) => `${matchCasing(word, "phải")}${tail}`,
    labelFrom: (_m, word: string) => word,
    labelTo: (_m, word: string) => matchCasing(word, "phải"),
    explanationVi: "Nghi lỗi gõ phím tiếng Việt ('phản' → 'phải') trước động từ yêu cầu/bị động.",
  },
  {
    pattern: /(?<![\p{L}\p{N}])(chấp\s+nhập|chấp\s+nhạn)(?![\p{L}\p{N}])/giu,
    replacement: (_m, word: string) => matchCasing(word, "chấp nhận"),
    labelFrom: (_m, word: string) => word,
    labelTo: (_m, word: string) => matchCasing(word, "chấp nhận"),
    explanationVi: "Lỗi chính tả tiếng Việt ('chấp nhập / chấp nhạn' → 'chấp nhận').",
  },
  {
    pattern: /(?<![\p{L}\p{N}])(kiễm\s+tra|kiểm\s+trả|kiêm\s+tra)(?![\p{L}\p{N}])/giu,
    replacement: (_m, word: string) => matchCasing(word, "kiểm tra"),
    labelFrom: (_m, word: string) => word,
    labelTo: (_m, word: string) => matchCasing(word, "kiểm tra"),
    explanationVi: "Lỗi chính tả tiếng Việt ('kiễm tra / kiểm trả / kiêm tra' → 'kiểm tra').",
  },
  {
    pattern: /(?<![\p{L}\p{N}])(tiêu\s+chuẫn|tiêu\s+chẩn|tiêu\s+chuân)(?![\p{L}\p{N}])/giu,
    replacement: (_m, word: string) => matchCasing(word, "tiêu chuẩn"),
    labelFrom: (_m, word: string) => word,
    labelTo: (_m, word: string) => matchCasing(word, "tiêu chuẩn"),
    explanationVi: "Lỗi chính tả tiếng Việt ('tiêu chuẫn / tiêu chuân' → 'tiêu chuẩn').",
  },
  {
    pattern: /(?<![\p{L}\p{N}])(đánh\s+dẩu|đánh\s+dẫu)(?![\p{L}\p{N}])/giu,
    replacement: (_m, word: string) => matchCasing(word, "đánh dấu"),
    labelFrom: (_m, word: string) => word,
    labelTo: (_m, word: string) => matchCasing(word, "đánh dấu"),
    explanationVi: "Lỗi dấu tiếng Việt ('đánh dẩu' → 'đánh dấu').",
  },
  {
    pattern: /(?<![\p{L}\p{N}])(cônh\s+nhân|công\s+nhâm|công\s+nhần)(?![\p{L}\p{N}])/giu,
    replacement: (_m, word: string) => matchCasing(word, "công nhân"),
    labelFrom: (_m, word: string) => word,
    labelTo: (_m, word: string) => matchCasing(word, "công nhân"),
    explanationVi: "Lỗi gõ phím tiếng Việt ('công nhân').",
  },
  {
    pattern: /(?<![\p{L}\p{N}])(khôg|khôgn)(?![\p{L}\p{N}])/giu,
    replacement: (_m, word: string) => matchCasing(word, "không"),
    labelFrom: (_m, word: string) => word,
    labelTo: (_m, word: string) => matchCasing(word, "không"),
    explanationVi: "Lỗi gõ thiếu ký tự tiếng Việt ('khôg' → 'không').",
  },
  {
    pattern: /(?<![\p{L}\p{N}])(khong)(\s+(?:được|bị|có|nên|quá|vượt|chặt|dùng|sử\s+dụng))(?![\p{L}\p{N}])/giu,
    replacement: (_m, word: string, tail: string) => `${matchCasing(word, "không")}${tail}`,
    labelFrom: (_m, word: string) => word,
    labelTo: (_m, word: string) => matchCasing(word, "không"),
    explanationVi: "Lỗi thiếu dấu tiếng Việt ('khong' → 'không').",
  },
  {
    pattern: /(?<![\p{L}\p{N}])(tình\s+trạn)(?![\p{L}\p{N}])/giu,
    replacement: (_m, word: string) => matchCasing(word, "tình trạng"),
    labelFrom: (_m, word: string) => word,
    labelTo: (_m, word: string) => matchCasing(word, "tình trạng"),
    explanationVi: "Lỗi thiếu ký tự tiếng Việt ('tình trạn' → 'tình trạng').",
  },
  {
    pattern: /(?<![\p{L}\p{N}])(bề\s+măt|bể\s+mặt)(?![\p{L}\p{N}])/giu,
    replacement: (_m, word: string) => matchCasing(word, "bề mặt"),
    labelFrom: (_m, word: string) => word,
    labelTo: (_m, word: string) => matchCasing(word, "bề mặt"),
    explanationVi: "Lỗi dấu tiếng Việt ('bề măt / bể mặt' → 'bề mặt').",
  },
  {
    pattern: /(?<![\p{L}\p{N}])(nhũng)(\s+(?:vùng|bộ|chi|đôi|chiếc|chỗ|vị|mẫu|lỗi|phần|khu))(?![\p{L}\p{N}])/giu,
    replacement: (_m, word: string, tail: string) => `${matchCasing(word, "những")}${tail}`,
    labelFrom: (_m, word: string) => word,
    labelTo: (_m, word: string) => matchCasing(word, "những"),
    explanationVi: "Lỗi gõ dấu tiếng Việt ('nhũng' → 'những').",
  },
  {
    pattern: /(?<![\p{L}\p{N}])(khuông)(\s+(?:ép|định\s+hình|nóng|lạnh|chặt|dập|giày|đế|gót|mũi))(?![\p{L}\p{N}])/giu,
    replacement: (_m, word: string, tail: string) => `${matchCasing(word, "khuôn")}${tail}`,
    labelFrom: (_m, word: string) => word,
    labelTo: (_m, word: string) => matchCasing(word, "khuôn"),
    explanationVi: "Lỗi gõ phím tiếng Việt ('khuông' → 'khuôn').",
  },
  {
    pattern: /(?<![\p{L}\p{N}])(lớp\s+phũ|lóp\s+phủ)(?![\p{L}\p{N}])/giu,
    replacement: (_m, word: string) => matchCasing(word, "lớp phủ"),
    labelFrom: (_m, word: string) => word,
    labelTo: (_m, word: string) => matchCasing(word, "lớp phủ"),
    explanationVi: "Lỗi dấu tiếng Việt ('lớp phũ / lóp phủ' → 'lớp phủ').",
  },
  {
    pattern: /(?<![\p{L}\p{N}])(vươt)(\s+(?:tiêu\s+chuẩn|quá|mức|giới\s+hạn))(?![\p{L}\p{N}])/giu,
    replacement: (_m, word: string, tail: string) => `${matchCasing(word, "vượt")}${tail}`,
    labelFrom: (_m, word: string) => word,
    labelTo: (_m, word: string) => matchCasing(word, "vượt"),
    explanationVi: "Lỗi thiếu dấu tiếng Việt ('vươt' → 'vượt').",
  },
  {
    pattern: /(?<![\p{L}\p{N}])(sữ\s+dụng|sử\s+dung|sử\s+dũng)(?![\p{L}\p{N}])/giu,
    replacement: (_m, word: string) => matchCasing(word, "sử dụng"),
    labelFrom: (_m, word: string) => word,
    labelTo: (_m, word: string) => matchCasing(word, "sử dụng"),
    explanationVi: "Lỗi dấu tiếng Việt ('sữ dụng / sử dung / sử dũng' → 'sử dụng').",
  },
  {
    pattern: /(?<![\p{L}\p{N}])(nhiệt\s+đô)(?![\p{L}\p{N}])/giu,
    replacement: (_m, word: string) => matchCasing(word, "nhiệt độ"),
    labelFrom: (_m, word: string) => word,
    labelTo: (_m, word: string) => matchCasing(word, "nhiệt độ"),
    explanationVi: "Lỗi thiếu dấu tiếng Việt ('nhiệt đô' → 'nhiệt độ').",
  },
  {
    pattern: /(?<![\p{L}\p{N}])(áp\s+suât)(?![\p{L}\p{N}])/giu,
    replacement: (_m, word: string) => matchCasing(word, "áp suất"),
    labelFrom: (_m, word: string) => word,
    labelTo: (_m, word: string) => matchCasing(word, "áp suất"),
    explanationVi: "Lỗi thiếu dấu tiếng Việt ('áp suât' → 'áp suất').",
  },
  {
    pattern: /(?<![\p{L}\p{N}])(định\s+hinh)(?![\p{L}\p{N}])/giu,
    replacement: (_m, word: string) => matchCasing(word, "định hình"),
    labelFrom: (_m, word: string) => word,
    labelTo: (_m, word: string) => matchCasing(word, "định hình"),
    explanationVi: "Lỗi thiếu dấu tiếng Việt ('định hinh' → 'định hình').",
  },
  {
    pattern: /(?<![\p{L}\p{N}])(nguyên\s+liêu|vật\s+liêu)(?![\p{L}\p{N}])/giu,
    replacement: (_m, word: string) =>
      word.toLowerCase().startsWith("nguyên")
        ? matchCasing(word, "nguyên liệu")
        : matchCasing(word, "vật liệu"),
    labelFrom: (_m, word: string) => word,
    labelTo: (_m, word: string) =>
      word.toLowerCase().startsWith("nguyên")
        ? matchCasing(word, "nguyên liệu")
        : matchCasing(word, "vật liệu"),
    explanationVi: "Lỗi thiếu dấu tiếng Việt ('liêu' → 'liệu').",
  },
  {
    pattern: /(?<![\p{L}\p{N}])(khớp\s+vơi)(?![\p{L}\p{N}])/giu,
    replacement: (_m, word: string) => matchCasing(word, "khớp với"),
    labelFrom: (_m, word: string) => word,
    labelTo: (_m, word: string) => matchCasing(word, "khớp với"),
    explanationVi: "Lỗi thiếu dấu tiếng Việt ('khớp vơi' → 'khớp với').",
  },
];

interface ShorthandRule {
  pattern: RegExp;
  negativeLookbehindPattern?: RegExp;
  intendedMeaningEn: string;
  avoidLiteralEn: string;
  explanationVi: string;
}

const VI_FACTORY_SHORTHAND_RULES: ShorthandRule[] = [
  {
    pattern: /(?<![\p{L}\p{N}])(?:vùng|khu\s+vực|phần)\s+da\s+(?:bị\s+|đã\s+đánh\s+dấu\s+)?loại\s+bỏ(?![\p{L}\p{N}])/giu,
    intendedMeaningEn: "rejected leather areas",
    avoidLiteralEn: "areas to remove",
    explanationVi:
      'Cụm viết rút gọn xưởng ("vùng da [bị đánh dấu] loại bỏ"). Dịch đúng nghĩa QA là "rejected leather areas" (tránh dịch sát chữ "areas to remove").',
  },
  {
    pattern: /(?<![\p{L}\p{N}])da\s+(?:bị\s+|đã\s+đánh\s+dấu\s+)?loại\s+bỏ(?![\p{L}\p{N}])/giu,
    negativeLookbehindPattern: /(?<![\p{L}\p{N}])(?:vùng|khu\s+vực|phần)\s+$/iu,
    intendedMeaningEn: "rejected leather",
    avoidLiteralEn: "leather to remove",
    explanationVi:
      'Cụm viết rút gọn xưởng ("da [bị] loại bỏ"). Dịch đúng nghĩa QA là "rejected leather" (tránh dịch sát chữ "leather to remove").',
  },
  {
    pattern: /(?<![\p{L}\p{N}])(?:vùng|khu\s+vực|phần)\s+(?:bị\s+|đã\s+)?loại\s+bỏ(?![\p{L}\p{N}])/giu,
    negativeLookbehindPattern: /(?<![\p{L}\p{N}])(?:cần|phải|để|tiến\s+hành|thao\s+tác)\s+$/iu,
    intendedMeaningEn: "rejected areas",
    avoidLiteralEn: "areas to remove",
    explanationVi:
      'Cụm viết rút gọn xưởng ("vùng [bị] loại bỏ"). Dịch đúng nghĩa QA là "rejected areas" (tránh dịch sát chữ "areas to remove").',
  },
  {
    pattern: /(?<![\p{L}\p{N}])(?:hàng|sản\s+phẩm|đôi|chiếc)\s+(?:bị\s+)?loại\s+bỏ(?![\p{L}\p{N}])/giu,
    intendedMeaningEn: "rejected units / rejected shoes",
    avoidLiteralEn: "goods to remove",
    explanationVi:
      'Cụm viết rút gọn xưởng ("hàng [bị] loại bỏ"). Dịch đúng nghĩa QA là "rejected units / shoes" (tránh dịch sát chữ "to remove").',
  },
  {
    pattern: /(?<![\p{L}\p{N}])(?:liệu|nguyên\s+liệu|vật\s+liệu|bộ\s+vị|chi\s+tiết)\s+(?:bị\s+)?loại\s+bỏ(?![\p{L}\p{N}])/giu,
    intendedMeaningEn: "rejected material / rejected components",
    avoidLiteralEn: "material to remove",
    explanationVi:
      'Cụm viết rút gọn xưởng ("liệu/bộ vị [bị] loại bỏ"). Dịch đúng nghĩa QA là "rejected material / components".',
  },
  {
    pattern: /(?<![\p{L}\p{N}])công\s+nhân\s+chặt(?![\p{L}\p{N}])/giu,
    intendedMeaningEn: "cutting operator",
    avoidLiteralEn: "worker cutting / operator cut",
    explanationVi:
      'Thuật ngữ xưởng: "công nhân chặt" là chức danh "cutting operator" (tránh lặp từ "operator cutting ... cut").',
  },
];

/**
 * Inspects a Vietnamese SOP sentence for typos, factory shorthand, and run-on grammar ambiguity.
 * Returns normalized Vietnamese text (for intent-first translation & optional VI source repair)
 * along with human-friendly Vietnamese warnings for Smart Audit.
 */
export function inspectVietnameseSource(text: string): ViSourceInspectionResult {
  if (!text || !text.trim()) {
    return {
      originalText: text || "",
      normalizedViText: text || "",
      hasFixableSourceTypo: false,
      issues: [],
    };
  }

  const issues: ViSourceIssue[] = [];
  // Normalize Unicode to NFC so macOS/IME decomposed diacritics (NFD) still match reliably
  const nfcSource = text.normalize("NFC");
  let normalized = nfcSource;
  let hasFixableSourceTypo = false;

  // 1. Typo & spelling detection (high precision, safe auto-fix candidates)
  for (const rule of VI_TYPO_RULES) {
    rule.pattern.lastIndex = 0;
    const matches = [...normalized.matchAll(rule.pattern)];
    if (matches.length > 0) {
      for (const m of matches) {
        const from = rule.labelFrom(m[0], ...m.slice(1));
        const to = rule.labelTo(m[0], ...m.slice(1));
        if (from.toLowerCase() !== to.toLowerCase()) {
          hasFixableSourceTypo = true;
          if (!issues.some((i) => i.type === "typo" && i.originalFragment === from && i.suggestedSourceFix === to)) {
            issues.push({
              type: "typo",
              severity: "warning",
              originalFragment: from,
              suggestedSourceFix: to,
              explanationVi: rule.explanationVi,
              canFixSource: true,
            });
          }
        }
      }
      normalized = normalized.replace(rule.pattern, rule.replacement as any);
    }
  }

  // 2. Factory shorthand & passive-omission detection
  for (const rule of VI_FACTORY_SHORTHAND_RULES) {
    rule.pattern.lastIndex = 0;
    const match = rule.pattern.exec(normalized);
    if (!match) continue;
    // Skip shorter generic rule if a more specific leather-area rule already matched overlapping text
    if (issues.some((i) => i.type === "shorthand" && i.originalFragment.toLowerCase().includes(match[0].toLowerCase()))) {
      continue;
    }
    if (rule.negativeLookbehindPattern) {
      const prefix = normalized.slice(Math.max(0, match.index - 24), match.index);
      if (rule.negativeLookbehindPattern.test(prefix)) continue;
    }
    issues.push({
      type: "shorthand",
      severity: "info",
      originalFragment: match[0],
      intendedMeaningEn: rule.intendedMeaningEn,
      explanationVi: rule.explanationVi,
      canFixSource: false,
    });
  }

  // 3. Run-on missing-comma clause structure detection
  // E.g. "Kiểm tra liệu X trước khi chặt những vùng da bị tróc ... phải được đánh dấu không được sử dụng"
  const runOnMatch = normalized.match(
    /(trước\s+khi\s+(?:chặt|ép|may|dán|định\s+hình|lắp\s+ráp)|sau\s+khi\s+(?:chặt|ép|may|dán|định\s+hình|mài))\s+(những\s+|các\s+|vùng\s+|lớp\s+phủ\s+|bộ\s+vị\s+)[^,;.!?]{18,}(?:phải\s+được|phải\s+trong|không\s+được)/iu
  );
  if (runOnMatch) {
    const timingPhrase = runOnMatch[1];
    issues.push({
      type: "grammar_ambiguity",
      severity: "info",
      originalFragment: timingPhrase,
      explanationVi: `Câu thiếu dấu phẩy ngắt vế sau "${timingPhrase}" nên dễ bị dịch sai chủ ngữ. Hệ thống tự tách ý đúng cấu trúc câu tiếng Anh.`,
      canFixSource: false,
    });
  }

  // Build concise translation hint for LLM prompts
  const hintParts: string[] = [];
  if (hasFixableSourceTypo && normalized !== nfcSource) {
    hintParts.push(`Corrected VI source intent (fix typos before translating): "${normalized}"`);
  }
  const shorthands = issues.filter((i) => i.type === "shorthand" && i.intendedMeaningEn);
  if (shorthands.length > 0) {
    hintParts.push(
      `Factory shorthand semantics: ${shorthands
        .map((s) => `"${s.originalFragment}" means "${s.intendedMeaningEn}" (do NOT translate literally)`)
        .join("; ")}`
    );
  }
  if (runOnMatch) {
    hintParts.push(
      `Run-on VI sentence detected: resolve the missing clause boundary after "${runOnMatch[1]}" and translate the full intended QA requirement clearly (subject + finite verb + condition).`
    );
  }

  return {
    originalText: text,
    normalizedViText: normalized,
    hasFixableSourceTypo,
    issues,
    translationHint: hintParts.length > 0 ? hintParts.join(" | ") : undefined,
  };
}

/**
 * Convenience helper: returns normalized Vietnamese text with definite typos fixed
 * (used for glossary/TM matching and LLM intent recovery without altering original source on slide).
 */
export function normalizeVietnameseSourceForTranslation(text: string): string {
  return inspectVietnameseSource(text).normalizedViText;
}

export interface NeighborContextUnit {
  id: string;
  sourceText: string;
  slideIndex?: number;
  containerId?: string;
  tableId?: string;
  rowNumber?: number;
  colNumber?: number;
  isTable?: boolean;
}

/**
 * Layer 2: Builds a compact sibling context map (same cell & same table row) for each unit.
 * Ensures shorthand like "vùng da loại bỏ" in step 2 or Root Cause column sees step 1's
 * full defect definition ("những vùng da bị tróc lớp phủ vượt tiêu chuẩn chấp nhận...").
 */
export function buildNeighborContextMap(units: NeighborContextUnit[], maxContextChars = 420): Map<string, string> {
  const byContainer = new Map<string, NeighborContextUnit[]>();
  const bySlideRow = new Map<string, NeighborContextUnit[]>();

  for (const u of units) {
    const slideKey = String(u.slideIndex ?? 0);
    if (u.containerId) {
      const cKey = `${slideKey}::${u.containerId}`;
      if (!byContainer.has(cKey)) byContainer.set(cKey, []);
      byContainer.get(cKey)!.push(u);
    }
    if (u.isTable && u.rowNumber !== undefined) {
      const rKey = `${slideKey}::${u.tableId || "tbl"}::row_${u.rowNumber}`;
      if (!bySlideRow.has(rKey)) bySlideRow.set(rKey, []);
      bySlideRow.get(rKey)!.push(u);
    }
  }

  const contextMap = new Map<string, string>();
  for (const u of units) {
    const slideKey = String(u.slideIndex ?? 0);
    const snippets: string[] = [];
    const seen = new Set<string>([u.sourceText.trim()]);

    // 1. Same cell / same container siblings first (highest semantic relevance)
    if (u.containerId) {
      const siblings = byContainer.get(`${slideKey}::${u.containerId}`) || [];
      for (const s of siblings) {
        const t = s.sourceText.trim();
        if (!t || seen.has(t) || t.length < 4) continue;
        seen.add(t);
        snippets.push(t);
      }
    }

    // 2. Same table row sibling cells (e.g., Defect Title col + Inspection Criteria col for Root Cause col)
    if (u.isTable && u.rowNumber !== undefined) {
      const rowSiblings = bySlideRow.get(`${slideKey}::${u.tableId || "tbl"}::row_${u.rowNumber}`) || [];
      for (const s of rowSiblings) {
        const t = s.sourceText.trim();
        if (!t || seen.has(t) || t.length < 4) continue;
        seen.add(t);
        snippets.push(t);
      }
    }

    if (snippets.length > 0) {
      let joined = "";
      for (const sn of snippets) {
        const next = joined ? `${joined} | ${sn}` : sn;
        if (next.length > maxContextChars) {
          if (!joined) joined = sn.slice(0, maxContextChars - 1) + "…";
          break;
        }
        joined = next;
      }
      if (joined) {
        contextMap.set(u.id, joined);
      }
    }
  }

  return contextMap;
}
