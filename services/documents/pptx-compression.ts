import { optimizePptxMedia, type MediaOptimizationReport, type PptxCompressionMode } from "./pptx-media-optimizer";
import JSZip from "jszip";

export const PPTX_COMPRESSION_LIMITS = {
  inputBytes: 200 * 1024 * 1024,
  expandedBytes: 512 * 1024 * 1024,
  entries: 20000,
};

export class PptxCompressionError extends Error {
  constructor(message: string, readonly status = 400) { super(message); this.name = "PptxCompressionError"; }
}

export interface PptxCompressionStats {
  originalBytes: number;
  compressedBytes: number;
  savedBytes: number;
  savedPercent: number;
  status: "compressed" | "unchanged" | "skipped";
  optimization?: MediaOptimizationReport;
}

function result(buffer: Buffer, originalBytes: number, skipped = false, optimization?: MediaOptimizationReport) {
  const savedBytes = originalBytes - buffer.length;
  const stats: PptxCompressionStats = { originalBytes, compressedBytes: buffer.length, savedBytes,
    savedPercent: originalBytes ? Math.round(savedBytes / originalBytes * 10000) / 100 : 0,
    status: skipped ? "skipped" : savedBytes > 0 ? "compressed" : "unchanged", optimization };
  return { buffer, stats };
}

/** Lossless downloads only repack; explicit image modes optimize linked media in memory. */
export async function compressPptx(buffer: Buffer, limits = PPTX_COMPRESSION_LIMITS, options: { mode?: PptxCompressionMode; signal?: AbortSignal } = {}) {
  const mode = options.mode || "lossless";
  if (!["lossless", "balanced", "compact"].includes(mode)) throw new PptxCompressionError("Chế độ nén PPTX không hợp lệ.");
  if (!buffer.length) throw new PptxCompressionError("File PPTX trống.");
  if (buffer.length > limits.inputBytes) throw new PptxCompressionError("File PPTX vượt giới hạn dung lượng nén.", 413);
  if (buffer.length < 4 || buffer.readUInt32LE(0) !== 0x04034b50) throw new PptxCompressionError("File không phải PPTX hợp lệ hoặc đã được mã hóa.");
  let source: JSZip;
  try { source = await JSZip.loadAsync(buffer, { createFolders: false }); }
  catch { throw new PptxCompressionError("Không đọc được cấu trúc ZIP của file PPTX."); }
  let entries = Object.values(source.files);
  if (entries.length > limits.entries) throw new PptxCompressionError("File PPTX có quá nhiều thành phần.", 413);
  let expandedBytes = 0;
  for (const entry of entries) {
    // JSZip exposes the loaded central-directory sizes here before any payload is inflated.
    const loaded = entry as JSZip.JSZipObject & { _data?: { uncompressedSize?: number }; unsafeOriginalName?: string };
    const size = loaded._data?.uncompressedSize;
    if (!entry.dir && (!Number.isSafeInteger(size) || size! < 0)) throw new PptxCompressionError("Kích thước thành phần PPTX không hợp lệ.");
    expandedBytes += size || 0;
    if (expandedBytes > limits.expandedBytes) throw new PptxCompressionError("Dung lượng giải nén của PPTX vượt giới hạn xử lý.", 413);
    if (loaded.unsafeOriginalName && loaded.unsafeOriginalName !== entry.name) throw new PptxCompressionError("Đường dẫn thành phần PPTX không hợp lệ.");
  }
  const contentTypes = source.file("[Content_Types].xml"), presentation = source.file("ppt/presentation.xml");
  if (!contentTypes || !presentation) throw new PptxCompressionError("File ZIP không chứa cấu trúc PowerPoint PPTX.");
  let typesXml: string;
  try { typesXml = await contentTypes.async("string"); }
  catch { throw new PptxCompressionError("Thành phần nội dung của file PPTX bị hỏng."); }
  if (!/application\/vnd\.openxmlformats-officedocument\.presentationml\.presentation\.main\+xml/.test(typesXml)) {
    throw new PptxCompressionError("File không phải bài trình chiếu PPTX được hỗ trợ.");
  }
  try {
    const optimization = await optimizePptxMedia(source, mode, options.signal);
    entries = Object.values(source.files);
    const output = new JSZip();
    for (const entry of entries) {
      // Re-stream to force a fresh DEFLATE pass. generateAsync alone reuses old compressed blocks.
      output.file(entry.name, entry.dir ? Buffer.alloc(0) : entry.nodeStream("nodebuffer"), {
        dir: entry.dir, date: entry.date, comment: entry.comment,
        unixPermissions: entry.unixPermissions, dosPermissions: entry.dosPermissions,
        createFolders: false, compression: "DEFLATE", compressionOptions: { level: 9 },
      });
    }
    const compressed = await output.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 9 },
      comment: (source as JSZip & { comment?: string }).comment,
      platform: entries.some(entry => entry.unixPermissions != null) ? "UNIX" : "DOS" }, () => { if (options.signal?.aborted) throw new Error("Đã hủy nén."); });
    if (compressed.length >= buffer.length) {
      optimization.imagesSkipped += optimization.imagesOptimized + optimization.duplicatesRemoved;
      optimization.imagesOptimized = 0; optimization.duplicatesRemoved = 0;
    }
    return result(compressed.length < buffer.length ? compressed : buffer, buffer.length, false, optimization);
  } catch {
    throw new PptxCompressionError("Không thể nén file PPTX; file gốc được giữ nguyên.");
  }
}

