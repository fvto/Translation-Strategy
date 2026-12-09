import test from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import {
  inspectVietnameseSource,
  buildNeighborContextMap,
} from "../services/translation/vi-source-inspector.ts";
import { buildStructuredPrompt } from "../services/translation/context.ts";
import { polishSopText } from "../services/translation/sop-polisher.ts";
import { checkInstructionQuality } from "../services/translation/translation-quality.ts";
import { auditPptxGaps } from "../services/translation/smart-detector.ts";
import { pptxTranslatorService } from "../services/documents/pptx-translator.ts";

function makeTablePptxSlideXml() {
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const p = (t) => `<a:p><a:r><a:rPr lang="vi-VN" sz="1200"/><a:t>${esc(t)}</a:t></a:r></a:p>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="2" name="Table 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="0" y="0"/><a:ext cx="9144000" cy="4000000"/></p:xfrm>
        <a:graphic>
          <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
            <a:tbl>
              <a:tblGrid><a:gridCol w="2000000"/><a:gridCol w="5000000"/><a:gridCol w="2144000"/></a:tblGrid>
              <a:tr h="3000000">
                <a:tc>
                  <a:txBody><a:bodyPr/><a:lstStyle/>
                    ${p("Damaged material / delamination")}
                    ${p("Liệu hư/tách lớp (J-186/187-14 ) (22/8/2026)")}
                  </a:txBody>
                </a:tc>
                <a:tc>
                  <a:txBody><a:bodyPr/><a:lstStyle/>
                    ${p("1.Kiểm tra liệu 00A BLACK DARKEN SUEDE 1.4-1.6MM (MCS# LU/L 3683 ) trước khi chặt những vùng da bị tróc lớp phủ vượt tiêu chuẩn chấp nhận phản được đánh dấu không được sử dụng")}
                    ${p("2.Kiểm tra công nhân chặt không được chặt những vùng da loại bỏ")}
                    ${p("3.Kiểm tra liệu 00A BLACK DARKEN SUEDE 1.4-1.6MM (MCS# LU/L 3683 ) sau khi chặt lớp phủ trên bề mặt liệu tróc phải trong tiêu chuẩn chấp nhận cập nhật trong QA-manual.")}
                  </a:txBody>
                </a:tc>
                <a:tc>
                  <a:txBody><a:bodyPr/><a:lstStyle/>
                    ${p("2.Do công nhân chặt những vùng da loại bỏ")}
                  </a:txBody>
                </a:tc>
              </a:tr>
            </a:tbl>
          </a:graphicData>
        </a:graphic>
      </p:graphicFrame>
    </p:spTree>
  </p:cSld>
</p:sld>`;
}

async function buildTestPptxBuffer() {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>`);
  zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`);
  zip.file("ppt/presentation.xml", `<?xml version="1.0" encoding="UTF-8"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`);
  zip.file("ppt/_rels/presentation.xml.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>`);
  zip.file("ppt/slides/slide1.xml", makeTablePptxSlideXml());
  return await zip.generateAsync({ type: "nodebuffer" });
}

test("Layer 1: Detects Vietnamese typos ('phản' -> 'phải', 'chấp nhập' -> 'chấp nhận') without false positives", () => {
  const s1 = "1.Kiểm tra liệu 00A BLACK DARKEN SUEDE 1.4-1.6MM (MCS# LU/L 3683 ) trước khi chặt những vùng da bị tróc lớp phủ vượt tiêu chuẩn chấp nhận phản được đánh dấu không được sử dụng";
  const res1 = inspectVietnameseSource(s1);
  assert.equal(res1.hasFixableSourceTypo, true);
  assert.ok(res1.normalizedViText.includes("tiêu chuẩn chấp nhận phải được đánh dấu"));
  assert.ok(res1.issues.some((i) => i.type === "typo" && i.originalFragment === "phản" && i.suggestedSourceFix === "phải"));
  assert.ok(res1.issues.some((i) => i.type === "grammar_ambiguity"));
  assert.ok(res1.translationHint && res1.translationHint.includes("phải được đánh dấu"));

  const typo2 = inspectVietnameseSource("Các vùng da bị tróc vượt tiêu chuẩn chấp nhập.");
  assert.equal(typo2.hasFixableSourceTypo, true);
  assert.equal(typo2.normalizedViText, "Các vùng da bị tróc vượt tiêu chuẩn chấp nhận.");

  // Safe against legitimate words: phản hồi, phản quang, nhập kho
  const safe = inspectVietnameseSource("Kiểm tra đèn phản quang và gửi phản hồi cho kho nhập liệu.");
  assert.equal(safe.hasFixableSourceTypo, false);
  assert.equal(safe.issues.length, 0);
});

