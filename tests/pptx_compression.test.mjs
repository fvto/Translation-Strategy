import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import JSZip from 'jszip';
import { NextRequest } from 'next/server';
import { compressPptx, compressPptxDownload, PptxCompressionError, PPTX_COMPRESSION_LIMITS } from '../services/documents/pptx-compression.ts';
import { POST as compressRoute } from '../app/api/documents/compress-pptx/route.ts';
import { GET as downloadGet, POST as downloadPost } from '../app/api/documents/translate-pptx/download/route.ts';
import { pptxSessionStore } from '../services/documents/pptx-session-store.ts';

const types = '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>';
async function fixture(compression = 'STORE', level = 1) {
  const zip = new JSZip();
  const date = new Date('2026-01-02T03:04:06Z');
  zip.file('[Content_Types].xml', types);
  zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>');
  zip.file('ppt/presentation.xml', '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>');
  zip.file('ppt/_rels/presentation.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>');
  zip.file('ppt/slides/slide1.xml', '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1400" b="1"><a:solidFill><a:srgbClr val="CC0000"/></a:solidFill></a:rPr><a:t>Check if panel is centered.</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>');
  zip.file('ppt/notesSlides/notesSlide1.xml', '<notes>Ghi chú kỹ thuật &amp; thông số 2mm.</notes>');
  zip.file('ppt/theme/theme1.xml', '<theme>' + '<style>Preserve fonts, layouts and colors.</style>'.repeat(2500) + '</theme>', { date, comment: 'keep me', unixPermissions: 0o100644 });
  // Synthetic binary data only: no company image is read, extracted or written.
  zip.file('ppt/media/synthetic.png', randomBytes(2048));
  zip.file('ppt/embeddings/synthetic.bin', randomBytes(128));
  zip.file('customXml/item1.xml', '<custom>Keep custom data.</custom>');
  return zip.generateAsync({ type: 'nodebuffer', compression, compressionOptions: { level }, comment: 'keep archive comment', platform: 'UNIX' });
}
async function assertSameParts(beforeBuffer, afterBuffer) {
  const before = await JSZip.loadAsync(beforeBuffer), after = await JSZip.loadAsync(afterBuffer, { checkCRC32: true });
  assert.deepEqual(Object.keys(after.files).sort(), Object.keys(before.files).sort());
  for (const [name, entry] of Object.entries(before.files)) {
    assert.equal(after.files[name].dir, entry.dir, name);
    assert.equal(after.files[name].date.getTime(), entry.date.getTime(), name);
    assert.equal(after.files[name].comment, entry.comment, name);
    assert.deepEqual(await after.files[name].async('nodebuffer'), await entry.async('nodebuffer'), name);
  }
  assert.equal(after.comment, before.comment);
}
function request(file, name = 'Tài liệu QA.pptx') {
  const form = new FormData();
  if (file !== undefined) form.set('file', new File([file], name));
  return new NextRequest('http://localhost/api/documents/compress-pptx', { method: 'POST', body: form });
}

test('PPTX compression reduces stored content while preserving every byte of every part and metadata', async () => {
  const input = await fixture();
  const compressed = await compressPptx(input);
  assert.ok(compressed.buffer.length < input.length / 2);
  assert.equal(compressed.stats.status, 'compressed');
  assert.equal(compressed.stats.savedBytes, input.length - compressed.buffer.length);
  await assertSameParts(input, compressed.buffer);
});

test('PPTX compression performs a fresh DEFLATE pass on already-deflated low-level files', async () => {
  const input = await fixture('DEFLATE', 1);
  const compressed = await compressPptx(input);
  assert.ok(compressed.buffer.length < input.length, 'Changing only generateAsync options would reuse the old blocks');
  await assertSameParts(input, compressed.buffer);
});

test('Already optimized PPTX never grows and unchanged results return the exact original buffer', async () => {
  const once = await compressPptx(await fixture('DEFLATE', 9));
  const twice = await compressPptx(once.buffer);
  assert.ok(twice.buffer.length <= once.buffer.length);
  if (twice.stats.status === 'unchanged') assert.equal(twice.buffer, once.buffer);
  assert.ok(twice.stats.savedPercent >= 0);
});

