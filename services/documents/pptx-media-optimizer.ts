import crypto from "node:crypto";
import path from "node:path";
import JSZip from "jszip";
import sharp from "sharp";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";

export type PptxCompressionMode = "lossless" | "balanced" | "compact";
export interface MediaOptimizationReport {
  mode: PptxCompressionMode;
  imagesOptimized: number;
  duplicatesRemoved: number;
  imagesSkipped: number;
  mediaBytes: number;
  packageBytes: number;
  signedPackage: boolean;
}
const IMAGE = /^ppt\/media\/[^/]+\.(?:png|jpe?g|gif|bmp|tiff?|webp|svg|emf|wmf)$/i;
const REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const CT_NS = "http://schemas.openxmlformats.org/package/2006/content-types";
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;

function parseXml(xml: string) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error("Không thể tối ưu gói PPTX có khai báo XML đặc biệt.");
  let invalid = false;
  const doc = new DOMParser({ errorHandler: { warning: () => { invalid = true; }, error: () => { invalid = true; }, fatalError: () => { invalid = true; } } }).parseFromString(xml, "application/xml");
  if (invalid || !doc.documentElement) throw new Error("Cấu trúc liên kết PPTX không hợp lệ.");
  return doc;
}
function packageTarget(relsName: string, target: string) {
  try {
    const pathname = decodeURIComponent(target.split(/[?#]/)[0]);
    if (/^[a-z][a-z\d+.-]*:/i.test(pathname) || pathname.includes("\\")) return undefined;
    const owner = relsName === "_rels/.rels" ? "" : relsName.replace(/(^|\/)\_rels\//, "$1").replace(/\.rels$/, "");
    const resolved = path.posix.normalize(pathname.startsWith("/") ? pathname.slice(1) : path.posix.join(path.posix.dirname(owner), pathname));
    if (resolved.startsWith("../")) return undefined;
    return resolved;
  } catch { return undefined; }
}
function relativeTarget(relsName: string, target: string, oldTarget: string) {
  const owner = relsName === "_rels/.rels" ? "" : relsName.replace(/(^|\/)\_rels\//, "$1").replace(/\.rels$/, "");
  const suffix = oldTarget.match(/[?#].*$/)?.[0] || "";
  return path.posix.relative(path.posix.dirname(owner), target).split("/").map(segment => segment === ".." ? segment : encodeURIComponent(segment)).join("/") + suffix;
}
function partOptions(entry: JSZip.JSZipObject) {
  return { createFolders: false, date: entry.date, comment: entry.comment, unixPermissions: entry.unixPermissions, dosPermissions: entry.dosPermissions };
}
function animatedPng(buffer: Buffer) {
  if (buffer.length < 8 || buffer.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") return false;
  for (let offset = 8; offset + 12 <= buffer.length;) {
    const length = buffer.readUInt32BE(offset);
    if (offset + length + 12 > buffer.length) return false;
    if (buffer.toString("ascii", offset + 4, offset + 8) === "acTL") return true;
    offset += length + 12;
  }
  return false;
}

/** All media stays in memory. Never save/expose company assets as standalone files. */
export async function optimizePptxMedia(zip: JSZip, mode: PptxCompressionMode, signal?: AbortSignal): Promise<MediaOptimizationReport> {
  const entries = Object.values(zip.files).filter(entry => !entry.dir);
  const bytes = (entry: JSZip.JSZipObject) => (entry as JSZip.JSZipObject & { _data?: { uncompressedSize?: number } })._data?.uncompressedSize || 0;
  const images = entries.filter(entry => IMAGE.test(entry.name));
  const report: MediaOptimizationReport = { mode, imagesOptimized: 0, duplicatesRemoved: 0, imagesSkipped: 0,
    mediaBytes: images.reduce((sum, entry) => sum + bytes(entry), 0), packageBytes: entries.reduce((sum, entry) => sum + bytes(entry), 0),
    signedPackage: entries.some(entry => /^_xmlsignatures\//i.test(entry.name)) };
  // Repacking alone retains signed part bytes. Changing images or relationships would invalidate signatures.
  if (mode === "lossless" || report.signedPackage) { report.imagesSkipped = images.length; return report; }
  const checkAbort = () => { if (signal?.aborted) throw new Error("Đã hủy nén PPTX."); };
  const rels = [];
  const references = new Map<string, { type: string }[]>();
  for (const entry of entries.filter(entry => /\.rels$/i.test(entry.name))) {
    checkAbort();
    const xml = await entry.async("string"), doc = parseXml(xml);
    const nodes = Array.from(doc.getElementsByTagNameNS(REL_NS, "Relationship"));
    if (doc.documentElement.namespaceURI !== REL_NS) throw new Error("Không thể xác nhận namespace liên kết PPTX.");
    rels.push({ entry, doc, nodes });
    for (const node of nodes) {
      if (node.getAttribute("TargetMode")?.toLowerCase() === "external") continue;
      const target = packageTarget(entry.name, node.getAttribute("Target") || "");
      if (target) references.set(target, [...(references.get(target) || []), { type: node.getAttribute("Type") || "" }]);
    }
  }
  const ctEntry = zip.file("[Content_Types].xml")!;
  const ct = parseXml(await ctEntry.async("string"));
  if (ct.documentElement.namespaceURI !== CT_NS) throw new Error("Không thể xác nhận khai báo loại nội dung PPTX.");
  const changedPaths = new Map<string, string>(), removed = new Set<string>(), jpegParts = new Set<string>();
  const canonical = new Map<string, string>();
  let sequence = 0;
  for (const entry of images) {
    checkAbort();
    const refs = references.get(entry.name);
    // Unlinked assets or non-image consumers are retained, never guessed away.
    if (!refs?.length || refs.some(ref => !ref.type.endsWith("/image")) || bytes(entry) > MAX_IMAGE_BYTES) { report.imagesSkipped++; continue; }
    const input = await entry.async("nodebuffer");
    const key = `${path.posix.extname(entry.name).toLowerCase()}:${crypto.createHash("sha256").update(input).digest("hex")}`;
    const existing = canonical.get(key);
    if (existing) {
      changedPaths.set(entry.name, existing); removed.add(entry.name); report.duplicatesRemoved++; continue;
    }
    let finalName = entry.name;
    if (/\.(png|jpe?g)$/i.test(entry.name) && input.length >= 64 * 1024 && !animatedPng(input)) {
      try {
        const image = sharp(input, { limitInputPixels: 40_000_000, failOn: "warning" });
        const metadata = await image.metadata();
        if ((metadata.pages || 1) > 1 || (metadata.format !== "png" && metadata.format !== "jpeg")) { report.imagesSkipped++; canonical.set(key, finalName); continue; }
        const edge = mode === "balanced" ? 1920 : 1280;
        const quality = mode === "balanced" ? 88 : 76;
        // Keep transparency and metadata/orientation; use the same pipeline dimensions for either output.
        const pipeline = image.resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true }).keepMetadata();
        let candidate = metadata.format === "jpeg"
          ? await pipeline.clone().jpeg({ quality, mozjpeg: true, chromaSubsampling: "4:4:4" }).toBuffer()
          : await pipeline.clone().png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer();
        let convert = false;
        if (metadata.format === "png" && (metadata.width || 0) * (metadata.height || 0) >= 1_000_000) {
          // PowerPoint often stores a fully opaque PNG with an unused alpha channel.
          // Only actual transparent pixels prohibit conversion, not the mere presence of the channel.
          const opaque = !metadata.hasAlpha || (await image.stats()).isOpaque;
          if (opaque) {
            const jpeg = await pipeline.clone().removeAlpha().jpeg({ quality, mozjpeg: true, chromaSubsampling: "4:4:4" }).toBuffer();
            if (jpeg.length < candidate.length * 0.8) { candidate = jpeg; convert = true; }
          }
        }
        checkAbort();
        if (candidate.length < input.length * 0.95) {
          if (convert) {
            do { finalName = `ppt/media/optimized-${++sequence}.jpeg`; } while (zip.file(finalName));
            changedPaths.set(entry.name, finalName); removed.add(entry.name); jpegParts.add(finalName);
          }
          zip.file(finalName, candidate, partOptions(entry)); report.imagesOptimized++;
        } else report.imagesSkipped++;
      } catch (error) {
        checkAbort();
        // Unsupported, corrupt or excessive images retain their original bytes.
        report.imagesSkipped++;
      }
    } else report.imagesSkipped++;
    canonical.set(key, finalName);
  }
  const serialize = new XMLSerializer();
  for (const { entry, doc, nodes } of rels) {
    let changed = false;
    for (const node of nodes) {
      if (node.getAttribute("TargetMode")?.toLowerCase() === "external") continue;
      const old = node.getAttribute("Target") || "", resolved = packageTarget(entry.name, old);
      const replacement = resolved && changedPaths.get(resolved);
      if (replacement) { node.setAttribute("Target", relativeTarget(entry.name, replacement, old)); changed = true; }
    }
    if (changed) zip.file(entry.name, serialize.serializeToString(doc), partOptions(entry));
  }
  if (removed.size) {
    for (const node of Array.from(ct.getElementsByTagNameNS(CT_NS, "Override"))) {
      let name = node.getAttribute("PartName") || "";
      try { name = decodeURIComponent(name).replace(/^\//, ""); } catch { continue; }
      if (removed.has(name)) node.parentNode?.removeChild(node);
    }
    for (const name of jpegParts) {
      const node = ct.createElementNS(CT_NS, "Override"); node.setAttribute("PartName", `/${name}`); node.setAttribute("ContentType", "image/jpeg"); ct.documentElement.appendChild(node);
    }
    zip.file(ctEntry.name, serialize.serializeToString(ct), partOptions(ctEntry));
    for (const name of removed) zip.remove(name);
  }
  return report;
}
