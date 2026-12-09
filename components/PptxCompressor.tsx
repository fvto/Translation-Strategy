"use client";

import React, { useEffect, useId, useRef, useState } from "react";
import { ArrowDownToLine, ArrowRight, FileArchive, LoaderCircle, Upload, X } from "lucide-react";
import type { PptxCompressionMode } from "@/services/documents/pptx-media-optimizer";

interface CompressionResult { url: string; filename: string; before: number; after: number; saved: number; percent: number; mode: PptxCompressionMode; optimized: number; duplicates: number; skipped: number; signed: boolean }
const MODES: { value: PptxCompressionMode; label: string; note: string }[] = [
  { value: "lossless", label: "Giữ chất lượng gốc", note: "Nén lại file, giữ nguyên dữ liệu ảnh. Mức giảm thường ít." },
  { value: "balanced", label: "Cân bằng", note: "Tối ưu ảnh đến 1920 px, gộp ảnh trùng. Phù hợp xem slide." },
  { value: "compact", label: "Nén mạnh", note: "Tối ưu ảnh đến 1280 px, giảm dung lượng nhiều hơn. Ảnh có thể kém nét khi phóng lớn." },
];
const MAX_BYTES = 200 * 1024 * 1024;
function size(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  return bytes < 1024 * 1024 ? `${(bytes / 1024).toLocaleString("vi-VN", { maximumFractionDigits: 1 })} KB` : `${(bytes / 1024 / 1024).toLocaleString("vi-VN", { maximumFractionDigits: 2 })} MB`;
}

