import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {pptxTranslatorService} from '../services/documents/pptx-translator.ts';
import {auditPptxGaps,hasViDiacritics} from '../services/translation/smart-detector.ts';
import {paragraphText,replaceParagraphTranslation,canTranslateParagraphText} from '../services/documents/pptx-text.ts';
import {orderedSlidePaths,readIsqSlidePairs} from '../services/documents/pptx-slide-order.ts';
import {translationCache} from '../services/translation/cache.ts';
import {applyPptxAuditSuggestions} from '../services/translation/pptx-smart-audit.ts';
const ctq1='CTQ 1-Lập thể mặt trước ép phải nổi';
const ctq5='CTQ 5-Màu chỉ may đế trung đúng màu đường may suôn đều,đúng vị trí';
const p=t=>`<a:p><a:r><a:rPr sz="1200"/><a:t>${t}</a:t></a:r></a:p>`;
const box=(...paras)=>`<p:sp><p:spPr><a:xfrm><a:off x="100" y="200"/><a:ext cx="300" cy="400"/></a:xfrm></p:spPr><p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>${paras.join('')}</p:txBody></p:sp>`;
const mixed1='<a:p><a:pPr algn="l"/><a:r><a:rPr lang="en-US" sz="1200"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill><a:latin typeface="Arial"/></a:rPr><a:t>CTQ 1-</a:t></a:r><a:r><a:rPr lang="vi-VN" sz="1200"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill><a:sym typeface="Arial"/></a:rPr><a:t>Lập thể mặt trước ép phải nổi</a:t></a:r></a:p>';
const mixed5=`<a:p><a:r><a:rPr sz="1200"><a:latin typeface="Arial"/></a:rPr><a:t>CTQ 5-</a:t></a:r><a:r><a:rPr sz="1200"><a:ea typeface="SimSun"/><a:latin typeface="Arial"/></a:rPr><a:t>${ctq5.slice(6)}</a:t></a:r></a:p>`;
async function deck(content){
  const zip=new JSZip();
  zip.file('ppt/slides/slide1.xml',`<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>${box(p('Safety Instructions'))}</p:spTree></p:cSld></p:sld>`);
  zip.file('ppt/slides/slide2.xml',`<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>${box(p('ISQ STRATEGY-CTQ-CTP'))}${content}</p:spTree></p:cSld></p:sld>`);
  zip.file('ppt/presentation.xml','<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>');
  zip.file('ppt/_rels/presentation.xml.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>');
  zip.file('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/><Override PartName="/ppt/slides/slide2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>');
  zip.file('ppt/slides/_rels/slide2.xml.rels','<Relationships><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.test" TargetMode="External"/></Relationships>');
  return zip.generateAsync({type:'nodebuffer'});
}
const targets=new Map([[ctq1,'CTQ 1-Press vamp embossing to obtain clear relief'],[ctq5,'CTQ 5-Strobel stitching thread color correct; stitch smoothly and evenly at the correct position']]);
const opts={sourceLang:'vi',targetLang:'en',mode:'ipqc_bilingual',approvedGlossary:[],historyPairs:[]};
const mock={name:'mock',translateBatch:async({items})=>({results:new Map(items.map(i=>[i.id,targets.get(i.sourceText.trim())||'Verify the inspection requirement'])),provider:'mock',durationMs:0})};

test('ISQ audit includes CTQ 1 and CTQ 5 despite mixed fonts',async()=>{
  const audit=await auditPptxGaps(await deck(box(mixed1)+box(mixed5)),'ISQ-manual.pptx',opts);
  assert.equal(audit.untranslatedCount,2);
  assert.equal(audit.translatableMissingCount,2);
  for(const source of [ctq1,ctq5])assert.equal(audit.units.find(u=>u.sourceText===source).selectedForTranslation,true);
  assert.ok(audit.units.filter(u=>u.requiresTranslation).every(u=>!u.canApply),'ISQ source edits must use slide pairing rather than direct text replacement');
});