test("Layer 1: Detects factory shorthand 'vùng da loại bỏ' and 'công nhân chặt'", () => {
  const s2 = "2.Kiểm tra công nhân chặt không được chặt những vùng da loại bỏ";
  const res2 = inspectVietnameseSource(s2);
  assert.equal(res2.hasFixableSourceTypo, false);
  assert.ok(res2.issues.some((i) => i.type === "shorthand" && i.intendedMeaningEn === "rejected leather areas"));
  assert.ok(res2.issues.some((i) => i.type === "shorthand" && i.intendedMeaningEn === "cutting operator"));
  assert.ok(res2.translationHint?.includes("rejected leather areas"));
});

test("Layer 2: Builds row/cell neighbor context and injects into structured prompt", () => {
  const ctxMap = buildNeighborContextMap([
    { id: "c1", sourceText: "Liệu hư/tách lớp", slideIndex: 1, containerId: "cell_0_0", rowNumber: 0, colNumber: 0, isTable: true },
    { id: "c2_1", sourceText: "1. Kiểm tra liệu 00A trước khi chặt những vùng da bị tróc lớp phủ phải được đánh dấu", slideIndex: 1, containerId: "cell_0_1", rowNumber: 0, colNumber: 1, isTable: true },
    { id: "c2_2", sourceText: "2. Kiểm tra công nhân chặt không được chặt những vùng da loại bỏ", slideIndex: 1, containerId: "cell_0_1", rowNumber: 0, colNumber: 1, isTable: true },
    { id: "c3_1", sourceText: "2. Do công nhân chặt những vùng da loại bỏ", slideIndex: 1, containerId: "cell_0_2", rowNumber: 0, colNumber: 2, isTable: true },
  ]);

  assert.ok(ctxMap.get("c2_2")?.includes("tróc lớp phủ"));
  assert.ok(ctxMap.get("c3_1")?.includes("tróc lớp phủ"));

  const prompt = buildStructuredPrompt({
    sourceText: "2. Do công nhân chặt những vùng da loại bỏ",
    sourceLanguage: "vi",
    targetLanguage: "en",
    approvedTerminology: [],
    neighborContext: ctxMap.get("c3_1"),
  });
  assert.ok(prompt.systemPrompt.includes("Source Error Recovery & Intent-First Translation"));
  assert.ok(prompt.userPrompt.includes("RELATED ROW/CELL CONTEXT"));
  assert.ok(prompt.userPrompt.includes("rejected leather areas"));
});

test("Layer 3: Flags literal 'areas to remove' and polishes to 'rejected leather areas'", () => {
  const issues1 = checkInstructionQuality(
    "2.Kiểm tra công nhân chặt không được chặt những vùng da loại bỏ",
    "2. Check if operator does not cut from areas to remove."
  );
  assert.ok(issues1.some((i) => i.type === "literal_mistranslation"));

  const issues2 = checkInstructionQuality(
    "2.Do công nhân chặt những vùng da loại bỏ",
    "2. Caused by operator cutting on areas to remove."
  );
  assert.ok(issues2.some((i) => i.type === "literal_mistranslation"));

  const polished1 = polishSopText("2. Check if operator does not cut from areas to remove.", {
    sourceText: "2.Kiểm tra công nhân chặt không được chặt những vùng da loại bỏ",
  });
  assert.equal(polished1, "2. Check if operator does not cut rejected leather areas.");

  const polished2 = polishSopText("2. Caused by operator cutting on areas to remove.", {
    sourceText: "2.Do công nhân chặt những vùng da loại bỏ",
  });
  assert.equal(polished2, "2. Caused by operator cutting rejected leather areas.");
});

