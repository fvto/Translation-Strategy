import type { PptxCompressionMode } from "@/services/documents/pptx-media-optimizer";
import { NextRequest, NextResponse } from "next/server";
import { compressPptx, compressionHeaders, compressedPptxDisposition, COMPRESSION_EXPOSE_HEADERS, PptxCompressionError, PPTX_COMPRESSION_LIMITS } from "@/services/documents/pptx-compression";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  try {
    const length = Number(req.headers.get("content-length"));
    if (length > PPTX_COMPRESSION_LIMITS.inputBytes + 1024 * 1024) throw new PptxCompressionError("File PPTX vượt giới hạn 200 MB.", 413);
    let form: FormData;
    try { form = await req.formData(); }
    catch { throw new PptxCompressionError("Gửi file PPTX bằng multipart/form-data."); }
    const mode = String(form.get("mode") || "lossless");
    if (!["lossless", "balanced", "compact"].includes(mode)) throw new PptxCompressionError("Chế độ nén PPTX không hợp lệ.");
    const file = form.get("file");
    if (!file || typeof file === "string") throw new PptxCompressionError("Chưa chọn file PPTX để nén.");
    if (!/\.pptx$/i.test(file.name)) throw new PptxCompressionError("Chỉ hỗ trợ file .pptx.");
    if (file.size > PPTX_COMPRESSION_LIMITS.inputBytes) throw new PptxCompressionError("File PPTX vượt giới hạn 200 MB.", 413);
    const compressed = await compressPptx(Buffer.from(await file.arrayBuffer()), undefined, { mode: mode as PptxCompressionMode, signal: req.signal });
    return new Response(compressed.buffer as BodyInit, { headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "Content-Disposition": compressedPptxDisposition(file.name),
      "Cache-Control": "no-store", "Access-Control-Expose-Headers": COMPRESSION_EXPOSE_HEADERS,
      ...compressionHeaders(compressed.stats),
    } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof PptxCompressionError ? error.message : "Không thể nén PPTX. Hãy thử lại." },
      { status: error instanceof PptxCompressionError ? error.status : 500 });
  }
}