for(const mode of ['ipqc_bilingual','isq_duplicate'])test(`Incremental ${mode}: EN then original VI; CTQ 1/5 translated; repeated audit stays stable`,async()=>{
  translationCache.clear();
  const original=await deck(box(mixed1)+box(mixed5));
  const audit=await auditPptxGaps(original,'ISQ-manual.pptx',opts);
  const result=await pptxTranslatorService.translate(original,{sourceLanguage:'vi',targetLanguage:'en',mode,fileName:'ISQ-manual.pptx',provider:mock,translateMissingOnly:true,selectedUnitIds:audit.units.filter(u=>u.selectedForTranslation).map(u=>u.id)});
  const before=await JSZip.loadAsync(original),after=await JSZip.loadAsync(result.translatedBuffer);
  const order=await orderedSlidePaths(after),pairs=await readIsqSlidePairs(after);
  assert.equal(order.length,3);assert.equal(pairs.length,1);
  assert.deepEqual(order,['ppt/slides/slide1.xml',pairs[0].en,pairs[0].vi]);
  const en=await after.file(pairs[0].en).async('string');
  assert.equal(hasViDiacritics(paragraphText(en)),false);
  assert.match(paragraphText(en),/CTQ 1-/);assert.match(paragraphText(en),/CTQ 5-/);
  assert.match(en,/val="FF0000"/);assert.match(en,/sz="1200"/);assert.match(en,/cx="300" cy="400"/);
  assert.equal(await after.file(pairs[0].vi).async('string'),await before.file('ppt/slides/slide2.xml').async('string'));
  assert.equal(await after.file('ppt/slides/slide1.xml').async('string'),await before.file('ppt/slides/slide1.xml').async('string'));
  assert.equal(await after.file(pairs[0].vi.replace('slides/','slides/_rels/')+'.rels').async('string'),await before.file('ppt/slides/_rels/slide2.xml.rels').async('string'));
  const again=await auditPptxGaps(result.translatedBuffer,'ISQ-manual.pptx',opts);
  assert.equal(again.untranslatedCount,0);
  assert.ok(again.units.filter(u=>u.location.partPath===pairs[0].vi).every(u=>!u.selectedForTranslation));
  const crawl=await pptxTranslatorService.crawl(result.translatedBuffer,{includeMarkitdown:false});
  assert.deepEqual(crawl.slides.map(s=>s.slideFileName),order);
  assert.deepEqual(crawl.slides.flatMap(s=>s.paragraphs.map(p=>p.id)),again.units.map(u=>u.id));
  const rerun=await pptxTranslatorService.translate(result.translatedBuffer,{sourceLanguage:'vi',targetLanguage:'en',mode,fileName:'ISQ-manual.pptx',provider:mock,translateMissingOnly:true,selectedUnitIds:[]});
  assert.deepEqual(await orderedSlidePaths(await JSZip.loadAsync(rerun.translatedBuffer)),order);
});

test('Explicit English-only mode never creates a VI copy',async()=>{
  translationCache.clear();
  const original=await deck(box(mixed1)+box(mixed5));
  const result=await pptxTranslatorService.translate(original,{sourceLanguage:'vi',targetLanguage:'en',mode:'replace_en',fileName:'ISQ-manual.pptx',provider:mock,translateMissingOnly:true});
  const zip=await JSZip.loadAsync(result.translatedBuffer);
  assert.equal((await orderedSlidePaths(zip)).length,2);
  assert.equal(hasViDiacritics(paragraphText(await zip.file('ppt/slides/slide2.xml').async('string'))),false);
});

test('Mixed emphasis keeps dominant font, size and color without making the whole translation bold',()=>{
  const xml='<a:p><a:pPr algn="r"/><a:r><a:rPr b="1" sz="2000"><a:solidFill><a:srgbClr val="000000"/></a:solidFill><a:latin typeface="Arial"/></a:rPr><a:t>Short </a:t></a:r><a:r><a:rPr b="0" sz="2000"><a:solidFill><a:srgbClr val="0000FF"/></a:solidFill><a:latin typeface="Arial"/></a:rPr><a:t>longer substantive source instruction</a:t></a:r></a:p>';
  const edited=replaceParagraphTranslation(xml,'Check the equipment before operation');
  assert.equal(paragraphText(edited),'Check the equipment before operation');
  assert.match(edited,/<a:pPr algn="r"\/>/);
  const populated=Array.from(edited.matchAll(/<a:r>.*?<\/a:r>/g)).find(m=>paragraphText(m[0]));
  assert.match(populated[0],/b="0"/);assert.match(populated[0],/val="0000FF"/);assert.match(populated[0],/sz="2000"/);assert.match(populated[0],/typeface="Arial"/);
  assert.equal(canTranslateParagraphText('<a:p><a:fld id="x"><a:t>Kiểm tra</a:t></a:fld></a:p>'),false);
});

