import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import JSZip from 'jszip';
import sharp from 'sharp';
import crc32 from 'jszip/lib/crc32.js';
import { DOMParser } from '@xmldom/xmldom';
import { NextRequest } from 'next/server';
import { compressPptx } from '../services/documents/pptx-compression.ts';
import { POST } from '../app/api/documents/compress-pptx/route.ts';

const NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const imageType = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';
const slide = '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:rPr sz="1400" b="1"/><a:t>Check if panel is centered.</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>';
const noise = randomBytes(2100 * 1100 * 3);
const jpegPromise = sharp(noise, {raw:{width:2100,height:1100,channels:3}}).jpeg({quality:100,chromaSubsampling:'4:4:4'}).toBuffer();
const pngPromise = sharp(noise, {raw:{width:2100,height:1100,channels:3}}).png().toBuffer();
async function deck(images, options = {}) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', `<Types xmlns="${CT}"><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>${images.map(image=>`<Override PartName="/ppt/media/${image.name}" ContentType="image/${image.name.endsWith('png')?'png':'jpeg'}"/>`).join('')}</Types>`);
  zip.file('ppt/presentation.xml','<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>');
  zip.file('ppt/slides/slide1.xml',slide);
  zip.file('ppt/slides/_rels/slide1.xml.rels', `<Relationships xmlns="${NS}">${images.filter(image=>!image.unlinked).map((image,i)=>`<Relationship Id="rId${i+1}" Type="${image.otherType?'custom/asset':imageType}" Target="${image.absolute?'/ppt/media/':'../media/'}${encodeURIComponent(image.name)}"/>`).join('')}<Relationship Id="outside" Type="${imageType}" Target="https://example.test/image.png" TargetMode="External"/></Relationships>`);
  for(const image of images) zip.file(`ppt/media/${image.name}`,image.buffer);
  zip.file('ppt/notesSlides/notesSlide1.xml','<notes>Ghi chú 2mm</notes>');
  zip.file('ppt/media/movie.mp4',Buffer.from('synthetic video unchanged'));
  zip.file('ppt/embeddings/item.bin',Buffer.from('synthetic embedded object unchanged'));
  if(options.signed) zip.file('_xmlsignatures/sig1.xml','<Signature>synthetic signature</Signature>');
  return zip.generateAsync({type:'nodebuffer',compression:'DEFLATE',compressionOptions:{level:9}});
}
async function optimized(input, mode = 'balanced') { return compressPptx(input,undefined,{mode}); }
async function load(result) { return JSZip.loadAsync(result.buffer,{checkCRC32:true}); }
function targets(xml) {
  return Array.from(new DOMParser().parseFromString(xml,'application/xml').getElementsByTagNameNS(NS,'Relationship')).map(node=>({id:node.getAttribute('Id'),target:node.getAttribute('Target'),external:node.getAttribute('TargetMode')}));
}

test('Balanced compression reduces actual JPEG media, preserving slide XML, notes, video and embedded objects', async()=>{
  const input=await deck([{name:'large.jpg',buffer:await jpegPromise}]);
  const output=await optimized(input), zip=await load(output);
  assert.ok(output.buffer.length < input.length*0.8);
  assert.equal(output.stats.optimization.imagesOptimized,1);
  const image=await zip.file('ppt/media/large.jpg').async('nodebuffer');
  const metadata=await sharp(image).metadata();
  assert.ok(metadata.width<=1920 && metadata.height<=1920);
  const before=await JSZip.loadAsync(input);
  for(const name of ['ppt/slides/slide1.xml','ppt/notesSlides/notesSlide1.xml','ppt/media/movie.mp4','ppt/embeddings/item.bin']) assert.deepEqual(await zip.file(name).async('nodebuffer'),await before.file(name).async('nodebuffer'),name);
});

test('Compact mode produces a smaller result than balanced mode on the same photo', async()=>{
  const input=await deck([{name:'photo.jpg',buffer:await jpegPromise}]);
  const balanced=await optimized(input), compact=await optimized(input,'compact');
  assert.ok(compact.buffer.length<balanced.buffer.length);
  const metadata=await sharp(await (await load(compact)).file('ppt/media/photo.jpg').async('nodebuffer')).metadata();
  assert.ok(metadata.width<=1280 && metadata.height<=1280);
});