test('Reject empty, non-ZIP, corrupt ZIP and ZIP files renamed to PPTX', async () => {
  for (const input of [Buffer.alloc(0), Buffer.from('not powerpoint'), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0])]) {
    await assert.rejects(compressPptx(input), PptxCompressionError);
  }
  const zip = new JSZip(); zip.file('word/document.xml', '<document/>');
  await assert.rejects(compressPptx(await zip.generateAsync({ type: 'nodebuffer' })), /PowerPoint PPTX/);
});

test('Limits on uploaded size, expanded size and entries apply before compression', async () => {
  const input = await fixture();
  for (const overrides of [{ inputBytes: 10 }, { expandedBytes: 100 }, { entries: 1 }]) {
    await assert.rejects(compressPptx(input, { ...PPTX_COMPRESSION_LIMITS, ...overrides }), error => error instanceof PptxCompressionError && error.status === 413);
  }
});

test('Compression API returns a valid PPTX, safe Unicode filename and measured savings without invoking translation', async () => {
  const input = await fixture();
  const response = await compressRoute(request(input));
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Content-Disposition'), /compressed\.pptx/);
  assert.match(response.headers.get('Content-Disposition'), /filename\*=UTF-8''/);
  assert.match(response.headers.get('Access-Control-Expose-Headers'), /X-Pptx-Saved-Percent/);
  const output = Buffer.from(await response.arrayBuffer());
  assert.equal(response.headers.get('Content-Length'), String(output.length));
  assert.equal(response.headers.get('X-Pptx-Original-Bytes'), String(input.length));
  assert.equal(response.headers.get('X-Pptx-Compression'), 'compressed');
  await assertSameParts(input, output);
});

test('Compression API reports bad input and oversized bodies with 400/413', async () => {
  assert.equal((await compressRoute(request(undefined))).status, 400);
  assert.equal((await compressRoute(request('bad zip'))).status, 400);
  assert.equal((await compressRoute(request('not pptx', 'slides.pdf'))).status, 400);
  const huge = new NextRequest('http://localhost/api/documents/compress-pptx', { method: 'POST', headers: { 'content-length': String(201 * 1024 * 1024 + 1) }, body: 'x' });
  assert.equal((await compressRoute(huge)).status, 413);
});

test('Existing session download transparently compresses without altering session data or calling AI', async () => {
  const input = await fixture();
  pptxSessionStore.set('compression_fixture', { id: 'compression_fixture', fileName: 'QA.pptx', originalBuffer: input, translatedBuffer: input, slides: [], stats: {}, createdAt: Date.now(), targetLanguage: 'en' });
  const response = await downloadGet(new NextRequest('http://localhost/api/documents/translate-pptx/download?id=compression_fixture'));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('X-Pptx-Compression'), 'compressed');
  await assertSameParts(input, Buffer.from(await response.arrayBuffer()));
  assert.deepEqual(pptxSessionStore.get('compression_fixture').originalBuffer, input);
});

test('Edited export returns compression headers alongside existing quality headers', async () => {
  const input = await fixture();
  const response = await downloadPost(new NextRequest('http://localhost/api/documents/translate-pptx/download', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fileBase64: input.toString('base64'), fileName: 'QA.pptx', slides: [], mode: 'replace_en', sourceLanguage: 'vi', targetLanguage: 'en' }) }));
  assert.equal(response.status, 200);
  assert.ok(response.headers.has('X-Pptx-Compressed-Bytes'));
  assert.ok(response.headers.has('X-Postflight-Passed'));
  assert.match(response.headers.get('Access-Control-Expose-Headers'), /X-Translation-Quality-Issue-Count/);
  const output = Buffer.from(await response.arrayBuffer());
  assert.equal(response.headers.get('Content-Length'), String(output.length));
  assert.ok((await (await JSZip.loadAsync(output)).file('ppt/slides/slide1.xml').async('string')).includes('Check if panel is centered.'));
});

test('Download optimization keeps unsupported legacy data accessible and reports skipped', async () => {
  const input = Buffer.from('legacy buffer');
  const optimized = await compressPptxDownload(input);
  assert.equal(optimized.buffer, input);
  assert.equal(optimized.stats.status, 'skipped');
  assert.equal(optimized.stats.savedBytes, 0);
});