test('ISQ partial slide selection respects explicitly skipped cells',async()=>{
  let calls=0;const provider={...mock,translateBatch:async req=>{calls++;return mock.translateBatch(req);}};
  const result=await pptxTranslatorService.translate(await deck(box(mixed1)+box(mixed5)),{sourceLanguage:'vi',targetLanguage:'en',mode:'ipqc_bilingual',fileName:'ISQ-manual.pptx',provider,translateMissingOnly:true,selectedUnitIds:['s2_p1']});
  const zip=await JSZip.loadAsync(result.translatedBuffer);
  const xml=await zip.file('ppt/slides/slide2.xml').async('string');
  assert.ok(xml.includes(mixed5), 'The skipped cell must retain its exact original XML');
  assert.ok(!paragraphText(xml).includes(ctq1));
});

test('An existing in-place EN/VI box becomes separate EN and VI slides without translating its approved counterpart again',async()=>{
  translationCache.clear();
  const en='CTQ 4-Toe, heel and heel strap alignment',vi='CTQ 4-Mũi, gót-dây đai gót thẳng';
  const original=await deck(box(p(en),p(vi)));
  const audit=await auditPptxGaps(original,'ISQ-manual.pptx',opts);
  const source=audit.units.find(u=>u.sourceText===vi);
  assert.equal(source.selectedForTranslation,true);
  let sent=0;const provider={...mock,translateBatch:async req=>{sent+=req.items.length;return mock.translateBatch(req);}};
  const result=await pptxTranslatorService.translate(original,{sourceLanguage:'vi',targetLanguage:'en',mode:'ipqc_bilingual',fileName:'ISQ-manual.pptx',provider,translateMissingOnly:true,selectedUnitIds:[source.id]});
  const zip=await JSZip.loadAsync(result.translatedBuffer),[pair]=await readIsqSlidePairs(zip);
  const english=paragraphText(await zip.file(pair.en).async('string')),vietnamese=paragraphText(await zip.file(pair.vi).async('string'));
  assert.equal((english.match(/CTQ 4-Toe/g)||[]).length,1);assert.ok(!english.includes(vi));
  assert.ok(vietnamese.includes(vi));assert.ok(!vietnamese.includes(en));
  assert.equal(sent,0);
});

test('Multiline translation preserves line breaks while using the dominant source formatting',()=>{
  const xml='<a:p><a:r><a:rPr sz="1200"/><a:t>1.Kiểm tra</a:t></a:r><a:br/><a:r><a:rPr sz="1200"/><a:t>2.Vận hành</a:t></a:r></a:p>';
  const edited=replaceParagraphTranslation(xml,'1.Check\n2.Operate');
  assert.equal(paragraphText(edited),'1.Check\n2.Operate');
  assert.equal((edited.match(/<a:br\/>/g)||[]).length,1);
  assert.ok(!hasViDiacritics(paragraphText(edited)));
});

test('Smart Audit detects paired ISQ slides and marks VI reference with isIsqReference and pairedSlideIndex', async () => {
  translationCache.clear();
  const original = await deck(box(mixed1) + box(mixed5));
  const result = await pptxTranslatorService.translate(original, {
    sourceLanguage: 'vi',
    targetLanguage: 'en',
    mode: 'ipqc_bilingual',
    fileName: 'ISQ-manual.pptx',
    provider: mock,
    translateMissingOnly: true,
    selectedUnitIds: ['s2_p1', 's2_p2']
  });

  const audit = await auditPptxGaps(result.translatedBuffer, 'ISQ-manual.pptx', opts);
  assert.ok(audit.slidePairs && audit.slidePairs.length >= 1, 'Audit reports at least 1 slide pair');
  const pair = audit.slidePairs[0];
  assert.equal(pair.enSlide, 2, 'EN slide is slide 2');
  assert.equal(pair.viSlide, 3, 'VI slide is slide 3');

  const viUnits = audit.units.filter(u => u.location.slideIndex === 3);
  assert.ok(viUnits.length > 0, 'VI slide has scanned units');
  for (const u of viUnits) {
    assert.equal(u.location.isIsqReference, true, 'VI reference slide unit must have isIsqReference = true');
    assert.equal(u.location.pairedSlideIndex, 2, 'VI reference slide unit must point to pairedSlideIndex = 2');
    assert.equal(u.status, 'ALREADY_TRANSLATED', 'VI reference slide must not be marked NEEDS_TRANSLATION');
    assert.equal(u.selectedForTranslation, false, 'VI reference slide must not be selected for translation');
    assert.match(u.reason, /Slide tiếng Việt tham chiếu của cặp ISQ/);
  }
});