test("End-to-End Option B: Smart Audit detects sourceIssues, sends rowContext to provider, and optionally repairs VI typo in PPTX XML", async () => {
  const pptxBuffer = await buildTestPptxBuffer();
  const report = await auditPptxGaps(pptxBuffer, "cutting-suede-test.pptx", {
    sourceLang: "vi",
    targetLang: "en",
    mode: "ipqc_bilingual",
  });

  assert.ok((report.sourceIssueCount ?? 0) >= 3, `Expected >= 3 source issues, got ${report.sourceIssueCount}`);
  const item1 = report.units.find((u) => u.sourceText.includes("phản được đánh dấu"));
  const item2 = report.units.find((u) => u.sourceText.includes("2.Kiểm tra công nhân chặt"));
  const col3 = report.units.find((u) => u.sourceText.includes("2.Do công nhân chặt"));
  assert.ok(item1 && item1.suggestedSourceFix?.includes("phải được đánh dấu"));
  assert.ok(item2?.sourceIssues?.some((i) => i.type === "shorthand" && i.intendedMeaningEn === "rejected leather areas"));
  assert.ok(col3?.sourceIssues?.some((i) => i.type === "shorthand" && i.intendedMeaningEn === "rejected leather areas"));

  const capturedBatchItems = [];
  const mockProvider = {
    name: "mock-intent-provider",
    async translate(req) {
      return { translatedText: req.sourceText, provider: "mock", durationMs: 1 };
    },
    async translateBatch(req) {
      const results = new Map();
      for (const it of req.items) {
        capturedBatchItems.push(it);
        if (it.sourceText.includes("phản được đánh dấu")) {
          results.set(it.id, "1. Check if leather areas of 00A BLACK DARKEN SUEDE 1.4-1.6MM (MCS# LU/L 3683) with coating peel exceeding acceptable standard are marked and not used before cutting.");
        } else if (it.sourceText.includes("2.Kiểm tra công nhân chặt")) {
          // Simulate a literal model slipping "areas to remove" to verify Layer 3 polish catches it too!
          results.set(it.id, "2. Check if cutting operator does not cut from areas to remove.");
        } else if (it.sourceText.includes("2.Do công nhân chặt")) {
          results.set(it.id, "2. Caused by operator cutting on areas to remove.");
        } else {
          results.set(it.id, "3. Check if surface coating peel after cutting is within acceptable standard per updated QA-manual.");
        }
      }
      return { results, provider: "mock", durationMs: 1 };
    },
  };

  // Run WITH customSourceFixes enabled (Option B user clicked "Sửa chữ VI gốc")
  const resWithFix = await pptxTranslatorService.translate(pptxBuffer, {
    sourceLanguage: "vi",
    targetLanguage: "en",
    provider: mockProvider,
    mode: "ipqc_bilingual",
    fileName: "cutting-suede-test.pptx",
    translateMissingOnly: true,
    selectedUnitIds: [item1.id, item2.id, col3.id],
    customSourceFixes: {
      [item1.id]: item1.suggestedSourceFix,
    },
  });

  // Verify provider received neighborContext + sourceHint for item2 and col3
  const sentItem2 = capturedBatchItems.find((x) => x.id === item2.id);
  const sentCol3 = capturedBatchItems.find((x) => x.id === col3.id);
  assert.ok(sentItem2?.neighborContext?.includes("tróc lớp phủ"), "Expected item2 to receive sibling step 1 context");
  assert.ok(sentItem2?.sourceHint?.includes("rejected leather areas"), "Expected item2 to receive factory shorthand hint");
  assert.ok(sentCol3?.neighborContext?.includes("tróc lớp phủ"), "Expected col3 to receive same-row step 1 context");

  const outZip = await JSZip.loadAsync(resWithFix.translatedBuffer);
  const outXml = await outZip.file("ppt/slides/slide1.xml").async("string");
  assert.ok(outXml.includes("tiêu chuẩn chấp nhận phải được đánh dấu"), "VI source typo should be repaired in output XML");
  assert.ok(!outXml.includes("phản được đánh dấu"), "Old typo 'phản được' should no longer appear");
  const outParagraphTexts = resWithFix.slides[0].paragraphs.map((p) => p.translatedText);
  assert.ok(
    outXml.includes("rejected leather areas"),
    `Literal 'areas to remove' should be polished to 'rejected leather areas'. Actual translatedText: ${JSON.stringify(outParagraphTexts)}`
  );
  assert.ok(!outXml.includes("areas to remove"), "Output XML must not contain literal 'areas to remove'");

  // Run WITHOUT customSourceFixes -> original VI typo stays untouched
  const resNoSourceFix = await pptxTranslatorService.translate(pptxBuffer, {
    sourceLanguage: "vi",
    targetLanguage: "en",
    provider: mockProvider,
    mode: "ipqc_bilingual",
    fileName: "cutting-suede-test.pptx",
    translateMissingOnly: true,
    selectedUnitIds: [item1.id],
  });
  const outZipUntouched = await JSZip.loadAsync(resNoSourceFix.translatedBuffer);
  const outXmlUntouched = await outZipUntouched.file("ppt/slides/slide1.xml").async("string");
  assert.ok(outXmlUntouched.includes("phản được đánh dấu"), "Without customSourceFixes, original VI text stays untouched");
});