test('Opaque photo PNG converts to a correctly declared JPEG with rewritten relative/absolute links', async()=>{
  const input=await deck([{name:'photo original.png',buffer:await pngPromise,absolute:true}]);
  const output=await optimized(input), zip=await load(output);
  const links=targets(await zip.file('ppt/slides/_rels/slide1.xml.rels').async('string'));
  const target=links.find(link=>link.id==='rId1').target;
  assert.match(target,/optimized-\d+\.jpeg/);
  const name='ppt/'+target.replace(/^\.\.\//,'');
  assert.ok(zip.file(name));
  assert.equal(zip.file('ppt/media/photo original.png'),null);
  assert.equal((await sharp(await zip.file(name).async('nodebuffer')).metadata()).format,'jpeg');
  const ct=await zip.file('[Content_Types].xml').async('string');
  assert.ok(ct.includes(`PartName="/${name}" ContentType="image/jpeg"`));
  assert.equal(ct.includes('photo original.png'),false);
  assert.equal(links.find(link=>link.id==='outside').target,'https://example.test/image.png');
});

test('Duplicate photo payloads share one optimized part without losing relationship IDs', async()=>{
  const buffer=await jpegPromise;
  const output=await optimized(await deck([{name:'one.jpg',buffer},{name:'two.jpg',buffer},{name:'three.jpg',buffer}]));
  const zip=await load(output), links=targets(await zip.file('ppt/slides/_rels/slide1.xml.rels').async('string'));
  assert.equal(output.stats.optimization.duplicatesRemoved,2);
  assert.equal(zip.file('ppt/media/two.jpg'),null);
  assert.equal(zip.file('ppt/media/three.jpg'),null);
  assert.equal(new Set(links.filter(link=>link.id!=='outside').map(link=>link.target)).size,1);
  assert.deepEqual(links.map(link=>link.id),['rId1','rId2','rId3','outside']);
});

test('Transparent PNG remains PNG and keeps its alpha channel', async()=>{
  const buffer=await sharp({create:{width:2200,height:1000,channels:4,background:{r:100,g:40,b:150,alpha:0.5}}}).png({compressionLevel:0}).toBuffer();
  const output=await optimized(await deck([{name:'transparent.png',buffer}]),'compact');
  const zip=await load(output), image=await zip.file('ppt/media/transparent.png').async('nodebuffer');
  const metadata=await sharp(image).metadata();
  assert.equal(metadata.format,'png'); assert.equal(metadata.hasAlpha,true);
});

test('A PNG with an unused opaque alpha channel can still benefit from JPEG conversion', async()=>{
  const buffer=await sharp(await pngPromise).ensureAlpha(1).png().toBuffer();
  assert.equal((await sharp(buffer).metadata()).hasAlpha,true);
  const output=await optimized(await deck([{name:'opaque-alpha.png',buffer}]));
  const zip=await load(output);
  assert.equal(output.stats.optimization.imagesOptimized,1);
  assert.equal(zip.file('ppt/media/opaque-alpha.png'),null);
  assert.ok(Object.keys(zip.files).some(name=>/optimized-\d+\.jpeg$/.test(name)));
});

test('PNG animation control is preserved without flattening even when a decoder reports only one page', async()=>{
  const png=await pngPromise;
  const chunk=Buffer.alloc(20); chunk.writeUInt32BE(8,0); chunk.write('acTL',4,'ascii'); chunk.writeUInt32BE(2,8); chunk.writeUInt32BE(0,12); chunk.writeUInt32BE(crc32(chunk.subarray(4,16))>>>0,16);
  const input=Buffer.concat([png.subarray(0,33),chunk,png.subarray(33)]);
  const output=await optimized(await deck([{name:'animation.png',buffer:input}]));
  const zip=await load(output);
  assert.deepEqual(await zip.file('ppt/media/animation.png').async('nodebuffer'),input);
  assert.equal(output.stats.optimization.imagesOptimized,0);
});

test('Unlinked, unsupported and corrupt images remain intact without breaking the package', async()=>{
  const buffer=await jpegPromise, corrupt=Buffer.alloc(100000,77);
  const input=await deck([{name:'unlinked.jpg',buffer,unlinked:true},{name:'custom.jpg',buffer,otherType:true},{name:'broken.png',buffer:corrupt}]);
  const output=await optimized(input), zip=await load(output);
  assert.deepEqual(await zip.file('ppt/media/unlinked.jpg').async('nodebuffer'),buffer);
  assert.deepEqual(await zip.file('ppt/media/custom.jpg').async('nodebuffer'),buffer);
  assert.deepEqual(await zip.file('ppt/media/broken.png').async('nodebuffer'),corrupt);
  assert.equal(output.stats.optimization.imagesOptimized,0);
  assert.equal(output.stats.optimization.imagesSkipped,3);
});

test('Lossless mode and signed packages do not change image bytes or relationships', async()=>{
  for(const [mode,signed] of [['lossless',false],['compact',true]]) {
    const input=await deck([{name:'photo.jpg',buffer:await jpegPromise}],{signed});
    const output=await optimized(input,mode), zip=await load(output), before=await JSZip.loadAsync(input);
    assert.equal(output.stats.optimization.imagesOptimized,0);
    assert.equal(output.stats.optimization.signedPackage,signed);
    for(const name of Object.keys(before.files)) assert.deepEqual(await zip.files[name].async('nodebuffer'),await before.files[name].async('nodebuffer'),name);
  }
});

test('Compression API validates modes and reports image optimization counts', async()=>{
  const input=await deck([{name:'photo.jpg',buffer:await jpegPromise}]);
  for(const mode of ['balanced','invalid']) {
    const form=new FormData(); form.set('file',new File([input],'photos.pptx')); form.set('mode',mode);
    const response=await POST(new NextRequest('http://localhost/api/documents/compress-pptx',{method:'POST',body:form}));
    assert.equal(response.status,mode==='invalid'?400:200);
    if(mode==='balanced') { assert.equal(response.headers.get('X-Pptx-Mode'),'balanced'); assert.equal(response.headers.get('X-Pptx-Images-Optimized'),'1'); }
  }
});