/** Download optimization is best-effort: a legacy file must remain downloadable. */
export async function compressPptxDownload(buffer: Buffer) {
  try { return await compressPptx(buffer); }
  catch (error) {
    if (!(error instanceof PptxCompressionError)) throw error;
    return result(buffer, buffer.length, true);
  }
}

export const COMPRESSION_EXPOSE_HEADERS = "X-Pptx-Original-Bytes, X-Pptx-Compressed-Bytes, X-Pptx-Saved-Bytes, X-Pptx-Saved-Percent, X-Pptx-Compression, X-Pptx-Mode, X-Pptx-Images-Optimized, X-Pptx-Duplicates-Removed, X-Pptx-Images-Skipped, X-Pptx-Media-Bytes, X-Pptx-Package-Bytes, X-Pptx-Signed";
export function compressionHeaders(stats: PptxCompressionStats): Record<string, string> {
  return { "Content-Length": String(stats.compressedBytes), "X-Pptx-Original-Bytes": String(stats.originalBytes),
    "X-Pptx-Compressed-Bytes": String(stats.compressedBytes), "X-Pptx-Saved-Bytes": String(stats.savedBytes),
    "X-Pptx-Saved-Percent": String(stats.savedPercent), "X-Pptx-Compression": stats.status,
    "X-Pptx-Mode": stats.optimization?.mode || "lossless", "X-Pptx-Images-Optimized": String(stats.optimization?.imagesOptimized || 0),
    "X-Pptx-Duplicates-Removed": String(stats.optimization?.duplicatesRemoved || 0), "X-Pptx-Images-Skipped": String(stats.optimization?.imagesSkipped || 0),
    "X-Pptx-Media-Bytes": String(stats.optimization?.mediaBytes || 0), "X-Pptx-Package-Bytes": String(stats.optimization?.packageBytes || 0),
    "X-Pptx-Signed": String(Boolean(stats.optimization?.signedPackage)) };
}

export function compressedPptxDisposition(filename: string) {
  const base = filename.replace(/\\/g, "/").split("/").pop()!.replace(/[\x00-\x1f\x7f]/g, "").replace(/\.pptx$/i, "");
  const output = `${base || "presentation"}-compressed.pptx`;
  const ascii = output.replace(/[^\x20-\x7e]|["\\]/g, "_");
  const encoded = encodeURIComponent(output).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
