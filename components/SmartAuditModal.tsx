"use client";

import React, { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { X, Zap, ShieldCheck, Filter, ArrowRight, RefreshCw, Pencil, Check, RotateCcw, BookOpen, Layers, CheckSquare, Square, SlidersHorizontal, ChevronDown, ChevronRight, Sparkles, Link2, AlertTriangle, Presentation, Maximize2, Minimize2, Loader2, CheckCircle2 } from "lucide-react";
import type { SmartAuditReport, TextUnitStatus, TranslationAuditGroup, ScannedTextUnit } from "@/services/translation/smart-detector";
import { SmartAuditSlideCanvas } from "./SmartAuditSlideCanvas";

export type ViReferenceHandlingMode = "overwrite" | "duplicate" | "bilingual" | "keep";

export interface ViHandlingOptions {
  viHandlingMode?: ViReferenceHandlingMode;
  slideViHandling?: Record<number, ViReferenceHandlingMode>;
}

interface SmartAuditModalProps {
  isOpen: boolean;
  onClose: () => void;
  auditReport: SmartAuditReport | null;
  file?: File | null;
  onTranslateMissingOnly: (
    selectedUnitIds?: string[],
    customTranslations?: Record<string, string>,
    options?: ViHandlingOptions,
    customFontSizes?: Record<string, number>,
    customSourceFixes?: Record<string, string>
  ) => void;
  onTranslateAll?: () => void;
  onApplySuggestions?: (
    unitIds: string[],
    customTranslations?: Record<string, string>,
    options?: ViHandlingOptions,
    customFontSizes?: Record<string, number>,
    customSourceFixes?: Record<string, string>
  ) => Promise<void>;
  isLoading?: boolean;
  onScanComplete?: () => void;
  onSelectionChange?: (selectedIds: string[], excludedIds: string[]) => void;
}

const LABELS: Record<TextUnitStatus, string> = {
  ALREADY_TRANSLATED: "Đã dịch", NEEDS_TRANSLATION: "Cần dịch", TM_REUSE: "Có thể tái sử dụng",
  LOCKED_TERMINOLOGY: "Thuật ngữ đã duyệt", NON_TRANSLATABLE: "Mã / kỹ thuật", MIXED_LANGUAGE: "Ngôn ngữ hỗn hợp",
  POSSIBLE_TRANSLATION: "Bản dịch tương tự, cần xem lại", REVIEW_REQUIRED: "Chưa đủ bằng chứng",
  SUSPICIOUS_TRANSLATION: "Dấu / cách viết cần xem lại", TRANSLATION_CONFLICT: "Bản dịch không nhất quán",
};
const ORIGINS: Record<string, string> = { approved: "Thuật ngữ đã duyệt", correction: "Người dùng đã sửa", presentation: "PowerPoint hiện tại", history: "Tài liệu trước" };

export function SmartAuditModal({ isOpen, onClose, auditReport, file, onTranslateMissingOnly, onApplySuggestions, isLoading = false, onScanComplete, onSelectionChange }: SmartAuditModalProps) {
  const [tab, setTab] = useState<"visual" | "slides" | "summary" | "review" | "pairs">("visual");
  const [filter, setFilter] = useState("attention");
  const [slide, setSlide] = useState("all");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(new Set<string>());
  const [excluded, setExcluded] = useState(new Set<string>());
  const [ignored, setIgnored] = useState(new Set<string>());
  const [preview, setPreview] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [harvesting, setHarvesting] = useState(false);
  const [harvestMsg, setHarvestMsg] = useState("");
  const [aiAuditing, setAiAuditing] = useState(false);
  const [aiReport, setAiReport] = useState<SmartAuditReport | null>(null);
  const [aiAuditMsg, setAiAuditMsg] = useState("");
  const [isMaximized, setIsMaximized] = useState(false);
  const [customFontSizes, setCustomFontSizes] = useState<Record<string, number>>({});

  const report = aiReport || auditReport;

  // Slide selector states
  const [slideRangeInput, setSlideRangeInput] = useState("");
  const [expandedSlideIndex, setExpandedSlideIndex] = useState<number | null>(null);

  // VI Reference handling options ("duplicate" | "overwrite" | "bilingual" | "keep")
  const [viHandlingMode, setViHandlingMode] = useState<ViReferenceHandlingMode>("duplicate");
  const [slideViHandling, setSlideViHandling] = useState<Record<number, ViReferenceHandlingMode>>({});

  const slidePlanMap = useMemo(() => {
    const map = new Map<number, import("@/services/translation/smart-detector").SlidePlanEntry>();
    for (const entry of report?.slidePlan || []) {
      map.set(entry.slideIndex, entry);
    }
    return map;
  }, [report?.slidePlan]);

  const getSlideViMode = (slideNum: number): ViReferenceHandlingMode => {
    return slideViHandling[slideNum] || slidePlanMap.get(slideNum)?.recommendedMode || viHandlingMode;
  };

  const getEffectiveSlideMode = (slideNum: number): "bilingual" | "duplicate" | "keep" => {
    const override = slideViHandling[slideNum];
    if (override === "bilingual" || override === "duplicate" || override === "keep") return override;
    if (override === "overwrite") return "bilingual";
    const planned = slidePlanMap.get(slideNum)?.recommendedMode;
    if (planned) return planned;
    return "bilingual";
  };

  const handleSetSlideMode = (slideNum: number, mode: ViReferenceHandlingMode) => {
    setSlideViHandling((prev) => ({ ...prev, [slideNum]: mode }));
    const unitsInSlide = (report?.units || []).filter((u) => u.location.slideIndex === slideNum);
    if (mode === "keep") {
      setSelected((prev) => {
        const next = new Set(prev);
        for (const u of unitsInSlide) next.delete(u.id);
        return next;
      });
    } else if (mode === "duplicate" || mode === "bilingual") {
      const hasAnySelected = unitsInSlide.some((u) => selected.has(u.id));
      if (!hasAnySelected) {
        const candidates = unitsInSlide.filter(
          (u) => u.requiresTranslation || u.selectedForTranslation || /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớởỡợùúụủũưừứựửữỳýỵỷỹđĐ]/i.test(u.sourceText)
        );
        if (candidates.length > 0) {
          setExcluded((prev) => new Set([...prev].filter((id) => !candidates.some((c) => c.id === id))));
          setSelected((prev) => {
            const next = new Set(prev);
            for (const c of candidates) next.add(c.id);
            return next;
          });
        }
      }
    }
  };

  const buildEffectiveSlideViHandling = (): Record<number, ViReferenceHandlingMode> => {
    const merged: Record<number, ViReferenceHandlingMode> = {};
    for (const [sNum, entry] of slidePlanMap.entries()) {
      if (entry.recommendedMode === "duplicate" || entry.recommendedMode === "bilingual") {
        merged[sNum] = entry.recommendedMode;
      }
    }
    for (const [sKey, mode] of Object.entries(slideViHandling)) {
      merged[Number(sKey)] = mode;
    }
    return merged;
  };

  const slideProjection = useMemo(() => {
    const totalOrig = report?.totalSlides || 0;
    let bilingualCount = 0;
    let duplicateCount = 0;
    let keepCount = 0;
    for (let s = 1; s <= totalOrig; s++) {
      const m = getEffectiveSlideMode(s);
      if (m === "duplicate") duplicateCount++;
      else if (m === "bilingual") bilingualCount++;
      else keepCount++;
    }
    return {
      totalOrig,
      projectedTotal: totalOrig + duplicateCount,
      bilingualCount,
      duplicateCount,
      keepCount,
    };
  }, [report?.totalSlides, slidePlanMap, slideViHandling]);

  // Custom translation editing states
  const [customEdits, setCustomEdits] = useState<Record<string, string>>({});
  const [customSourceFixes, setCustomSourceFixes] = useState<Record<string, string>>({});
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [editingUnitId, setEditingUnitId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");

  useEffect(() => {
    setAiReport(null);
    setAiAuditMsg("");
    const initialSelected = new Set(
      (auditReport?.units || [])
        .filter((u) => u.selectedForTranslation !== undefined ? u.selectedForTranslation : Boolean(u.requiresTranslation || u.status === "NEEDS_TRANSLATION"))
        .map((u) => u.id)
    );
    setSelected(initialSelected);
    setExcluded(new Set());
    setIgnored(new Set());
    setCustomEdits({});
    setCustomSourceFixes({});
    setEditingGroupId(null);
    setEditingUnitId(null);
    setPreview(null);
    setError("");
    setHarvestMsg("");
    setHarvesting(false);
    setSlide("all");
    setFilter("attention");
    setTab("visual");
  }, [auditReport]);

  // Lock background body scroll completely while modal is open (Bug #1 Fix)
  useEffect(() => {
    if (!isOpen) return;
    const origOverflow = document.body.style.overflow;
    const origPaddingRight = document.body.style.paddingRight;
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;

    document.body.style.overflow = "hidden";
    if (scrollbarWidth > 0) {
      document.body.style.paddingRight = `${scrollbarWidth}px`;
    }

    return () => {
      document.body.style.overflow = origOverflow;
      document.body.style.paddingRight = origPaddingRight;
    };
  }, [isOpen]);

  const byId = useMemo(() => new Map(report?.units.map((u) => [u.id, u])), [report]);

  // Group all units by slide index
  const slideMap = useMemo(() => {
    if (!report) return new Map<number, ScannedTextUnit[]>();
    const map = new Map<number, ScannedTextUnit[]>();
    for (const u of report.units) {
      const s = u.location.slideIndex ?? 0;
      if (!map.has(s)) map.set(s, []);
      map.get(s)!.push(u);
    }
    return map;
  }, [report]);

  const slideList = useMemo(() => {
    if (!report) return [];
    return Array.from(slideMap.keys()).sort((a, b) => a - b);
  }, [slideMap, report]);

  // Dynamic map of slide pairs for ISQ linking
  const slidePairMap = useMemo(() => {
    const map = new Map<number, { role: "en" | "vi"; partnerSlide: number; pairIndex: number }>();
    if (!report) return map;
    if (report.slidePairs) {
      report.slidePairs.forEach((pair, idx) => {
        if (pair.enSlide && pair.viSlide) {
          map.set(pair.enSlide, { role: "en", partnerSlide: pair.viSlide, pairIndex: idx + 1 });
          map.set(pair.viSlide, { role: "vi", partnerSlide: pair.enSlide, pairIndex: idx + 1 });
        }
      });
    }
    for (const u of report.units) {
      const s = u.location.slideIndex;
      if (s && !map.has(s) && u.location.pairedSlideIndex) {
        const role = u.location.isIsqReference ? "vi" : "en";
        map.set(s, { role, partnerSlide: u.location.pairedSlideIndex, pairIndex: Math.floor(map.size / 2) + 1 });
      }
    }
    return map;
  }, [report]);

  const toggleSlide = (slideNum: number) => {
    const units = slideMap.get(slideNum) || [];
    if (!units.length) return;
    const allSelected = units.every((u) => selected.has(u.id));
    if (allSelected) { skipUnits(units.map((u) => u.id)); return; }
    setExcluded((previous) => new Set([...previous].filter((id) => !units.some((u) => u.id === id))));
    setSelected((prev) => {
      const next = new Set(prev);
      for (const u of units) {
        if (allSelected) next.delete(u.id);
        else next.add(u.id);
      }
      return next;
    });
  };

  const applySlideRange = (rangeStr: string) => {
    if (!rangeStr.trim() || !report) return;
    const indices = new Set<number>();
    const normalized = rangeStr.replace(/\s*-\s*/g, "-");
    const parts = normalized.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean);
    for (const part of parts) {
      if (part.includes("-")) {
        const [startStr, endStr] = part.split("-").map((s) => s.trim());
        const start = parseInt(startStr, 10);
        const end = parseInt(endStr, 10);
        if (!isNaN(start) && !isNaN(end)) {
          const min = Math.max(1, Math.min(start, end));
          const max = Math.min(report.totalSlides, Math.max(start, end));
          for (let i = min; i <= max; i++) indices.add(i);
        }
      } else {
        const num = parseInt(part, 10);
        if (!isNaN(num) && num >= 1 && num <= report.totalSlides) indices.add(num);
      }
    }
    if (indices.size === 0) return;
    setSelected((prev) => {
      const next = new Set(prev);
      for (const u of report.units) {
        const s = u.location.slideIndex ?? 0;
        if (indices.has(s)) next.add(u.id);
        else next.delete(u.id);
      }
      return next;
    });
  };

  const selectAllSlides = () => {
    if (!report) return;
    setExcluded(new Set());
    setSelected(new Set(report.units.map((u) => u.id)));
  };

  const deselectAllSlides = () => {
    skipUnits(report?.units.map((u) => u.id) || []);
  };

  const selectOnlyPending = () => {
    if (!report) return;
    setExcluded(new Set());
    setSelected(new Set(
      report.units
        .filter((u) => u.selectedForTranslation !== undefined ? u.selectedForTranslation : Boolean(u.requiresTranslation || u.status === "NEEDS_TRANSLATION"))
        .map((u) => u.id)
    ));
  };

  const selectHighConfidenceSafe = () => {
    if (!report) return;
    setExcluded(new Set());
    const safeUnits = report.units.filter((u) => u.safeToApply || u.status === "LOCKED_TERMINOLOGY" || u.status === "TM_REUSE");
    setSelected(new Set(safeUnits.map((u) => u.id)));
  };

  const sourceIssueUnits = useMemo(() => {
    if (!report) return [];
    return report.units.filter((u) => Boolean(u.sourceIssues?.length));
  }, [report]);

  const fixableSourceUnits = useMemo(() => {
    return sourceIssueUnits.filter((u) => Boolean(u.suggestedSourceFix));
  }, [sourceIssueUnits]);

  const activeSourceFixCount = Object.keys(customSourceFixes).length;

  const toggleSourceFix = (unit: ScannedTextUnit) => {
    if (!unit.suggestedSourceFix) return;
    setCustomSourceFixes((prev) => {
      if (prev[unit.id] !== undefined) {
        const next = { ...prev };
        delete next[unit.id];
        return next;
      }
      return { ...prev, [unit.id]: unit.suggestedSourceFix! };
    });
  };

  const toggleAllSourceTypoFixes = () => {
    if (!fixableSourceUnits.length) return;
    const allEnabled = fixableSourceUnits.every((u) => customSourceFixes[u.id] !== undefined);
    if (allEnabled) {
      setCustomSourceFixes({});
    } else {
      const next: Record<string, string> = {};
      for (const u of fixableSourceUnits) {
        if (u.suggestedSourceFix) next[u.id] = u.suggestedSourceFix;
      }
      setCustomSourceFixes(next);
    }
  };

  const renderSourceIssueCard = (u: ScannedTextUnit) => {
    if (!u.sourceIssues?.length) return null;
    const isSourceFixEnabled = customSourceFixes[u.id] !== undefined;
    return (
      <div className="mt-1.5 p-2 rounded-lg bg-amber-50/90 dark:bg-amber-950/35 border border-amber-300/90 dark:border-amber-700/70 space-y-1.5 text-[11px]">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5 flex-wrap">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
            <span className="font-semibold text-amber-900 dark:text-amber-200">
              Cảnh báo tiếng Việt nguồn ({u.sourceIssues.length})
            </span>
            {u.sourceIssues.map((iss, idx) => (
              <span
                key={idx}
                className={`px-1.5 py-0.5 rounded font-medium ${
                  iss.type === "typo"
                    ? "bg-amber-200/80 dark:bg-amber-900/70 text-amber-950 dark:text-amber-100"
                    : iss.type === "shorthand"
                    ? "bg-indigo-100 dark:bg-indigo-900/60 text-indigo-800 dark:text-indigo-200"
                    : "bg-sky-100 dark:bg-sky-900/60 text-sky-800 dark:text-sky-200"
                }`}
              >
                {iss.type === "typo" && iss.suggestedSourceFix
                  ? `Lỗi gõ: "${iss.originalFragment}" → "${iss.suggestedSourceFix}"`
                  : iss.type === "shorthand" && iss.intendedMeaningEn
                  ? `Viết tắt xưởng: "${iss.originalFragment}" → "${iss.intendedMeaningEn}"`
                  : `Ngắt vế: "${iss.originalFragment}"`}
              </span>
            ))}
          </div>
          {u.suggestedSourceFix && (
            <button
              type="button"
              onClick={() => toggleSourceFix(u)}
              className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border transition-colors cursor-pointer flex items-center gap-1 ${
                isSourceFixEnabled
                  ? "bg-emerald-600 text-white border-emerald-600 hover:bg-emerald-700"
                  : "bg-white dark:bg-slate-900 text-amber-800 dark:text-amber-200 border-amber-400 dark:border-amber-600 hover:bg-amber-100 dark:hover:bg-amber-900/50"
              }`}
              title="Bật để sửa luôn lỗi gõ trên chữ tiếng Việt gốc trong file PowerPoint xuất ra"
            >
              {isSourceFixEnabled ? <Check className="w-3 h-3" /> : <Pencil className="w-3 h-3" />}
              <span>{isSourceFixEnabled ? "Sẽ sửa chữ VI gốc" : "Sửa chữ VI gốc"}</span>
            </button>
          )}
        </div>
        <div className="space-y-0.5 text-amber-900/90 dark:text-amber-200/90">
          {u.sourceIssues.map((iss, idx) => (
            <p key={idx} className="leading-snug">• {iss.explanationVi}</p>
          ))}
        </div>
        {isSourceFixEnabled && u.suggestedSourceFix && (
          <p className="pt-1 border-t border-amber-200 dark:border-amber-800/70 text-emerald-800 dark:text-emerald-300 font-medium">
            Chữ VI sau khi sửa: {u.suggestedSourceFix}
          </p>
        )}
      </div>
    );
  };

  const groups = useMemo(() => {
    if (!report) return [];
    let base: TranslationAuditGroup[] = [];
    if (filter === "source_issues") {
      base = report.units.filter((u) => Boolean(u.sourceIssues?.length)).map((u) => ({
        id: `source_issue:${u.id}`,
        type: "language_quality" as const,
        title: u.sourceText,
        unitIds: [u.id],
        reason: u.sourceIssues!.map((iss) => iss.explanationVi).join(" "),
        confidence: 0.95,
        safeToApply: false,
        suggestedTranslation: u.suggestedTranslation,
      }));
    } else if (filter === "ALREADY_TRANSLATED" || filter === "NON_TRANSLATABLE") {
      base = report.units.filter((u) => u.status === filter).map((u) => ({
        id: u.id, type: "translation" as const, title: u.sourceText, unitIds: [u.id], reason: u.reason, confidence: u.confidence, safeToApply: false, suggestedTranslation: u.suggestedTranslation,
      }));
    } else {
      base = report.groups || report.units.filter((u) => !["ALREADY_TRANSLATED", "NON_TRANSLATABLE"].includes(u.status)).map((u) => ({
        id: u.id, type: "translation" as const, title: u.sourceText, unitIds: [u.id], reason: u.reason, confidence: u.confidence, safeToApply: false, suggestedTranslation: u.suggestedTranslation,
      }));
    }
    return base.filter((g) => !ignored.has(g.id) && (filter !== "attention" || !g.safeToApply)).map((g) => ({ ...g, unitIds: g.unitIds.filter((id) => {
      const u = byId.get(id);
      const effectiveTranslation = customEdits[id] !== undefined ? customEdits[id] : u?.suggestedTranslation;
      return u && (slide === "all" || String(u.location.slideIndex) === slide) &&
        (filter === "attention" || filter === "all" || filter === "source_issues" || (filter === "reuse" && ["TM_REUSE", "LOCKED_TERMINOLOGY", "POSSIBLE_TRANSLATION"].includes(u.status)) || u.status === filter) &&
        (!query.trim() || (u.sourceText + " " + (effectiveTranslation || "")).toLocaleLowerCase().includes(query.toLocaleLowerCase()));
    }) })).filter((g) => g.unitIds.length);
  }, [report, byId, ignored, filter, slide, query, customEdits]);

  const selectedMissing = useMemo(() => {
    if (!report) return [];
    return report.units.filter((u) => selected.has(u.id) && !excluded.has(u.id));
  }, [report, selected, excluded]);

  const selectedViRefUnits = useMemo(() => {
    return selectedMissing.filter(
      (u) => u.location.isIsqReference || slidePairMap.get(u.location.slideIndex || 0)?.role === "vi"
    );
  }, [selectedMissing, slidePairMap]);

  useEffect(() => {
    onSelectionChange?.(selectedMissing.map((unit) => unit.id), [...excluded]);
  }, [selectedMissing, excluded, onSelectionChange]);

  if (!isOpen || typeof document === "undefined") return null;

  // Simple, elegant loading UI for Smart Audit
  if (isLoading || !report) {
    return createPortal(
      <div
        id="smart-audit-loading-backdrop"
        className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs animate-in fade-in duration-200"
      >
        <div
          role="dialog"
          aria-modal="true"
          className="max-w-md w-full bg-white dark:bg-slate-900 rounded-3xl p-7 shadow-2xl border border-slate-200 dark:border-slate-800 text-center space-y-4 animate-in zoom-in-95 duration-150"
        >
          {/* Animated Glowing Icon Badge */}
          <div className="relative mx-auto w-16 h-16 flex items-center justify-center">
            <div className="absolute inset-0 rounded-2xl bg-amber-500/20 dark:bg-amber-500/30 animate-ping opacity-75" />
            <div className="relative w-14 h-14 rounded-2xl bg-amber-50 dark:bg-amber-950/50 text-amber-500 border border-amber-200 dark:border-amber-800/80 flex items-center justify-center shadow-sm">
              <Zap className="w-7 h-7 text-amber-500 animate-pulse fill-amber-500/20" />
            </div>
          </div>

          {/* Title & Target File Name */}
          <div className="space-y-1">
            <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center justify-center gap-1.5">
              <span>Đang quét Smart Audit...</span>
            </h3>
            {file && (
              <p className="text-xs text-slate-500 dark:text-slate-400 font-medium truncate max-w-xs mx-auto">
                {file.name}
              </p>
            )}
          </div>

          {/* Simple Progress Bar & Indicator */}
          <div className="space-y-2 pt-1">
            <div className="w-full bg-slate-100 dark:bg-slate-800 rounded-full h-1.5 overflow-hidden">
              <div className="bg-gradient-to-r from-amber-500 via-rose-500 to-sky-500 h-full rounded-full animate-pulse w-full" />
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              Đang phân tích cấu trúc slide, đối chiếu thuật ngữ và phát hiện các đoạn cần dịch...
            </p>
          </div>

          {/* Close button */}
          <div className="pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-1.5 rounded-full text-xs font-semibold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              Hủy / Đóng
            </button>
          </div>
        </div>
      </div>,
      document.body
    );
  }

  const loading = isLoading || busy;
  const safeIds = report.units.filter((u) => !excluded.has(u.id) && u.safeToApply && u.canApply && !(report.groups || []).some((g) => ignored.has(g.id) && g.unitIds.includes(u.id))).map((u) => u.id);
  const attention = (report.groups || []).filter((g) => !g.safeToApply && !ignored.has(g.id)).length || (report.groups ? 0 : report.needsTranslationCount);

  const toggle = (id: string) => {
    const wasSelected = selected.has(id);
    setExcluded((previous) => { const next = new Set(previous); if (wasSelected) next.add(id); else next.delete(id); return next; });
    setSelected((previous) => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
    });
  };

  const skipUnits = (unitIds: string[]) => {
    const ids = new Set(unitIds);
    setSelected((previous) => new Set([...previous].filter((id) => !ids.has(id))));
    setExcluded((previous) => new Set([...previous, ...ids]));
    setCustomEdits((previous) => Object.fromEntries(Object.entries(previous).filter(([id]) => !ids.has(id))));
    setPreview(null);
  };

  const getEffectiveTranslation = (unit: ScannedTextUnit): string | undefined => {
    if (customEdits[unit.id] !== undefined) return customEdits[unit.id];
    if (unit.suggestedTranslation && unit.suggestedTranslation.trim().toLowerCase() !== unit.sourceText.trim().toLowerCase()) {
      return unit.suggestedTranslation;
    }
    return undefined;
  };

  const getGroupEffectiveTranslation = (group: TranslationAuditGroup): string | undefined => {
    const firstUnit = byId.get(group.unitIds[0]);
    if (firstUnit && customEdits[firstUnit.id] !== undefined) return customEdits[firstUnit.id];
    if (group.suggestedTranslation && firstUnit && group.suggestedTranslation.trim().toLowerCase() !== firstUnit.sourceText.trim().toLowerCase()) {
      return group.suggestedTranslation;
    }
    return undefined;
  };

  const startEditGroup = (group: TranslationAuditGroup) => {
    setEditingGroupId(group.id);
    setEditingUnitId(null);
    setEditText(getGroupEffectiveTranslation(group) || "");
  };

  const saveGroupEdit = (group: TranslationAuditGroup) => {
    const trimmed = editText.trim();
    setCustomEdits((prev) => {
      const next = { ...prev };
      for (const id of group.unitIds) {
        if (trimmed) next[id] = trimmed;
        else delete next[id];
      }
      return next;
    });
    setEditingGroupId(null);
    setEditText("");
  };

  const resetGroupEdit = (group: TranslationAuditGroup) => {
    setCustomEdits((prev) => {
      const next = { ...prev };
      for (const id of group.unitIds) delete next[id];
      return next;
    });
  };

  const startEditUnit = (unit: ScannedTextUnit) => {
    setEditingUnitId(unit.id);
    setEditingGroupId(null);
    setEditText(getEffectiveTranslation(unit) || "");
  };

  const saveUnitEdit = (unit: ScannedTextUnit) => {
    const trimmed = editText.trim();
    setCustomEdits((prev) => {
      const next = { ...prev };
      if (trimmed) next[unit.id] = trimmed;
      else delete next[unit.id];
      return next;
    });
    setEditingUnitId(null);
    setEditText("");
  };

  const applyUnitEditDirectly = (unit: ScannedTextUnit) => {
    const trimmed = editText.trim();
    setCustomEdits((prev) => {
      const next = { ...prev };
      if (trimmed) next[unit.id] = trimmed;
      else delete next[unit.id];
      return next;
    });
    // Uncheck from AI queue so it doesn't wait for AI
    setSelected((prev) => {
      const next = new Set(prev);
      next.delete(unit.id);
      return next;
    });
    setEditingUnitId(null);
    setEditText("");
  };

  const resetUnitEdit = (unit: ScannedTextUnit) => {
    setCustomEdits((prev) => {
      const next = { ...prev };
      delete next[unit.id];
      return next;
    });
  };

  const apply = async () => {
    if (!preview || !onApplySuggestions) return;
    setBusy(true); setError("");
    try {
      await onApplySuggestions(preview, customEdits, { viHandlingMode, slideViHandling: buildEffectiveSlideViHandling() }, customFontSizes, customSourceFixes);
      setPreview(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể áp dụng gợi ý.");
    } finally {
      setBusy(false);
    }
  };

  const ignore = (group: TranslationAuditGroup) => {
    const isqPaths = new Set(group.unitIds.map(id => byId.get(id)).filter(u => u?.location.isIsq).map(u => u!.location.partPath));
    setIgnored((previous) => new Set(previous).add(group.id));
    setSelected((previous) => new Set([...previous].filter((id) => !group.unitIds.includes(id) && !isqPaths.has(byId.get(id)?.location.partPath))));
  };

  const handleAiDeepAudit = async () => {
    if (!report) return;
    setAiAuditing(true);
    setAiAuditMsg("");
    setError("");
    try {
      const formData = new FormData();
      formData.append("action", "ai_deep_audit");
      formData.append("auditReport", JSON.stringify(report));
      formData.append("sourceLanguage", "vi");
      formData.append("targetLanguage", "en");
      if (file) {
        formData.append("file", file);
      }

      const res = await fetch("/api/documents/translate-pptx", {
        method: "POST",
        body: formData,
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Không thể phân tích bằng AI Studio.");
      }
      if (data.auditReport) {
        setAiReport(data.auditReport);
        setSelected(new Set(data.auditReport.units.filter((u: any) => u.selectedForTranslation && !excluded.has(u.id)).map((u: any) => u.id)));
        setAiAuditMsg(
          `AI Studio đã phân tích xong: Tự động ghép ${data.pairedCount || 0} cặp song ngữ và bảo toàn ${data.immuneCount || 0} thuật ngữ!`
        );
        onScanComplete?.();
      }
    } catch (err: any) {
      setError(err instanceof Error ? err.message : "Lỗi khi gọi AI Studio.");
    } finally {
      setAiAuditing(false);
    }
  };

  const handleHarvestPairs = async () => {
    if (!report) return;
    setHarvesting(true);
    setHarvestMsg("");
    try {
      const res = await fetch("/api/terminology/harvest-pairs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ auditReport: report, fileName: report.fileName }),
      });
      const data = await res.json();
      if (data.success) {
        setHarvestMsg(`Đã thu hoạch thành công ${data.addedCount} cụm thuật ngữ vào từ điển (Bỏ qua ${data.skippedCount} từ đã có)!`);
      } else {
        setHarvestMsg("Lỗi: " + (data.error || "Không thể thu hoạch"));
      }
    } catch (err: any) {
      setHarvestMsg("Lỗi kết nối: " + (err.message || "Không thể thu hoạch"));
    } finally {
      setHarvesting(false);
    }
  };

  const customEditsCount = Object.keys(customEdits).length;
  const card = "rounded-2xl border border-slate-200 bg-slate-50/50 p-4 shadow-2xs";
  const button = "px-4 py-2 rounded-full border border-slate-200 text-xs font-semibold hover:bg-slate-100 text-slate-700 disabled:opacity-40 cursor-pointer transition-all";

  // Keep the overlay outside animated tool panels, which create their own stacking context.
  return createPortal(
    <div
      id="smart-audit-modal-backdrop"
      className={`fixed inset-0 z-50 flex items-center justify-center ${isMaximized ? "p-0" : "p-2 sm:p-3"} bg-black/50 backdrop-blur-xs animate-in fade-in duration-200 overscroll-contain`}
      onWheel={(e) => {
        // Prevent scroll propagation to background
        if (e.target === e.currentTarget) {
          e.preventDefault();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="smart-audit-title"
        id="smart-audit-modal-container"
        className={`w-full ${isMaximized ? "max-w-full h-screen rounded-none" : "max-w-[97vw] 2xl:max-w-[1780px] h-[95vh] rounded-3xl"} flex flex-col bg-white shadow-2xl border border-slate-200 overflow-hidden text-slate-900 transition-all duration-200 overscroll-contain relative`}
      >
        {/* Simple Action Loading Overlay */}
        {busy && (
          <div className="absolute inset-0 z-50 bg-white/85 dark:bg-slate-950/85 backdrop-blur-xs flex flex-col items-center justify-center gap-3 animate-in fade-in duration-150">
            <Loader2 className="w-8 h-8 animate-spin text-rose-600" />
            <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
              Đang áp dụng thay đổi và đóng gói PPTX...
            </p>
          </div>
        )}
        {harvesting && (
          <div className="absolute inset-0 z-50 bg-white/85 dark:bg-slate-950/85 backdrop-blur-xs flex flex-col items-center justify-center gap-3 animate-in fade-in duration-150">
            <Loader2 className="w-8 h-8 animate-spin text-amber-500" />
            <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
              Đang thu hoạch cặp thuật ngữ song ngữ...
            </p>
          </div>
        )}
        <div className="flex justify-between items-center px-6 py-3.5 border-b border-slate-100">
          <div>
            <h2 id="smart-audit-title" className="text-lg font-bold flex items-center gap-2">
              <Zap className="w-5 h-5 text-amber-500" /> Smart Audit
              {report.aiAudited && (
                <span className="inline-flex items-center gap-1 text-[11px] px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-medium">
                  <Sparkles className="w-3 h-3 text-emerald-500" />
                  Đã xác thực bởi AI Studio
                </span>
              )}
              {customEditsCount > 0 && (
                <span className="text-xs px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200 font-medium">
                  {customEditsCount} câu tùy chỉnh
                </span>
              )}
              {sourceIssueUnits.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setFilter("source_issues");
                    setTab("review");
                  }}
                  className="inline-flex items-center gap-1 text-[11px] px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-300 font-semibold hover:bg-amber-100 transition-colors cursor-pointer"
                  title="Xem các câu tiếng Việt gốc có lỗi gõ chính tả hoặc cụm viết tắt xưởng"
                >
                  <AlertTriangle className="w-3 h-3 text-amber-600" />
                  <span>{sourceIssueUnits.length} lưu ý tiếng Việt nguồn</span>
                </button>
              )}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">{report.fileName} · {report.totalSlides} slides · {report.totalUnits} đoạn văn</p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleAiDeepAudit}
              disabled={aiAuditing || loading}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold bg-slate-900 hover:bg-black text-white shadow-2xs transition-all disabled:opacity-50 cursor-pointer"
              title="Dùng Google AI Studio đọc ngữ cảnh các slide để tự động ghép cặp song ngữ và loại bỏ dịch trùng"
            >
              {aiAuditing ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  <span>AI Studio đang đọc slide...</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                  <span>AI Studio Deep Audit</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => setIsMaximized((v) => !v)}
              className="p-2 rounded-full hover:bg-slate-100 text-slate-500 hover:text-slate-800 transition-colors cursor-pointer"
              title={isMaximized ? "Thu nhỏ lại kích thước cửa sổ" : "Phóng to toàn màn hình (Full Screen)"}
            >
              {isMaximized ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
            <button aria-label="Đóng Smart Audit" onClick={onClose} disabled={loading} className="p-2 rounded-full hover:bg-slate-100 text-slate-400 hover:text-slate-700 transition-colors cursor-pointer">
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {aiAuditMsg && (
          <div className="mx-6 mt-3 p-3 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>{aiAuditMsg}</span>
            </div>
            <button onClick={() => setAiAuditMsg("")} className="text-emerald-500 hover:text-emerald-700 ml-2">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {sourceIssueUnits.length > 0 && (
          <div className="mx-6 mt-2.5 px-4 py-2.5 rounded-2xl bg-amber-50/95 border border-amber-300/90 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              <span>
                Phát hiện <strong>{sourceIssueUnits.length}</strong> câu tiếng Việt nguồn có lỗi gõ hoặc viết tắt xưởng (hệ thống tự dịch đúng ý thay vì dịch sát từng chữ).
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {fixableSourceUnits.length > 0 && (
                <button
                  type="button"
                  onClick={toggleAllSourceTypoFixes}
                  className={`px-3 py-1 rounded-full text-[11px] font-semibold border transition-all cursor-pointer flex items-center gap-1 ${
                    fixableSourceUnits.every((u) => customSourceFixes[u.id] !== undefined)
                      ? "bg-emerald-600 text-white border-emerald-600 hover:bg-emerald-700"
                      : "bg-white text-amber-900 border-amber-400 hover:bg-amber-100"
                  }`}
                >
                  {fixableSourceUnits.every((u) => customSourceFixes[u.id] !== undefined) ? (
                    <>
                      <Check className="w-3 h-3" />
                      <span>Đã bật sửa {fixableSourceUnits.length} lỗi chính tả VI gốc</span>
                    </>
                  ) : (
                    <>
                      <Pencil className="w-3 h-3" />
                      <span>Sửa luôn cả {fixableSourceUnits.length} lỗi chính tả VI gốc</span>
                    </>
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setFilter("source_issues");
                  setTab("review");
                }}
                className="px-3 py-1 rounded-full text-[11px] font-semibold bg-amber-900 text-white hover:bg-amber-800 transition-colors cursor-pointer"
              >
                Xem chi tiết ({sourceIssueUnits.length})
              </button>
            </div>
          </div>
        )}

        {slideProjection.totalOrig > 0 && (
          <div className="px-6 py-2 bg-slate-50/90 dark:bg-slate-900/70 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                Dự kiến xuất:
              </span>
              <span className="font-mono font-bold text-slate-900 dark:text-white bg-white dark:bg-slate-800 px-2 py-0.5 rounded-md border border-slate-200 dark:border-slate-700">
                {slideProjection.totalOrig} → {slideProjection.projectedTotal} slide
              </span>
              {slideProjection.duplicateCount > 0 && (
                <span className="font-semibold text-orange-800 dark:text-orange-200 bg-orange-100/90 dark:bg-orange-950/60 border border-orange-300 dark:border-orange-700 px-2 py-0.5 rounded-full">
                  +{slideProjection.duplicateCount} slide ISQ tách đôi (1 EN + 1 VI)
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => setTab("slides")}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-semibold bg-sky-100/80 dark:bg-sky-950/50 text-sky-800 dark:text-sky-200 border border-sky-300/80 dark:border-sky-800 hover:bg-sky-200/70 cursor-pointer transition-colors"
                title="Giữ 1 slide song ngữ (EN trên, bảo toàn VI gốc ở dưới)"
              >
                <span className="w-2 h-2 rounded-full bg-sky-500" />
                <span>{slideProjection.bilingualCount} IPQC Song ngữ</span>
              </button>
              <button
                type="button"
                onClick={() => setTab("slides")}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-semibold bg-orange-100/80 dark:bg-orange-950/50 text-orange-800 dark:text-orange-200 border border-orange-300/80 dark:border-orange-800 hover:bg-orange-200/70 cursor-pointer transition-colors"
                title="Nhân đôi thành 1 slide thuần EN ở trên + 1 slide VI gốc ngay dưới"
              >
                <span className="w-2 h-2 rounded-full bg-orange-500" />
                <span>{slideProjection.duplicateCount} ISQ Tách đôi</span>
              </button>
              <button
                type="button"
                onClick={() => setTab("slides")}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-semibold bg-emerald-100/80 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-200 border border-emerald-300/80 dark:border-emerald-800 hover:bg-emerald-200/70 cursor-pointer transition-colors"
                title="Đã có cặp EN-VI sẵn hoặc đã chuẩn tiếng Anh — giữ nguyên, không nhân đôi thừa"
              >
                <span className="w-2 h-2 rounded-full bg-emerald-500" />
                <span>{slideProjection.keepCount} Giữ nguyên / Đã có cặp</span>
              </button>
            </div>
          </div>
        )}

        <div className="px-6 py-2.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3 overflow-x-auto no-scrollbar">
          <div className="bg-slate-100/90 dark:bg-slate-800/90 p-1 rounded-full flex gap-1 text-xs shrink-0">
            <button
              onClick={() => setTab("visual")}
              aria-pressed={tab === "visual"}
              className={`px-4 py-1.5 rounded-full font-semibold transition-all cursor-pointer flex items-center gap-1.5 ${
                tab === "visual"
                  ? "bg-slate-900 text-white shadow-2xs"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
              }`}
            >
              <Presentation className="w-3.5 h-3.5 text-rose-500" />
              <span>Trực quan Slide PPTX</span>
              <span className="text-[10px] bg-rose-100 text-rose-700 px-1.5 py-0.2 rounded-full font-bold">
                Tránh sót
              </span>
            </button>
            <button
              onClick={() => setTab("slides")}
              aria-pressed={tab === "slides"}
              className={`px-4 py-1.5 rounded-full font-semibold transition-all cursor-pointer flex items-center gap-1.5 ${
                tab === "slides"
                  ? "bg-slate-900 text-white shadow-2xs"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Danh sách slide ({selectedMissing.length})</span>
            </button>
            <button
              onClick={() => setTab("summary")}
              aria-pressed={tab === "summary"}
              className={`px-4 py-1.5 rounded-full font-semibold transition-all cursor-pointer ${
                tab === "summary"
                  ? "bg-slate-900 text-white shadow-2xs"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
              }`}
            >
              Tổng quan
            </button>
            <button
              onClick={() => setTab("review")}
              aria-pressed={tab === "review"}
              className={`px-4 py-1.5 rounded-full font-semibold transition-all cursor-pointer ${
                tab === "review"
                  ? "bg-slate-900 text-white shadow-2xs"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
              }`}
            >
              Xem xét ({attention} nhóm)
            </button>
            <button
              onClick={() => setTab("pairs")}
              aria-pressed={tab === "pairs"}
              className={`px-4 py-1.5 rounded-full font-semibold transition-all cursor-pointer flex items-center gap-1.5 ${
                tab === "pairs"
                  ? "bg-slate-900 text-white shadow-2xs"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Cặp slide ({report.slidePairs?.length || 0})</span>
            </button>
          </div>

          {/* Vùng thanh công cụ Canvas (Image 3) nằm ngang hàng với tab Trực quan Slide PPTX */}
          {tab === "visual" && (
            <div id="canvas-top-header-slot" className="flex items-center gap-1.5 ml-auto shrink-0 animate-in fade-in duration-150" />
          )}
        </div>

        <div className={`flex-1 min-h-0 ${tab === "visual" ? "overflow-hidden p-1 sm:p-2 flex flex-col" : "overflow-y-auto p-6 space-y-4"}`}>
          {error && <p role="alert" className="text-sm text-rose-600 p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-800">{error}</p>}
          {tab === "visual" ? (
            <SmartAuditSlideCanvas
              report={report}
              selectedUnitIds={selected}
              onToggleUnit={toggle}
              onSkipUnits={skipUnits}
              onSelectAllInSlide={(slideNum) => {
                const units = slideMap.get(slideNum) || [];
                setExcluded((previous) => new Set([...previous].filter((id) => !units.some((u) => u.id === id))));
                setSelected((prev) => {
                  const next = new Set(prev);
                  for (const u of units) next.add(u.id);
                  return next;
                });
              }}
              onDeselectAllInSlide={(slideNum) => {
                const units = slideMap.get(slideNum) || [];
                skipUnits(units.map((u) => u.id));
              }}
              customEdits={customEdits}
              onSaveCustomEdit={(unitId, text) => {
                setExcluded((previous) => { const next = new Set(previous); next.delete(unitId); return next; });
                setCustomEdits((prev) => ({
                  ...prev,
                  [unitId]: text.trim(),
                }));
              }}
              onResetCustomEdit={(unitId) => {
                setCustomEdits((prev) => {
                  const next = { ...prev };
                  delete next[unitId];
                  return next;
                });
              }}
              initialSlideNum={expandedSlideIndex ?? undefined}
              slidePairMap={slidePairMap}
              slideViHandling={slideViHandling}
              onSetSlideViHandling={(sNum, mode) => {
                handleSetSlideMode(sNum, mode);
              }}
              onCustomFontSizesChange={(newSizes) => {
                setCustomFontSizes((prev) => ({ ...prev, ...newSizes }));
              }}
              initialCustomFontSizes={customFontSizes}
            />
          ) : tab === "slides" ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 bg-sky-50/60 dark:bg-sky-950/30 p-3.5 rounded-xl border border-sky-200 dark:border-sky-800/60">
                <div>
                  <h3 className="font-bold text-sm text-sky-900 dark:text-sky-200 flex items-center gap-2">
                    <SlidersHorizontal className="w-4 h-4 text-sky-600" /> Chọn slide và đoạn văn cần dịch bổ sung
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Chọn cả slide, nhập khoảng slide (vd: 1-5, 8, 12-14), hoặc mở rộng từng slide để chọn cụ thể từng chỗ/đoạn văn.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" className={button} onClick={selectAllSlides}>Chọn tất cả ({report.units.length})</button>
                  <button type="button" className={button} onClick={deselectAllSlides}>Bỏ chọn tất cả</button>
                  <button type="button" className={button + " text-sky-600 font-semibold"} onClick={selectOnlyPending}>Chỉ chọn slide thiếu ({report.translatableMissingCount ?? report.needsTranslationCount})</button>
                  <button type="button" className={button + " bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700 font-semibold"} onClick={selectHighConfidenceSafe}>
                    Chọn nhanh gợi ý tin cậy ({report.units.filter((u) => u.safeToApply || u.status === "LOCKED_TERMINOLOGY" || u.status === "TM_REUSE").length})
                  </button>
                </div>
              </div>

              {/* Range input */}
              <div className="flex items-center gap-2 text-xs">
                <input
                  type="text"
                  placeholder="Nhập khoảng slide cần dịch, vd: 1-5, 8, 12-14..."
                  value={slideRangeInput}
                  onChange={(e) => setSlideRangeInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") applySlideRange(slideRangeInput);
                  }}
                  className={button + " flex-1 bg-transparent"}
                />
                <button
                  type="button"
                  className={button + " bg-sky-600 text-white hover:bg-sky-500 shrink-0 font-semibold"}
                  onClick={() => applySlideRange(slideRangeInput)}
                  disabled={!slideRangeInput.trim()}
                >
                  Áp dụng khoảng slide
                </button>
              </div>

              {/* Thanh đổi kiểu hàng loạt cho các slide đang tích chọn */}
              {(() => {
                const selectedSlideNums = slideList.filter((sNum) =>
                  (slideMap.get(sNum) || []).some((u) => selected.has(u.id))
                );
                const applyBulkMode = (mode: ViReferenceHandlingMode) => {
                  const targets = selectedSlideNums.length > 0 ? selectedSlideNums : slideList;
                  setSlideViHandling((prev) => {
                    const next = { ...prev };
                    for (const sNum of targets) next[sNum] = mode;
                    return next;
                  });
                  if (mode === "keep") {
                    const targetSet = new Set(targets);
                    setSelected((prev) => {
                      const next = new Set(prev);
                      for (const u of report?.units || []) {
                        if (u.location.slideIndex && targetSet.has(u.location.slideIndex)) {
                          next.delete(u.id);
                        }
                      }
                      return next;
                    });
                  }
                };
                return (
                  <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 text-[11px]">
                    <span className="text-slate-600 dark:text-slate-300 font-medium">
                      Đổi kiểu nhanh cho{" "}
                      <strong className="text-slate-900 dark:text-white">
                        {selectedSlideNums.length > 0 ? `${selectedSlideNums.length} slide đang chọn` : `tất cả ${slideList.length} slide`}
                      </strong>
                      :
                    </span>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <button
                        type="button"
                        onClick={() => applyBulkMode("bilingual")}
                        className="px-2.5 py-1 rounded-full font-semibold bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-300 cursor-pointer transition-colors"
                      >
                        IPQC Song ngữ (1 trang)
                      </button>
                      <button
                        type="button"
                        onClick={() => applyBulkMode("duplicate")}
                        className="px-2.5 py-1 rounded-full font-semibold bg-orange-50 hover:bg-orange-100 text-orange-800 border border-orange-300 cursor-pointer transition-colors"
                      >
                        ISQ Tách đôi (1 EN + 1 VI)
                      </button>
                      <button
                        type="button"
                        onClick={() => applyBulkMode("keep")}
                        className="px-2.5 py-1 rounded-full font-semibold bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 cursor-pointer transition-colors"
                      >
                        Giữ nguyên
                      </button>
                    </div>
                  </div>
                );
              })()}

              {/* Slide list */}
              <div className="space-y-2.5 max-h-[55vh] overflow-y-auto pr-1">
                {slideList.map((slideNum) => {
                  const units = slideMap.get(slideNum) || [];
                  const selectedInSlide = units.filter((u) => selected.has(u.id));
                  const isAllSelected = units.length > 0 && selectedInSlide.length === units.length;
                  const isPartiallySelected = selectedInSlide.length > 0 && selectedInSlide.length < units.length;
                  const isExpanded = expandedSlideIndex === slideNum;
                  const needsTransCount = units.filter((u) => u.status === "NEEDS_TRANSLATION").length;

                  const pairInfo = slidePairMap.get(slideNum);
                  const isViReferenceSlide = pairInfo?.role === "vi" || units.some((u) => u.location.isIsqReference);
                  const isEnPairedSlide = pairInfo?.role === "en";
                  const partnerSlideNum = pairInfo?.partnerSlide || units.find((u) => u.location.pairedSlideIndex)?.location.pairedSlideIndex;

                  // Find title or first substantive snippet
                  const titleUnit = units.find((u) => u.sourceText && u.sourceText.trim().length > 3);
                  const titlePreview = titleUnit ? titleUnit.sourceText : `Slide ${slideNum}`;

                  return (
                    <div
                      key={slideNum}
                      id={`slide-card-${slideNum}`}
                      className={card + " transition-colors " + (
                        isAllSelected
                          ? "border-sky-400 dark:border-sky-700 bg-sky-50/40 dark:bg-sky-950/25"
                          : isPartiallySelected
                          ? "border-amber-400 dark:border-amber-700 bg-amber-50/20 dark:bg-amber-950/15"
                          : isViReferenceSlide
                          ? "border-amber-300 dark:border-amber-800 bg-amber-50/15 dark:bg-amber-950/10 shadow-sm"
                          : isEnPairedSlide
                          ? "border-sky-300 dark:border-sky-800 bg-sky-50/15 dark:bg-sky-950/10 shadow-sm"
                          : "border-slate-200 dark:border-slate-800"
                      )}
                    >
                      <div className="flex items-center justify-between gap-3 text-xs">
                        <div className="flex items-center gap-3 min-w-0">
                          <button
                            type="button"
                            onClick={() => toggleSlide(slideNum)}
                            disabled={units.length === 0 || loading}
                            className="text-slate-600 dark:text-slate-300 hover:text-sky-600 shrink-0 disabled:opacity-30 cursor-pointer"
                            aria-label={`Chọn toàn bộ Slide ${slideNum}`}
                          >
                            {isAllSelected ? (
                              <CheckSquare className="w-4 h-4 text-sky-600" />
                            ) : isPartiallySelected ? (
                              <div className="w-4 h-4 rounded border-2 border-amber-600 bg-amber-500/20 flex items-center justify-center font-bold text-[10px] text-amber-600 leading-none">
                                -
                              </div>
                            ) : (
                              <Square className="w-4 h-4" />
                            )}
                          </button>

                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-bold text-slate-800 dark:text-slate-100">Slide {slideNum}</span>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setExpandedSlideIndex(slideNum);
                                  setTab("visual");
                                }}
                                className="text-[10px] font-semibold text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/50 hover:bg-rose-100 dark:hover:bg-rose-900/60 border border-rose-200 dark:border-rose-800 px-2 py-0.5 rounded-full transition-colors flex items-center gap-1 cursor-pointer"
                                title="Xem bố cục trực quan PPTX của slide này (không ảnh giày)"
                              >
                                <Presentation className="w-3 h-3 text-rose-500" />
                                <span>Xem trực quan</span>
                              </button>
                              {/* Công tắc 1 chạm chọn kiểu xuất Slide (Phương án A: IPQC Song ngữ / ISQ Tách đôi / Giữ nguyên) */}
                              <div
                                className="inline-flex items-center rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5 text-[10px] shadow-2xs"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <button
                                  type="button"
                                  onClick={() => handleSetSlideMode(slideNum, "bilingual")}
                                  className={`px-2 py-0.5 rounded-full font-semibold transition-all cursor-pointer ${
                                    getEffectiveSlideMode(slideNum) === "bilingual"
                                      ? "bg-sky-600 text-white shadow-2xs"
                                      : "text-slate-500 dark:text-slate-400 hover:text-sky-700 dark:hover:text-sky-300"
                                  }`}
                                  title="IPQC Song ngữ: giữ 1 slide (EN ở trên, bảo toàn VI gốc ở dưới)"
                                >
                                  IPQC Song ngữ
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleSetSlideMode(slideNum, "duplicate")}
                                  className={`px-2 py-0.5 rounded-full font-semibold transition-all cursor-pointer ${
                                    getEffectiveSlideMode(slideNum) === "duplicate"
                                      ? "bg-orange-500 text-white shadow-2xs"
                                      : "text-slate-500 dark:text-slate-400 hover:text-orange-700 dark:hover:text-orange-300"
                                  }`}
                                  title="ISQ Tách đôi: nhân đôi thành 1 slide thuần EN trên + 1 slide VI gốc ngay dưới"
                                >
                                  ISQ Tách đôi
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleSetSlideMode(slideNum, "keep")}
                                  className={`px-2 py-0.5 rounded-full font-semibold transition-all cursor-pointer ${
                                    getEffectiveSlideMode(slideNum) === "keep"
                                      ? "bg-emerald-600 text-white shadow-2xs"
                                      : "text-slate-500 dark:text-slate-400 hover:text-emerald-700 dark:hover:text-emerald-300"
                                  }`}
                                  title="Giữ nguyên slide này (không dịch, không nhân đôi)"
                                >
                                  Giữ nguyên
                                </button>
                              </div>
                              {isViReferenceSlide ? (
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="text-[10px] px-2 py-0.5 rounded font-semibold bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-200 border border-amber-300 dark:border-amber-700 flex items-center gap-1">
                                    <ShieldCheck className="w-3 h-3 text-amber-600 dark:text-amber-400" />
                                    Slide VI gốc đối chiếu ISQ (Giữ nguyên)
                                  </span>
                                  {selectedInSlide.length > 0 && (
                                    <div className="inline-flex items-center rounded-md border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 p-0.5 text-[10px]">
                                      <span className="text-[10px] text-slate-500 dark:text-slate-400 px-1 font-medium">Khi dịch:</span>
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setSlideViHandling((prev) => ({ ...prev, [slideNum]: "duplicate" }));
                                        }}
                                        className={`px-2 py-0.5 rounded font-medium cursor-pointer transition-colors ${
                                          getSlideViMode(slideNum) === "duplicate"
                                            ? "bg-emerald-600 text-white font-bold"
                                            : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
                                        }`}
                                        title="Giữ nguyên slide VI này, tự động tạo thêm một Slide EN mới"
                                      >
                                        Tạo thêm
                                      </button>
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setSlideViHandling((prev) => ({ ...prev, [slideNum]: "overwrite" }));
                                        }}
                                        className={`px-2 py-0.5 rounded font-medium cursor-pointer transition-colors ${
                                          getSlideViMode(slideNum) === "overwrite"
                                            ? "bg-rose-600 text-white font-bold"
                                            : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
                                        }`}
                                        title="Ghi đè tiếng Anh trực tiếp lên slide này"
                                      >
                                        Đè lên
                                      </button>
                                    </div>
                                  )}
                                </div>
                              ) : isEnPairedSlide ? (
                                <span className="text-[10px] px-2 py-0.5 rounded font-semibold bg-sky-100 dark:bg-sky-950/60 text-sky-800 dark:text-sky-200 border border-sky-300 dark:border-sky-700 flex items-center gap-1">
                                  <Sparkles className="w-3 h-3 text-sky-600 dark:text-sky-400" />
                                  Slide EN bản dịch ISQ (Trên)
                                </span>
                              ) : needsTransCount > 0 ? (
                                <span className="text-[10px] px-1.5 py-0.2 rounded bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300 font-medium">
                                  {needsTransCount} câu chưa dịch
                                </span>
                              ) : units.some((u) => u.status === "ALREADY_TRANSLATED" || u.status === "TM_REUSE") ? (
                                <span className="text-[10px] px-1.5 py-0.2 rounded bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300 font-medium">
                                  Đã dịch
                                </span>
                              ) : (
                                <span className="text-[10px] px-1.5 py-0.2 rounded bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400 font-medium">
                                  Không cần dịch
                                </span>
                              )}

                              {partnerSlideNum && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setExpandedSlideIndex(partnerSlideNum);
                                    setTimeout(() => {
                                      const el = document.getElementById(`slide-card-${partnerSlideNum}`);
                                      if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
                                    }, 60);
                                  }}
                                  className="text-[10px] px-2 py-0.5 rounded font-medium bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 border border-sky-300 dark:border-sky-800 hover:bg-sky-100 dark:hover:bg-sky-900/60 transition-colors flex items-center gap-1 cursor-pointer"
                                  title={`Nhấp để chuyển nhanh tới Slide ${partnerSlideNum}`}
                                >
                                  <Link2 className="w-3 h-3 text-sky-600 dark:text-sky-400" />
                                  {isViReferenceSlide
                                    ? `Cặp ISQ: Ghép với Slide ${partnerSlideNum} (EN trên)`
                                    : `Cặp ISQ: Ghép với Slide ${partnerSlideNum} (VI dưới)`}
                                </button>
                              )}

                              <span className="text-slate-400 text-[11px]">
                                ({selectedInSlide.length}/{units.length} đoạn được chọn)
                              </span>
                            </div>
                            <p className="text-slate-500 text-[11px] truncate mt-0.5 max-w-lg">
                              {titlePreview}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => setExpandedSlideIndex(isExpanded ? null : slideNum)}
                            className="p-1 rounded text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 flex items-center gap-1 text-[11px] cursor-pointer"
                          >
                            <span>{isExpanded ? "Thu gọn" : "Chi tiết từng câu"}</span>
                            {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                          </button>
                        </div>
                      </div>

                      {/* Granular paragraph-by-paragraph toggle */}
                      {isExpanded && (
                        <div className="mt-3 pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
                          {isViReferenceSlide && (
                            <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800/80 text-xs space-y-1.5 animate-in fade-in">
                              <div className="flex items-center gap-1.5 font-bold text-amber-800 dark:text-amber-200">
                                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                                <span>Slide Tiếng Việt tham chiếu ISQ {partnerSlideNum ? `(ghép cặp với Slide ${partnerSlideNum} EN trên)` : ""}</span>
                              </div>
                              <p className="text-amber-700 dark:text-amber-300 text-[11px] leading-relaxed">
                                Theo tiêu chuẩn SOP sản xuất Ching Luh, tài liệu ISQ luôn bắt buộc có <strong>1 slide EN ở trên + 1 slide VI ở dưới</strong> để công nhân xưởng có bản tiếng Việt đối chiếu trực tiếp. Slide này được hệ thống <strong>giữ nguyên 100% tiếng Việt gốc có chủ đích</strong>. Khuyến nghị <strong>không tích chọn dịch</strong> vì sẽ làm biến slide này thành tiếng Anh và mất bản tiếng Việt đối chiếu!
                              </p>
                            </div>
                          )}

                          {isEnPairedSlide && partnerSlideNum && (
                            <div className="p-2.5 rounded-lg bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800/60 text-xs flex items-center justify-between gap-2 animate-in fade-in">
                              <div className="flex items-center gap-1.5 text-sky-800 dark:text-sky-200">
                                <Link2 className="w-4 h-4 text-sky-600 shrink-0" />
                                <span>Slide EN này đi kèm với <strong>Slide {partnerSlideNum} (Gốc tiếng Việt đối chiếu xưởng ở dưới)</strong></span>
                              </div>
                              <button
                                type="button"
                                onClick={() => {
                                  setExpandedSlideIndex(partnerSlideNum);
                                  setTimeout(() => {
                                    const el = document.getElementById(`slide-card-${partnerSlideNum}`);
                                    if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
                                  }, 60);
                                }}
                                className="text-[11px] text-sky-600 dark:text-sky-400 font-semibold hover:underline flex items-center gap-1 shrink-0 cursor-pointer"
                              >
                                <span>Xem Slide {partnerSlideNum} VI</span>
                                <ChevronRight className="w-3 h-3" />
                              </button>
                            </div>
                          )}

                          <p className="text-[11px] font-semibold text-slate-500">
                            Các vị trí văn bản trong Slide {slideNum} (tick để chọn từng chỗ/phần cần dịch):
                          </p>
                          <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
                            {units.map((u) => {
                              const isChecked = selected.has(u.id);
                              const isCustom = customEdits[u.id] !== undefined;
                              const effectiveTrans = getEffectiveTranslation(u);
                              const isEditing = editingUnitId === u.id;

                              return (
                                <div
                                  key={u.id}
                                  className={`p-2 rounded border text-xs flex flex-col gap-1.5 transition-colors ${
                                    isChecked
                                      ? "bg-white dark:bg-slate-900 border-sky-300 dark:border-sky-800"
                                      : "bg-slate-50/50 dark:bg-slate-950/40 border-slate-200 dark:border-slate-800 opacity-70"
                                  }`}
                                >
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="flex items-start gap-2 flex-1 min-w-0">
                                      <input
                                        type="checkbox"
                                        checked={isChecked}
                                        disabled={loading}
                                        onChange={() => toggle(u.id)}
                                        className="mt-0.5 rounded border-slate-300 dark:border-slate-700 text-sky-600 shrink-0 cursor-pointer"
                                      />
                                      <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-1.5 flex-wrap">
                                          <span className="font-semibold text-slate-700 dark:text-slate-300">
                                            Đoạn {(u.location.paragraphIndex ?? 0) + 1}
                                          </span>
                                          {u.location.isIsqReference ? (
                                            <span className="text-[10px] px-1.5 py-0.2 rounded bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200 font-semibold border border-amber-300 dark:border-amber-700">
                                              Gốc VI tham chiếu (Giữ nguyên)
                                            </span>
                                          ) : (
                                            <span className="text-[10px] px-1.5 py-0.2 rounded bg-slate-100 dark:bg-slate-800 text-slate-500">
                                              {LABELS[u.status]}
                                            </span>
                                          )}
                                          {isCustom && (
                                            <span className="text-[10px] px-1.5 py-0.2 rounded bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300 font-semibold">
                                              Đã sửa thủ công
                                            </span>
                                          )}
                                        </div>
                                        <p className="text-slate-800 dark:text-slate-200 mt-0.5 break-words">
                                          {u.sourceText}
                                        </p>
                                        {renderSourceIssueCard(u)}
                                        {u.location.isIsqReference && isChecked && (
                                          <div className="flex flex-wrap items-center justify-between gap-1.5 mt-1.5 px-2.5 py-1.5 rounded-md bg-amber-50/80 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700/60 text-[11px] animate-in fade-in">
                                            <div className="flex items-center gap-1.5">
                                              {getSlideViMode(u.location.slideIndex || 0) === "duplicate" ? (
                                                <>
                                                  <Sparkles className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                                                  <span className="text-emerald-900 dark:text-emerald-200 font-medium">
                                                    Slide VI đối chiếu: Đang chọn <strong>Tạo thêm</strong> (giữ nguyên slide VI, tạo thêm slide EN mới).
                                                  </span>
                                                </>
                                              ) : (
                                                <>
                                                  <AlertTriangle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0" />
                                                  <span className="text-rose-900 dark:text-rose-200 font-medium">
                                                    Slide VI đối chiếu: Đang chọn <strong>Đè lên</strong> (sẽ ghi đè thành tiếng Anh lên slide này).
                                                  </span>
                                                </>
                                              )}
                                            </div>
                                            <div className="inline-flex items-center gap-1">
                                              <span className="text-[10px] text-slate-500">Tùy chọn:</span>
                                              <button
                                                type="button"
                                                onClick={() => {
                                                  const s = u.location.slideIndex || 0;
                                                  setSlideViHandling((prev) => ({ ...prev, [s]: "duplicate" }));
                                                }}
                                                className={`px-1.5 py-0.5 rounded text-[10px] cursor-pointer transition-colors ${
                                                  getSlideViMode(u.location.slideIndex || 0) === "duplicate"
                                                    ? "bg-emerald-600 text-white font-bold"
                                                    : "bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-300"
                                                }`}
                                              >
                                                Tạo thêm
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() => {
                                                  const s = u.location.slideIndex || 0;
                                                  setSlideViHandling((prev) => ({ ...prev, [s]: "overwrite" }));
                                                }}
                                                className={`px-1.5 py-0.5 rounded text-[10px] cursor-pointer transition-colors ${
                                                  getSlideViMode(u.location.slideIndex || 0) === "overwrite"
                                                    ? "bg-rose-600 text-white font-bold"
                                                    : "bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-300"
                                                }`}
                                              >
                                                Đè lên
                                              </button>
                                            </div>
                                          </div>
                                        )}
                                        {effectiveTrans && effectiveTrans.trim().toLowerCase() !== u.sourceText.trim().toLowerCase() && !isEditing && (
                                          <p className="text-emerald-700 dark:text-emerald-400 text-[11px] mt-0.5 break-words flex items-center gap-1">
                                            <ArrowRight className="w-2.5 h-2.5 shrink-0" />
                                            {effectiveTrans}
                                          </p>
                                        )}
                                      </div>
                                    </div>

                                    <div className="flex items-center gap-1 shrink-0">
                                      {isEditing ? (
                                        <div className="flex items-center gap-1">
                                          <button
                                            type="button"
                                            className={button + " text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 p-1"}
                                            onClick={() => applyUnitEditDirectly(u)}
                                            title="Thêm vào luôn (lưu & áp dụng ngay, không chờ AI)"
                                          >
                                            <CheckCircle2 className="w-3.5 h-3.5" />
                                          </button>
                                          <button
                                            type="button"
                                            className={button + " text-sky-600 p-1"}
                                            onClick={() => saveUnitEdit(u)}
                                            title="Lưu sửa đổi"
                                          >
                                            <Check className="w-3.5 h-3.5" />
                                          </button>
                                          <button
                                            type="button"
                                            className={button + " text-slate-400 p-1"}
                                            onClick={() => setEditingUnitId(null)}
                                            title="Hủy"
                                          >
                                            <X className="w-3.5 h-3.5" />
                                          </button>
                                        </div>
                                      ) : (
                                        <div className="flex items-center gap-1">
                                          <button
                                            type="button"
                                            className={button + " text-slate-500 p-1"}
                                            onClick={() => startEditUnit(u)}
                                            title="Tự sửa bản dịch của câu này"
                                          >
                                            <Pencil className="w-3.5 h-3.5" />
                                          </button>
                                          {isCustom && (
                                            <button
                                              type="button"
                                              className={button + " text-rose-500 p-1"}
                                              onClick={() => resetUnitEdit(u)}
                                              title="Hủy sửa đổi, khôi phục gốc"
                                            >
                                              <RotateCcw className="w-3.5 h-3.5" />
                                            </button>
                                          )}
                                        </div>
                                      )}
                                    </div>
                                  </div>

                                  {isEditing && (
                                    <div className="flex items-center gap-2 mt-1">
                                      <input
                                        type="text"
                                        className={button + " flex-1 bg-white dark:bg-slate-900 text-xs"}
                                        placeholder="Nhập bản dịch tùy chỉnh..."
                                        value={editText}
                                        onChange={(e) => setEditText(e.target.value)}
                                        onKeyDown={(e) => {
                                          if (e.key === "Enter") saveUnitEdit(u);
                                        }}
                                        autoFocus
                                      />
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : tab === "pairs" ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="font-bold text-base flex items-center gap-2">
                    <Layers className="w-5 h-5 text-sky-600" /> Sơ đồ ghép cặp slide song ngữ
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Tự động nhận diện động {report.slidePairs?.length || 0} cặp slide (1 trang EN bản dịch + 1 trang VI tham chiếu).
                  </p>
                </div>
                <button
                  className={button + " bg-emerald-600 text-white hover:bg-emerald-500 flex items-center gap-1.5"}
                  onClick={handleHarvestPairs}
                  disabled={harvesting || !(report.slidePairs && report.slidePairs.length > 0)}
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  {harvesting ? "Đang thu hoạch..." : "Thu hoạch thuật ngữ vào TM & Glossary"}
                </button>
              </div>

              {harvestMsg && (
                <div className={`p-3 rounded-lg text-xs font-semibold flex items-center gap-2 ${
                  harvestMsg.startsWith("Lỗi")
                    ? "bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-300 dark:border-rose-800"
                    : "bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800"
                }`}>
                  <Check className="w-4 h-4 shrink-0" />
                  <span>{harvestMsg}</span>
                </div>
              )}

              {(!report.slidePairs || report.slidePairs.length === 0) ? (
                <div className={card + " text-center py-8 text-slate-500"}>
                  <p>Không phát hiện chuỗi slide song ngữ xen kẽ trong tệp này.</p>
                  <p className="text-xs mt-1">Tệp này có thể là tệp dạng bảng IPQC đơn slide hoặc tệp chưa được ghép đôi.</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 max-h-[60vh] overflow-y-auto pr-1">
                  {report.slidePairs.map((pair, idx) => (
                    <div key={idx} className={card + " border-slate-300 dark:border-slate-700 relative hover:border-sky-400 dark:hover:border-sky-500 transition-colors"}>
                      <div className="flex items-center justify-between text-xs font-semibold text-slate-500 mb-2 pb-1.5 border-b border-slate-200 dark:border-slate-800">
                        <span className="text-sky-600 dark:text-sky-400">Cặp slide #{idx + 1}</span>
                        <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                          {pair.itemCount || 0} đoạn văn · Tự động
                        </span>
                      </div>
                      <div className="space-y-2 text-xs">
                        <div className="p-2.5 rounded-lg bg-sky-50/80 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800/60">
                          <span className="font-bold text-sky-700 dark:text-sky-300 block mb-0.5">Slide {pair.enSlide} (Bản dịch EN)</span>
                          <p className="text-slate-700 dark:text-slate-300 line-clamp-2 italic">{pair.enTitle || "(Không có tiêu đề)"}</p>
                        </div>
                        <div className="flex justify-center text-slate-400">
                          <ArrowRight className="w-3.5 h-3.5 rotate-90" />
                        </div>
                        <div className="p-2.5 rounded-lg bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60">
                          <span className="font-bold text-amber-700 dark:text-amber-300 block mb-0.5">Slide {pair.viSlide} (Gốc VI tham chiếu xưởng)</span>
                          <p className="text-slate-700 dark:text-slate-300 line-clamp-2 italic">{pair.viTitle || "(Không có tiêu đề)"}</p>
                        </div>
                        <div className="pt-1.5 flex justify-end">
                          <button
                            type="button"
                            onClick={() => {
                              setTab("slides");
                              setExpandedSlideIndex(pair.enSlide);
                              setTimeout(() => {
                                const el = document.getElementById(`slide-card-${pair.enSlide}`);
                                if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
                              }, 60);
                            }}
                            className="text-[11px] text-sky-600 dark:text-sky-400 font-semibold hover:underline flex items-center gap-1 cursor-pointer"
                          >
                            <span>Xem chi tiết Slide {pair.enSlide} &amp; {pair.viSlide}</span>
                            <ChevronRight className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : tab === "summary" ? <>
            <p className="text-2xl font-bold">{attention} nhóm cần chú ý</p>
            <div className={card + " grid grid-cols-2 md:grid-cols-3 gap-5 text-sm"}>
              <div><strong className="text-amber-600">{report.untranslatedCount ?? report.needsTranslationCount}</strong><p>Chưa dịch trong file</p></div>
              <div><strong className="text-sky-600">{report.tmReusableCount + report.lockedTerminologyCount}</strong><p>Có bản dịch để dùng lại</p></div>
              <div><strong className="text-rose-600">{report.translationConflictCount || 0}</strong><p>Bản dịch khác nhau</p></div>
              <div><strong>{report.suspiciousTranslationCount || 0}</strong><p>Dấu / cách viết</p></div>
              <div><strong>{report.possibleTranslationCount + report.reviewRequiredCount + report.mixedLanguageCount}</strong><p>Cần kiểm tra ngữ cảnh</p></div>
              <div><strong className="text-emerald-600">{safeIds.length}</strong><p>Gợi ý có thể áp dụng an toàn</p></div>
            </div>

            {report.slidePairs && report.slidePairs.length > 0 && (
              <div className={card + " flex items-center justify-between gap-3 text-sm border-sky-300 dark:border-sky-800 bg-sky-50/50 dark:bg-sky-950/20"}>
                <div className="flex items-center gap-3">
                  <Layers className="w-5 h-5 text-sky-600 shrink-0" />
                  <div>
                    <p className="font-semibold text-sky-900 dark:text-sky-200">Đã nhận diện động {report.slidePairs.length} cặp slide song ngữ (ISQ Option 1)</p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">Các slide tiếng Việt tham chiếu đã được tự động liên kết với slide tiếng Anh tương ứng và bảo vệ không dịch lại.</p>
                  </div>
                </div>
                <button className={button + " bg-sky-600 text-white hover:bg-sky-500"} onClick={() => setTab("pairs")}>Xem sơ đồ ({report.slidePairs.length} cặp)</button>
              </div>
            )}

            <div className={card + " flex gap-3 text-sm"}><ShieldCheck className="w-5 h-5 text-emerald-500 shrink-0" /><p>{report.alreadyTranslatedCount} đoạn đã dịch và {report.nonTranslatableCount} mã/giá trị được giữ lại. Bạn có thể tùy chỉnh sửa trực tiếp câu dịch của bất kỳ nhóm hoặc slide nào trước khi dịch.</p></div>
            <p className="text-sm text-slate-500">Dịch và sửa trực tiếp phần chưa dịch, sau đó tự tải PPTX và quét lại. Các bản dịch đã tùy chỉnh thủ công sẽ được áp dụng trực tiếp mà không tốn quota AI.</p>
            <p className="text-sm text-slate-500">ISQ: chọn theo cả slide để xuất một slide EN và một slide VI liền sau. IPQC giữ bố cục song ngữ trong slide.</p>
            {(report.untranslatedCount ?? 0) > (report.translatableMissingCount ?? 0) && <p className="text-sm text-amber-600">{(report.untranslatedCount ?? 0) - (report.translatableMissingCount ?? 0)} đoạn có định dạng hoặc cấu trúc đặc biệt cần chỉnh thủ công; xem chi tiết trong các nhóm.</p>}
            <div className="flex flex-wrap gap-3">
              <button type="button" className={button + " bg-sky-600 text-white hover:bg-sky-500 flex items-center gap-1.5 font-semibold"} onClick={() => setTab("slides")}>
                <SlidersHorizontal className="w-3.5 h-3.5" /> Chọn slide &amp; chỗ cần dịch ({selectedMissing.length} đã chọn)
              </button>
              <button type="button" className={button} onClick={() => setTab("review")}>Xem &amp; Tùy chỉnh các nhóm</button>
              <button type="button" className={button} onClick={() => { setFilter("reuse"); setTab("review"); }}>Xem bản dịch có thể dùng lại</button>
              {report.slidePairs && report.slidePairs.length > 0 && (
                <button type="button" className={button + " text-sky-600 flex items-center gap-1.5"} onClick={() => setTab("pairs")}>
                  <Layers className="w-3.5 h-3.5" /> Sơ đồ cặp slide ({report.slidePairs.length})
                </button>
              )}
              {onApplySuggestions && <button type="button" className={button + " text-emerald-600"} disabled={loading || !safeIds.length} onClick={() => setPreview(safeIds)}>Xem trước {safeIds.length} sửa an toàn</button>}
            </div>
          </> : <>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Filter className="w-4 h-4 text-slate-400" />
              <select aria-label="Lọc trạng thái" className={button + " bg-transparent"} value={filter} onChange={(e) => setFilter(e.target.value)}>
                <option value="attention">Các nhóm cần chú ý</option><option value="all">Tất cả nhóm phát hiện</option>
                <option value="source_issues">Lỗi tiếng Việt nguồn / Viết tắt xưởng ({sourceIssueUnits.length})</option>
                <option value="reuse">Các bản dịch có thể dùng lại</option>
                {Object.entries(LABELS).map(([s, label]) => <option key={s} value={s}>{label}</option>)}
              </select>
              <select aria-label="Lọc slide" className={button + " bg-transparent"} value={slide} onChange={(e) => setSlide(e.target.value)}>
                <option value="all">Tất cả slide</option>
                {report.affectedSlides.map((s) => <option key={s} value={s}>Slide {s}</option>)}
              </select>
              {slide !== "all" && (
                <>
                  <button type="button" className={button + " text-sky-600 font-semibold"} onClick={() => {
                    const slideNum = parseInt(slide, 10);
                    const units = slideMap.get(slideNum) || [];
                    setSelected((prev) => {
                      const next = new Set(prev);
                      for (const u of units) next.add(u.id);
                      return next;
                    });
                  }}>Chọn cả Slide {slide}</button>
                  <button type="button" className={button + " text-slate-500"} onClick={() => {
                    const slideNum = parseInt(slide, 10);
                    const units = slideMap.get(slideNum) || [];
                    setSelected((prev) => {
                      const next = new Set(prev);
                      for (const u of units) next.delete(u.id);
                      return next;
                    });
                  }}>Bỏ chọn Slide {slide}</button>
                </>
              )}
              <input aria-label="Tìm nội dung" className={button + " flex-1 bg-transparent"} placeholder="Tìm nội dung hoặc gợi ý..." value={query} onChange={(e) => setQuery(e.target.value)} />
              <button type="button" className={button} onClick={() => setSelected(new Set())}>Bỏ chọn tất cả</button>
            </div>

            {groups.map((group) => {
              const members = group.unitIds.map((id) => byId.get(id)!);
              const isEditingThisGroup = editingGroupId === group.id;
              const groupTrans = getGroupEffectiveTranslation(group);
              const groupCustomCount = members.filter((m) => customEdits[m.id] !== undefined).length;
              const isCustomGroup = groupCustomCount > 0;
              const writable = members.filter((u) => (u.canApply || customEdits[u.id] !== undefined) && (customEdits[u.id] || u.suggestedTranslation)).map((u) => u.id);

              return (
                <div key={group.id} className={card + (isCustomGroup ? " border-purple-400/50 dark:border-purple-600/50 bg-purple-50/20 dark:bg-purple-950/20" : "")}>
                  <div className="flex justify-between items-center gap-3 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-sky-600">
                        {group.type === "consistency" ? "Nhất quán bản dịch" : group.type === "language_quality" ? "Chất lượng ngôn ngữ" : LABELS[members[0].status]} · {group.unitIds.length} vị trí
                      </span>
                      {isCustomGroup && (
                        <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300 font-semibold border border-purple-300 dark:border-purple-700">
                          <Pencil className="w-2.5 h-2.5" /> Đã tùy chỉnh ({groupCustomCount}/{members.length})
                        </span>
                      )}
                    </div>
                    <span>{Math.round(group.confidence * 100)}% khớp bằng chứng</span>
                  </div>

                  <p className="font-medium mt-2 whitespace-pre-line text-sm">{group.title}</p>

                  {/* Group-level translation editing */}
                  {isEditingThisGroup ? (
                    <div className="mt-2.5 p-3 rounded-lg bg-white dark:bg-slate-900 border border-sky-400 dark:border-sky-500 shadow-sm space-y-2">
                      <label className="text-xs font-semibold text-sky-700 dark:text-sky-300 block">
                        Chỉnh sửa câu dịch cho toàn bộ {members.length} vị trí trong nhóm:
                      </label>
                      <textarea
                        aria-label="Nhập câu dịch tùy chỉnh cho nhóm"
                        className="w-full text-sm p-2 rounded border border-slate-300 dark:border-slate-700 bg-transparent text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500 min-h-[64px]"
                        value={editText}
                        onChange={(e) => setEditText(e.target.value)}
                        placeholder="Nhập câu dịch tiếng Anh..."
                        autoFocus
                      />
                      <div className="flex items-center justify-end gap-2">
                        <button
                          className={button + " bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300"}
                          onClick={() => { setEditingGroupId(null); setEditText(""); }}
                        >
                          Hủy
                        </button>
                        <button
                          className={button + " bg-sky-600 text-white hover:bg-sky-500"}
                          onClick={() => saveGroupEdit(group)}
                        >
                          <Check className="w-3.5 h-3.5 inline mr-1" />
                          Lưu cho nhóm ({members.length} vị trí)
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="mt-2 flex items-start justify-between gap-3">
                      <div className="flex-1">
                        {groupTrans ? (
                          <p className={`text-sm flex gap-2 ${isCustomGroup ? "text-purple-700 dark:text-purple-300 font-medium" : "text-emerald-700 dark:text-emerald-400"}`}>
                            <ArrowRight className="w-4 h-4 shrink-0 mt-0.5" />
                            <span>{groupTrans}</span>
                          </p>
                        ) : (
                          <p className="text-xs text-slate-400 italic">Chưa có bản dịch gợi ý</p>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          className="px-2.5 py-1 rounded text-xs text-sky-600 hover:bg-sky-50 dark:hover:bg-sky-950/50 border border-sky-300 dark:border-sky-800 flex items-center gap-1 font-medium cursor-pointer"
                          title="Tùy chỉnh sửa câu dịch cho nhóm này"
                          onClick={() => startEditGroup(group)}
                        >
                          <Pencil className="w-3 h-3" />
                          <span>{groupTrans ? "Sửa câu dịch" : "+ Thêm bản dịch"}</span>
                        </button>
                        {isCustomGroup && (
                          <button
                            className="px-2 py-1 rounded text-xs text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            title="Khôi phục lại bản dịch đề xuất ban đầu"
                            onClick={() => resetGroupEdit(group)}
                          >
                            <RotateCcw className="w-3 h-3 inline mr-1" />
                            Khôi phục
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  <p className="text-xs text-slate-500 mt-2">{group.reason}</p>
                  {members.some((m) => m.sourceIssues?.length) && (
                    <div className="mt-2 space-y-1.5">
                      {members.filter((m) => m.sourceIssues?.length).slice(0, 3).map((m) => (
                        <div key={`top-src-${m.id}`}>{renderSourceIssueCard(m)}</div>
                      ))}
                    </div>
                  )}
                  {group.variants && (
                    <table className="text-xs mt-3 w-full text-left">
                      <thead><tr><th>Bản dịch</th><th>Lần dùng</th><th>Slide</th></tr></thead>
                      <tbody>{group.variants.map((variant) => <tr key={variant.text}><td className="py-1">{variant.text}{variant.approved ? " (đã xác nhận)" : ""}</td><td>{variant.count}</td><td>{variant.slides.join(", ")}</td></tr>)}</tbody>
                    </table>
                  )}

                  <details className="mt-3 text-xs" open={filter === "source_issues"}>
                    <summary className="cursor-pointer text-sky-600 font-medium hover:underline">
                      Xem vị trí và bằng chứng ({members.length})
                    </summary>
                    <div className="mt-2 space-y-3">
                      {members.map((u) => {
                        const isEditingThisUnit = editingUnitId === u.id;
                        const uTrans = getEffectiveTranslation(u);
                        const isCustomUnit = customEdits[u.id] !== undefined;

                        return (
                          <div key={u.id} className="border-t border-slate-200 dark:border-slate-800 pt-2.5">
                            <div className="flex gap-2 items-start">
                              <input
                                aria-label={"Chọn dịch " + u.sourceText}
                                type="checkbox"
                                checked={selected.has(u.id)}
                                disabled={loading}
                                onChange={() => toggle(u.id)}
                                className="mt-0.5 cursor-pointer"
                              />
                              <div className="flex-1">
                                <div className="flex items-center justify-between gap-2">
                                  <strong className="text-slate-700 dark:text-slate-300">
                                    Slide {u.location.slideIndex}, đoạn {(u.location.paragraphIndex ?? 0) + 1}
                                  </strong>
                                  <div className="flex items-center gap-1.5">
                                    {!isEditingThisUnit && (
                                      <button
                                        className="px-2 py-0.5 rounded text-[11px] text-sky-600 hover:bg-sky-50 dark:hover:bg-sky-950/50 border border-sky-300 dark:border-sky-800 flex items-center gap-1 cursor-pointer"
                                        onClick={() => startEditUnit(u)}
                                        title="Sửa riêng bản dịch cho vị trí này"
                                      >
                                        <Pencil className="w-2.5 h-2.5" />
                                        <span>{uTrans ? "Sửa vị trí này" : "+ Nhập bản dịch"}</span>
                                      </button>
                                    )}
                                    {isCustomUnit && !isEditingThisUnit && (
                                      <button
                                        className="px-1.5 py-0.5 rounded text-[11px] text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                                        onClick={() => resetUnitEdit(u)}
                                        title="Khôi phục lại gợi ý cho vị trí này"
                                      >
                                        <RotateCcw className="w-2.5 h-2.5" />
                                      </button>
                                    )}
                                  </div>
                                </div>

                                <p className="whitespace-pre-line mt-0.5">{u.sourceText}</p>
                                {renderSourceIssueCard(u)}

                                {/* Unit inline editor */}
                                {isEditingThisUnit ? (
                                  <div className="mt-2 p-2.5 rounded-lg bg-slate-100 dark:bg-slate-900 border border-sky-400 dark:border-sky-500 space-y-1.5">
                                    <label className="text-[11px] font-semibold text-sky-700 dark:text-sky-300 block">
                                      Bản dịch riêng cho Slide {u.location.slideIndex}:
                                    </label>
                                    <input
                                      type="text"
                                      aria-label="Bản dịch riêng cho vị trí này"
                                      className="w-full text-xs p-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-sky-500"
                                      value={editText}
                                      onChange={(e) => setEditText(e.target.value)}
                                      placeholder="Nhập câu dịch..."
                                      autoFocus
                                    />
                                    <div className="flex justify-end gap-1.5 pt-1">
                                      <button
                                        className="px-2 py-1 rounded text-[11px] border border-slate-300 dark:border-slate-700 hover:bg-slate-200 dark:hover:bg-slate-800 cursor-pointer"
                                        onClick={() => { setEditingUnitId(null); setEditText(""); }}
                                      >
                                        Hủy
                                      </button>
                                      <button
                                        className="px-2.5 py-1 rounded text-[11px] bg-sky-600 text-white font-medium hover:bg-sky-500 cursor-pointer"
                                        onClick={() => saveUnitEdit(u)}
                                      >
                                        Lưu vị trí này
                                      </button>
                                    </div>
                                  </div>
                                ) : (
                                  uTrans && (
                                    <p className={`mt-1 text-xs flex items-center gap-1.5 ${isCustomUnit ? "text-purple-600 dark:text-purple-400 font-semibold" : "text-emerald-700 dark:text-emerald-400"}`}>
                                      <ArrowRight className="w-3 h-3 shrink-0" />
                                      <span>{uTrans}</span>
                                      {isCustomUnit && (
                                        <span className="text-[10px] bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300 px-1.5 py-0.2 rounded font-normal">
                                          Tùy chỉnh riêng
                                        </span>
                                      )}
                                    </p>
                                  )
                                )}

                                {u.suspiciousSegments?.length ? <p className="mt-1 text-amber-600">Cụm cần xem lại: {u.suspiciousSegments.join("; ")}</p> : null}
                                {u.matches?.map((match, index) => <p key={index} className="mt-1 text-slate-500">{ORIGINS[match.origin]}{match.fileName ? " · " + match.fileName : ""}{match.slideIndex ? " · Slide " + match.slideIndex : ""}: {match.source || match.target} → {match.target}</p>)}
                                {uTrans && !u.canApply && !isCustomUnit && uTrans !== u.sourceText && (
                                  <p className="mt-1 text-amber-600">{u.selectedForTranslation ? "Dùng nút Dịch & sửa để dịch theo định dạng chữ chủ đạo." : "Chỉnh thủ công để giữ định dạng hoặc cấu trúc đặc biệt."}</p>
                                )}
                                {u.requiresTranslation && !u.selectedForTranslation && <p className="mt-1 text-amber-600">{u.reason}</p>}
                                {uTrans && (u.canApply || isCustomUnit) && onApplySuggestions && (
                                  <button className={button + " mt-2"} disabled={loading} onClick={() => setPreview([u.id])}>
                                    Áp dụng tại vị trí này
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </details>

                  <div className="flex flex-wrap gap-2 mt-3">
                    {onApplySuggestions && writable.length > 0 && (
                      <button className={button} disabled={loading} onClick={() => setPreview(writable)}>
                        <RefreshCw className="w-3 h-3 inline mr-1" />
                        Xem trước &amp; áp dụng {writable.length} vị trí {isCustomGroup ? "(đã tùy chỉnh)" : ""}
                      </button>
                    )}
                    <button className={button} disabled={loading} onClick={() => ignore(group)}>
                      Bỏ qua nhóm lần này
                    </button>
                  </div>
                </div>
              );
            })}
            {!groups.length && <p className="text-sm text-slate-500">Không có nhóm phù hợp.</p>}
          </>}

          {/* Preview applied regions */}
          {preview && (
            <div role="region" aria-label="Xem trước áp dụng" className="rounded-xl border border-sky-400 p-4 bg-sky-50 dark:bg-sky-950/40 space-y-3 animate-in fade-in duration-150">
              <div className="flex items-center justify-between">
                <strong>Áp dụng gợi ý tại {preview.length} vị trí</strong>
                {preview.some((id) => customEdits[id] !== undefined) && (
                  <span className="text-xs bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300 px-2 py-0.5 rounded font-medium">
                    Có {preview.filter((id) => customEdits[id] !== undefined).length} vị trí tùy chỉnh thủ công
                  </span>
                )}
              </div>
              {activeSourceFixCount > 0 && (
                <div className="p-2 rounded-lg bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-700 text-xs text-amber-900 dark:text-amber-200 flex items-center gap-2">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                  <span>Kèm sửa <strong>{activeSourceFixCount}</strong> lỗi chính tả trên chữ tiếng Việt gốc trong file xuất ra.</span>
                </div>
              )}
              <p className="text-xs text-slate-600 dark:text-slate-400">Chỉ những vị trí liệt kê dưới đây sẽ thay đổi trên tài liệu PowerPoint.</p>
              <div className="max-h-52 overflow-auto space-y-2 text-xs">
                {preview.map((id) => {
                  const u = byId.get(id)!;
                  const trans = customEdits[id] !== undefined ? customEdits[id] : u.suggestedTranslation;
                  const isCustom = customEdits[id] !== undefined;
                  return (
                    <div key={id} className="flex items-start justify-between gap-2 p-1.5 rounded bg-white/70 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800">
                      <div className="flex-1">
                        <strong>Slide {u.location.slideIndex}, đoạn {(u.location.paragraphIndex ?? 0) + 1}</strong>: {u.sourceText} → <span className={isCustom ? "font-bold text-purple-600 dark:text-purple-400" : "text-emerald-700 dark:text-emerald-400"}>{trans}</span>
                      </div>
                      {isCustom && <span className="text-[10px] text-purple-600 dark:text-purple-400 bg-purple-100 dark:bg-purple-900/40 px-1.5 py-0.5 rounded shrink-0 font-medium">Tùy chỉnh</span>}
                    </div>
                  );
                })}
              </div>
              <div className="flex gap-2 pt-1">
                <button className={button + " bg-sky-600 text-white hover:bg-sky-500"} onClick={apply} disabled={loading}>
                  Áp dụng {preview.length} vị trí
                </button>
                <button className={button} onClick={() => setPreview(null)} disabled={loading}>
                  Hủy
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Modal footer actions */}
        <div className="flex flex-col gap-3 px-6 py-4 border-t border-slate-200 dark:border-slate-800 text-xs bg-slate-50/50 dark:bg-slate-950/30">
          {selectedViRefUnits.length > 0 && (
            <div className="w-full p-3 rounded-lg bg-amber-50 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-700 text-xs text-amber-900 dark:text-amber-200 flex flex-col gap-2.5 animate-in fade-in">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>
                    <strong>Lưu ý Slide VI đối chiếu:</strong> Bạn đang chọn <strong>{selectedViRefUnits.length}</strong> đoạn trên Slide tiếng Việt tham chiếu.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSelected((prev) => {
                      const next = new Set(prev);
                      for (const u of selectedViRefUnits) next.delete(u.id);
                      return next;
                    });
                  }}
                  className="px-2.5 py-1 rounded text-[11px] bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-medium hover:bg-slate-300 dark:hover:bg-slate-700 cursor-pointer shrink-0"
                >
                  Bỏ chọn {selectedViRefUnits.length} đoạn VI này
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-amber-200 dark:border-amber-800/60">
                <span className="font-semibold text-slate-800 dark:text-slate-200 text-xs">
                  Tùy chọn xử lý:
                </span>
                <div className="inline-flex items-center gap-2 flex-wrap">
                  <label className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border cursor-pointer transition-all ${
                    viHandlingMode === "duplicate"
                      ? "bg-emerald-100 dark:bg-emerald-950/80 border-emerald-500 text-emerald-900 dark:text-emerald-100 font-semibold shadow-2xs ring-1 ring-emerald-500/30"
                      : "bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:border-slate-400"
                  }`}>
                    <input
                      type="radio"
                      name="viHandlingMode"
                      value="duplicate"
                      checked={viHandlingMode === "duplicate"}
                      onChange={() => setViHandlingMode("duplicate")}
                      className="text-emerald-600 cursor-pointer"
                    />
                    <Sparkles className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                    <span>Tạo thêm (Khuyên dùng)</span>
                    <span className="text-[10px] text-emerald-700 dark:text-emerald-300 font-normal">
                      — Giữ 100% slide VI gốc, tạo thêm slide EN mới
                    </span>
                  </label>

                  <label className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border cursor-pointer transition-all ${
                    viHandlingMode === "overwrite"
                      ? "bg-rose-100 dark:bg-rose-950/80 border-rose-500 text-rose-900 dark:text-rose-100 font-semibold shadow-2xs ring-1 ring-rose-500/30"
                      : "bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:border-slate-400"
                  }`}>
                    <input
                      type="radio"
                      name="viHandlingMode"
                      value="overwrite"
                      checked={viHandlingMode === "overwrite"}
                      onChange={() => setViHandlingMode("overwrite")}
                      className="text-rose-600 cursor-pointer"
                    />
                    <RefreshCw className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400" />
                    <span>Đè lên</span>
                    <span className="text-[10px] text-rose-700 dark:text-rose-300 font-normal">
                      — Ghi đè tiếng Anh trực tiếp lên slide này
                    </span>
                  </label>
                </div>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 flex-wrap">
              <span>Đã chọn <strong className="text-sky-600 dark:text-sky-400 font-semibold">{selectedMissing.length}</strong> đoạn cần dịch AI</span>
              {customEditsCount > 0 && (
                <span className="ml-2 px-2 py-0.5 rounded-full bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300 font-medium">
                  · {customEditsCount} đoạn đã sửa thủ công (0 token AI)
                </span>
              )}
              {activeSourceFixCount > 0 && (
                <span className="ml-2 px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200 font-medium">
                  · Sửa {activeSourceFixCount} lỗi tiếng Việt gốc
                </span>
              )}
              <span className="text-slate-400">· khoảng {Math.ceil(new Set(selectedMissing.map((u) => u.canonicalText)).size / 25)} yêu cầu AI</span>
              <button
                type="button"
                onClick={() => {
                  setExcluded(new Set());
                  setSelected(new Set(report.units.filter((u) => u.selectedForTranslation).map((u) => u.id)));
                }}
                className="ml-2 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                title="Chọn tất cả các đoạn văn bản cần dịch trong file"
              >
                Chọn tất cả ({report.units.filter((u) => u.selectedForTranslation).length})
              </button>
              {selected.size > 0 && (
                <button
                  type="button"
                  onClick={deselectAllSlides}
                  className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer"
                  title="Bỏ chọn toàn bộ"
                >
                  Bỏ chọn tất cả
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                className="px-4 py-2 rounded-full border border-slate-200 text-xs font-semibold hover:bg-slate-100 text-slate-700 transition-all cursor-pointer"
                onClick={onClose}
                disabled={loading}
              >
                Đóng
              </button>
              {(customEditsCount > 0 || activeSourceFixCount > 0) && (
                <button
                  type="button"
                  id="btn-apply-manual-edits-only"
                  className="px-4 py-2 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm transition-all cursor-pointer flex items-center gap-1.5"
                  disabled={loading}
                  onClick={() => onTranslateMissingOnly([], customEdits, { viHandlingMode, slideViHandling: buildEffectiveSlideViHandling() }, customFontSizes, customSourceFixes)}
                  title="Chỉ áp dụng các câu bạn đã sửa thủ công / sửa lỗi tiếng Việt gốc vào file PPTX (0 token AI)"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Áp dụng sửa ({new Set([...Object.keys(customEdits), ...Object.keys(customSourceFixes)]).size})</span>
                </button>
              )}
              <button
                id="btn-translate-missing-only"
                className="px-5 py-2 rounded-full bg-[#E60023] hover:bg-[#CC001F] text-white text-xs font-bold shadow-sm transition-all disabled:opacity-50 cursor-pointer"
                disabled={loading || (!selectedMissing.length && customEditsCount === 0 && activeSourceFixCount === 0)}
                onClick={() => onTranslateMissingOnly(selectedMissing.map((u) => u.id), customEdits, { viHandlingMode, slideViHandling: buildEffectiveSlideViHandling() }, customFontSizes, customSourceFixes)}
              >
                {loading ? "Đang xử lý..." : `Dịch & sửa phần chưa dịch (${new Set([...selectedMissing.map((u) => u.id), ...Object.keys(customEdits), ...Object.keys(customSourceFixes)]).size})`}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