test('VI reference slide handling: "duplicate" preserves original VI reference slide and creates new EN slide', async () => {
  translationCache.clear();
  const original = await deck(box(mixed1) + box(mixed5));
  const paired = await pptxTranslatorService.translate(original, {
    sourceLanguage: 'vi',
    targetLanguage: 'en',
    mode: 'ipqc_bilingual',
    fileName: 'ISQ-manual.pptx',
    provider: mock,
    translateMissingOnly: true,
    selectedUnitIds: ['s2_p1', 's2_p2']
  });

  const audit = await auditPptxGaps(paired.translatedBuffer, 'ISQ-manual.pptx', opts);
  const viUnits = audit.units.filter(u => u.location.slideIndex === 3);
  assert.ok(viUnits.length > 0);
  const targetUnit = viUnits[0];
  assert.equal(targetUnit.location.isIsqReference, true);

  const customTranslations = { [targetUnit.id]: 'Custom Translated EN' };
  const applyResult = await applyPptxAuditSuggestions(
    paired.translatedBuffer,
    'ISQ-manual.pptx',
    [targetUnit.id],
    {
      sourceLang: 'vi',
      targetLang: 'en',
      mode: 'ipqc_bilingual',
      customTranslations,
      viRefAction: 'duplicate'
    }
  );

  const afterZip = await JSZip.loadAsync(applyResult.buffer);
  const order = await orderedSlidePaths(afterZip);
  assert.equal(order.length, 4, 'Should have duplicated to 4 slides');

  // The original VI slide content must remain 100% unchanged!
  const beforeZip = await JSZip.loadAsync(paired.translatedBuffer);
  const viPartPath = targetUnit.location.partPath;
  const viBefore = await beforeZip.file(viPartPath).async('string');
  const viAfter = await afterZip.file(viPartPath).async('string');
  assert.equal(viAfter, viBefore, 'Original VI reference slide XML must be 100% identical and untouched');
});

test('VI reference slide handling: "overwrite" replaces text directly on VI slide without increasing slide count', async () => {
  translationCache.clear();
  const original = await deck(box(mixed1) + box(mixed5));
  const paired = await pptxTranslatorService.translate(original, {
    sourceLanguage: 'vi',
    targetLanguage: 'en',
    mode: 'ipqc_bilingual',
    fileName: 'ISQ-manual.pptx',
    provider: mock,
    translateMissingOnly: true,
    selectedUnitIds: ['s2_p1', 's2_p2']
  });

  const audit = await auditPptxGaps(paired.translatedBuffer, 'ISQ-manual.pptx', opts);
  const viUnits = audit.units.filter(u => u.location.slideIndex === 3);
  const targetUnit = viUnits[0];

  const customTranslations = { [targetUnit.id]: 'Overwritten English Text' };
  const applyResult = await applyPptxAuditSuggestions(
    paired.translatedBuffer,
    'ISQ-manual.pptx',
    [targetUnit.id],
    {
      sourceLang: 'vi',
      targetLang: 'en',
      mode: 'ipqc_bilingual',
      customTranslations,
      viRefAction: 'overwrite'
    }
  );

  const afterZip = await JSZip.loadAsync(applyResult.buffer);
  const order = await orderedSlidePaths(afterZip);
  assert.equal(order.length, 3, 'Slide count must remain 3 with overwrite');

  const viPartPath = targetUnit.location.partPath;
  const viAfter = await afterZip.file(viPartPath).async('string');
  assert.ok(viAfter.includes('Overwritten English Text'), 'VI reference slide must have been overwritten directly');
});