export function PptxCompressor() {
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const controller = useRef<AbortController | null>(null);
  const requestId = useRef(0);
  const resultUrl = useRef<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<CompressionResult | null>(null);
  const [mode, setMode] = useState<PptxCompressionMode>("balanced");

  const cancel = () => { requestId.current++; controller.current?.abort(); controller.current = null; setBusy(false); };
  const clearResult = () => { if (resultUrl.current) URL.revokeObjectURL(resultUrl.current); resultUrl.current = null; setResult(null); };
  useEffect(() => () => { requestId.current++; controller.current?.abort(); if (resultUrl.current) URL.revokeObjectURL(resultUrl.current); }, []);
  const choose = (files: FileList | null) => {
    if (!files?.length) return;
    cancel(); clearResult(); setError(""); setFile(null);
    if (files.length !== 1) { setError("Chọn một file PPTX mỗi lần."); return; }
    const next = files[0];
    if (!/\.pptx$/i.test(next.name)) { setError("Chỉ hỗ trợ file PowerPoint .pptx."); return; }
    if (!next.size) { setError("File trống. Hãy chọn file PPTX khác."); return; }
    if (next.size > MAX_BYTES) { setError("File vượt giới hạn 200 MB. Hãy chọn file nhỏ hơn."); return; }
    setFile(next);
  };
  const compress = async () => {
    if (!file || busy) return;
    cancel(); clearResult(); setError(""); setBusy(true);
    const currentId = ++requestId.current;
    const abort = new AbortController(); controller.current = abort;
    try {
      const form = new FormData(); form.set("file", file); form.set("mode", mode);
      const response = await fetch("/api/documents/compress-pptx", { method: "POST", body: form, signal: abort.signal });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error || "Không thể nén file. Hãy thử lại.");
      }
      if (!response.headers.get("Content-Type")?.includes("presentationml.presentation")) throw new Error("Kết quả trả về không phải file PPTX. Hãy thử lại.");
      const blob = await response.blob();
      if (currentId !== requestId.current) return;
      if (!blob.size) throw new Error("File kết quả trống. Hãy thử lại.");
      const url = URL.createObjectURL(blob); resultUrl.current = url;
      const saved = Math.max(0, file.size - blob.size);
      setResult({ url, filename: file.name.replace(/\.pptx$/i, `-${mode === "compact" ? "compact" : "compressed"}.pptx`), before: file.size, after: blob.size, saved, percent: Math.round(saved / file.size * 10000) / 100,
        mode, optimized: Number(response.headers.get("X-Pptx-Images-Optimized")) || 0, duplicates: Number(response.headers.get("X-Pptx-Duplicates-Removed")) || 0,
        skipped: Number(response.headers.get("X-Pptx-Images-Skipped")) || 0, signed: response.headers.get("X-Pptx-Signed") === "true" });
    } catch (failure) {
      if (currentId === requestId.current && !abort.signal.aborted) setError(failure instanceof Error ? failure.message : "Không thể nén file. Hãy thử lại.");
    } finally { if (currentId === requestId.current) { setBusy(false); controller.current = null; } }
  };

  return <div className="n-compressor" aria-labelledby="compressor-title">
    <div className="n-compressor-heading"><div><p className="n-eyebrow">POWERPOINT / NÉN FILE</p><h1 id="compressor-title">Nhẹ hơn.<br /><em>Vẹn nguyên.</em></h1></div><p>Giảm dung lượng PPTX để gửi và lưu trữ.<br />Giữ nguyên chữ và bố cục. Chọn mức tối ưu ảnh phù hợp.</p></div>
    <div className="n-compressor-body">
      <div className="n-compressor-upload">
        <input ref={input} id={inputId} type="file" accept=".pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation" className="sr-only" tabIndex={-1} onChange={event => { choose(event.target.files); event.target.value = ""; }} />
        <button type="button" className={`n-compressor-drop ${dragging ? "is-dragging" : ""}`} onClick={() => input.current?.click()} aria-controls={inputId}
          onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; setDragging(true); }}
          onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
          onDrop={event => { event.preventDefault(); setDragging(false); choose(event.dataTransfer.files); }}>
          <span className="n-compressor-icon"><Upload size={27} strokeWidth={1.25} /></span><strong>Kéo file PPTX vào đây</strong><span>hoặc bấm để chọn file</span><small>.PPTX / TỐI ĐA 200 MB</small>
        </button>
        {file && <div className="n-compressor-file"><FileArchive size={22} strokeWidth={1.25} /><div><strong title={file.name}>{file.name}</strong><span>{size(file.size)}</span></div><button type="button" className="n-shell-icon" aria-label="Bỏ file đã chọn" onClick={() => { cancel(); clearResult(); setFile(null); setError(""); }}><X size={17} /></button></div>}
        <fieldset className="n-compressor-modes" disabled={busy} aria-describedby="compression-quality-note"><legend>Mức nén</legend>{MODES.map(option => <label key={option.value} className={mode === option.value ? "is-selected" : ""}><input type="radio" name={`${inputId}-mode`} value={option.value} checked={mode === option.value} onChange={() => { clearResult(); setError(""); setMode(option.value); }} /><span><strong>{option.label}{option.value === "balanced" && <small>ĐỀ XUẤT</small>}</strong><span>{option.note}</span></span></label>)}</fieldset>
        <p id="compression-quality-note" className="n-compressor-note">{mode === "lossless" ? "Giữ nguyên ảnh gốc; chỉ tối ưu đóng gói." : "Chế độ này có thể giảm độ nét ảnh. Kiểm tra ảnh chi tiết và chữ trong ảnh trước khi dùng cho sản xuất hoặc in ấn."}</p>
        {error && <p className="n-compressor-error" role="alert">{error}</p>}
        <div className="n-compressor-actions"><button type="button" className="n-compressor-primary" disabled={!file || busy} onClick={() => void compress()}>{busy ? <><LoaderCircle size={17} className="animate-spin" />Đang nén…</> : <>Nén file PPTX<ArrowRight size={17} /></>}</button>{busy && <button type="button" className="n-compressor-cancel" onClick={cancel}>Hủy</button>}</div>
        <p className="n-compressor-note">Không cần dịch tài liệu. File gốc của bạn được giữ nguyên.</p>
      </div>
      <div className="n-compressor-result" aria-live="polite" aria-atomic="true" aria-busy={busy}>
        <p className="n-eyebrow">KẾT QUẢ</p>
        {busy ? <div className="n-compressor-placeholder"><LoaderCircle size={34} strokeWidth={1} className="animate-spin" /><h2>Đang thu gọn file.</h2><p>{mode === "lossless" ? "Đang tối ưu đóng gói." : "Đang tối ưu ảnh và kiểm tra ảnh trùng."}<br />File lớn có thể cần thêm thời gian.</p></div> : result ? <>
          <div className="n-compressor-savings"><span>{result.percent.toLocaleString("vi-VN", { maximumFractionDigits: 2 })}<small>%</small></span><p>{result.saved ? "DUNG LƯỢNG ĐÃ GIẢM" : "FILE ĐÃ ĐƯỢC TỐI ƯU"}</p></div>
          <dl className="n-compressor-stats"><div><dt>File gốc</dt><dd>{size(result.before)}</dd></div><div><dt>Sau khi nén</dt><dd>{size(result.after)}</dd></div><div><dt>Tiết kiệm</dt><dd>{size(result.saved)}</dd></div></dl>
          <p className="n-compressor-note">Chế độ: {MODES.find(option => option.value === result.mode)?.label}.{result.mode !== "lossless" && <> Đã tối ưu {result.optimized} ảnh · gộp {result.duplicates} ảnh trùng · giữ {result.skipped} ảnh.</>}</p>
          {result.signed && <p className="n-compressor-note">File có chữ ký số: giữ nguyên ảnh và liên kết để bảo toàn chữ ký.</p>}
          {!result.saved && <p className="n-compressor-note">Chưa giảm thêm dung lượng ở mức này. Bản tải xuống giữ nguyên file đầu vào.{result.mode !== "compact" && !result.signed && " Bạn có thể thử mức Nén mạnh."}</p>}
          <a className="n-compressor-primary" href={result.url} download={result.filename}><ArrowDownToLine size={17} />Tải PPTX xuống</a>
        </> : <div className="n-compressor-placeholder"><FileArchive size={40} strokeWidth={1} /><h2>Sẵn sàng thu gọn.</h2><p>Chọn một file để bắt đầu.<br />Dung lượng trước và sau sẽ hiện tại đây.</p></div>}
      </div>
    </div>
    <p className="n-compressor-footnote">Xử lý ngay trên máy chủ của ứng dụng, không gửi ảnh sang dịch vụ bên ngoài. Giữ nguyên video, file nhúng và ghi chú. Mức giảm phụ thuộc tài liệu.</p>
  </div>;
}