test("Hardening Bug 1 & 2: Source-fix-only run repairs VI typo with ZERO AI calls and ZERO duplicate English", async () => {
  const pptxBuffer = await buildTestPptxBuffer();
  const report = await auditPptxGaps(pptxBuffer, "source-fix-only.pptx", {
    sourceLang: "vi",
    targetLang: "en",
    mode: "ipqc_bilingual",
  });
  const item1 = report.units.find((u) => u.sourceText.includes("phản được đánh dấu"));
  assert.ok(item1?.suggestedSourceFix);

  let aiCallCount = 0;
  const zeroCallProvider = {
    name: "must-not-be-called",
    async translate() {
      aiCallCount++;
      throw new Error("AI translate() must NOT be called for source-fix-only runs!");
    },
    async translateBatch() {
      aiCallCount++;
      throw new Error("AI translateBatch() must NOT be called for source-fix-only runs!");
    },
  };

  const res = await pptxTranslatorService.translate(pptxBuffer, {
    sourceLanguage: "vi",
    targetLanguage: "en",
    provider: zeroCallProvider,
    mode: "ipqc_bilingual",
    fileName: "source-fix-only.pptx",
    translateMissingOnly: true,
    selectedUnitIds: [],
    customSourceFixes: {
      [item1.id]: item1.suggestedSourceFix,
    },
  });

  assert.equal(aiCallCount, 0, "Expected 0 AI calls when applying only VI source typo fixes");
  const outZip = await JSZip.loadAsync(res.translatedBuffer);
  const outXml = await outZip.file("ppt/slides/slide1.xml").async("string");
  assert.ok(outXml.includes("tiêu chuẩn chấp nhận phải được đánh dấu"), "Expected typo to be repaired");
  assert.ok(!outXml.includes("phản được đánh dấu"), "Expected old typo to be removed");
  assert.ok(!outXml.includes("Check if"), "Expected no English translation injected during source-fix-only run");
});

test("Hardening Bug 3, 4 & 7: Table isolation, NFD Unicode safety, deduplicated warnings & 'areas to be removed'", () => {
  // Bug 3: Two separate tables on Slide 1 both at rowNumber 0 must NOT cross-contaminate context
  const ctxMap = buildNeighborContextMap([
    { id: "t1_r0_c0", sourceText: "1. Kiểm tra liệu da tróc lớp phủ", slideIndex: 1, tableId: "tbl_0", containerId: "c1", rowNumber: 0, colNumber: 0, isTable: true },
    { id: "t2_r0_c0", sourceText: "1. Kiểm tra keo đế ngoài không hở", slideIndex: 1, tableId: "tbl_1", containerId: "c2", rowNumber: 0, colNumber: 0, isTable: true },
  ]);
  assert.equal(ctxMap.get("t1_r0_c0"), undefined, "Table 0 row 0 must not pull context from Table 1 row 0");
  assert.equal(ctxMap.get("t2_r0_c0"), undefined, "Table 1 row 0 must not pull context from Table 0 row 0");

  // Bug 4: macOS / IME decomposed NFD Unicode input
  const nfdTypo = "Tiêu chuẩn chấp nhận phản được đánh dấu không chặt vùng da loại bỏ".normalize("NFD");
  const nfdRes = inspectVietnameseSource(nfdTypo);
  assert.equal(nfdRes.hasFixableSourceTypo, true);
  assert.ok(nfdRes.normalizedViText.includes("phải được đánh dấu"));
  assert.ok(nfdRes.issues.some((i) => i.type === "shorthand" && i.intendedMeaningEn === "rejected leather areas"));

  // Bug 7: Deduplicated literal_mistranslation (must emit exactly 1 warning, not 2) + passive "areas to be removed"
  const dupCheck = checkInstructionQuality(
    "2.Kiểm tra công nhân chặt không được chặt những vùng da loại bỏ".normalize("NFD"),
    "2. Check if operator does not cut from areas to be removed."
  );
  const literalIssues = dupCheck.filter((i) => i.type === "literal_mistranslation");
  assert.equal(literalIssues.length, 1, "Must not emit duplicate literal_mistranslation warnings for the same sentence");

  const polishedPassive = polishSopText("2. Caused by operator cutting on areas to be removed.", {
    sourceText: "2.Do công nhân chặt những vùng da loại bỏ".normalize("NFD"),
  });
  assert.equal(polishedPassive, "2. Caused by operator cutting rejected leather areas.");
});