test('Mixed partially-paired ISQ deck duplicates ONLY unpaired VI ISQ slides into 1 EN + 1 VI without double-duplicating existing pairs', async () => {
  translationCache.clear();
  const z = new JSZip();
  const makeSlideXml = (lines) =>
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree>${box(...lines.map(p))}</p:spTree></p:cSld></p:sld>`;

  // Pair 1 (already paired EN + VI)
  const s1En = ['ISQ STRATEGY_CTQ-CTP', '1. Check if heel stitching margin is 1.5mm', '2. Check if stitch density is SPI 9-10 stitches/inch'];
  const s2Vi = ['ISQ STRATEGY_CTQ-CTP', '1. Kiểm tra đường may gót cách biên 1.5mm', '2. Kiểm tra mật độ mũi kim 9-10 mũi/inch'];
  // Pair 2 (already paired EN + VI) -> triggers zonePlan.hasInterleavedPairs = true!
  const s3En = ['ISQ STRATEGY_CTQ-CTP', '1. Check if toe cap alignment matches jig', '2. Check if upper surface has no wrinkles'];
  const s4Vi = ['ISQ STRATEGY_CTQ-CTP', '1. Kiểm tra căn chỉnh mũi giày khớp rập', '2. Kiểm tra bề mặt mặt giày không bị nhăn'];
  // Unpaired new Vietnamese ISQ slide (MUST be duplicated into 1 EN top + 1 VI bottom!)
  const s5UnpairedVi = ['ISQ STRATEGY_CTQ-CTP', '1. Kiểm tra đặt SUPPORT WINGS khớp rập may', '2. Kiểm tra sau khi may không lỏng chỉ'];

  const allSlides = [s1En, s2Vi, s3En, s4Vi, s5UnpairedVi];
  const sldIds = allSlides.map((_, idx) => `<p:sldId id="${256 + idx}" r:id="rId${idx + 1}"/>`).join('');
  const rels = allSlides.map((_, idx) => `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${idx + 1}.xml"/>`).join('');
  const overrides = allSlides.map((_, idx) => `<Override PartName="/ppt/slides/slide${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join('');

  z.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${overrides}</Types>`);
  z.file('ppt/presentation.xml', `<?xml version="1.0" encoding="UTF-8"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst>${sldIds}</p:sldIdLst></p:presentation>`);
  z.file('ppt/_rels/presentation.xml.rels', `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`);
  allSlides.forEach((lines, idx) => z.file(`ppt/slides/slide${idx + 1}.xml`, makeSlideXml(lines)));

  const buf = await z.generateAsync({ type: 'nodebuffer' });
  const customMock = {
    name: 'mock',
    async translate(r) {
      if (r.sourceText.includes('SUPPORT WINGS')) return { translatedText: '1. Check if SUPPORT WINGS aligns with stitching jig', provider: 'mock', durationMs: 1 };
      if (r.sourceText.includes('lỏng chỉ')) return { translatedText: '2. Check if there is no loose thread after stitching', provider: 'mock', durationMs: 1 };
      return { translatedText: r.sourceText, provider: 'mock', durationMs: 1 };
    },
    async translateBatch(r) {
      const m = new Map();
      for (const it of r.items) m.set(it.id, (await this.translate({ sourceText: it.sourceText })).translatedText);
      return { results: m, provider: 'mock', durationMs: 1 };
    }
  };

  const result = await pptxTranslatorService.translate(buf, {
    sourceLanguage: 'vi',
    targetLanguage: 'en',
    mode: 'ipqc_bilingual',
    fileName: 'MIXED-IPQC-ISQ-manual.pptx',
    provider: customMock,
  });

  const outZip = await JSZip.loadAsync(result.translatedBuffer);
  const order = await orderedSlidePaths(outZip);
  assert.equal(order.length, 6, `Expected 6 slides (2 existing pairs = 4 + 1 newly duplicated pair = 2), got ${order.length}`);

  const enTopText = (await outZip.file(order[4]).async('string')).replace(/<[^>]+>/g, ' ');
  const viBottomText = (await outZip.file(order[5]).async('string')).replace(/<[^>]+>/g, ' ');
  assert.ok(enTopText.includes('Check if SUPPORT WINGS aligns with stitching jig'), 'Top duplicated ISQ slide must contain English translation');
  assert.ok(!enTopText.includes('Kiểm tra đặt SUPPORT WINGS'), 'Top duplicated ISQ slide must be pure English (no Vietnamese)');
  assert.ok(viBottomText.includes('Kiểm tra đặt SUPPORT WINGS khớp rập may'), 'Bottom duplicated ISQ slide must preserve original Vietnamese 100%');
});




test('Smart Audit slidePlan auto-classifies paired ISQ as keep and unpaired VI ISQ as duplicate', async () => {
  translationCache.clear();
  const audit = await auditPptxGaps(await deck(box(mixed1) + box(mixed5)), 'ISQ-manual.pptx', opts);
  assert.ok(Array.isArray(audit.slidePlan) && audit.slidePlan.length === audit.totalSlides, 'slidePlan must cover every slide');
  const s2 = audit.slidePlan.find(s => s.slideIndex === 2);
  assert.equal(s2.recommendedMode, 'duplicate', 'Unpaired VI ISQ slide must be recommended for 1 EN + 1 VI split');
  const s1 = audit.slidePlan.find(s => s.slideIndex === 1);
  assert.equal(s1.recommendedMode, 'keep', 'Pure English slide must be kept');
});
