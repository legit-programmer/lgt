import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Minus, Plus } from "lucide-react";
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

GlobalWorkerOptions.workerSrc = workerUrl;

export default function PdfArtefact({ data, onRendered }: { data: ArrayBuffer; onRendered: () => void }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [width, setWidth] = useState(600);
  const [error, setError] = useState<string | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let cancelled = false;
    const assets = new URL("./pdfjs/", document.baseURI).href;
    // PDF.js transfers its buffer to the worker. Keep the input for effect replays.
    const task = getDocument({ data: data.slice(0), cMapUrl: `${assets}cmaps/`, cMapPacked: true,
      standardFontDataUrl: `${assets}standard_fonts/`, wasmUrl: `${assets}wasm/` });
    void task.promise.then((loaded) => { if (!cancelled) setPdf(loaded); }).catch((failure: unknown) => {
      if (!cancelled) setError(failure instanceof Error ? failure.message : String(failure));
    });
    return () => { cancelled = true; void task.destroy(); };
  }, [data]);
  useEffect(() => {
    if (!viewport.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(100, entry.contentRect.width - 32)));
    observer.observe(viewport.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    let cancelled = false;
    let render: RenderTask | undefined;
    if (!pdf || !canvas.current) return;
    const target = canvas.current;
    void (async () => {
      try {
        const documentPage = await pdf.getPage(page);
        if (cancelled) return;
        const natural = documentPage.getViewport({ scale: 1 });
        const scale = width / natural.width * zoom;
        const ratio = window.devicePixelRatio || 1;
        const view = documentPage.getViewport({ scale: scale * ratio });
        target.width = Math.ceil(view.width);
        target.height = Math.ceil(view.height);
        target.style.width = `${view.width / ratio}px`;
        target.style.height = `${view.height / ratio}px`;
        render = documentPage.render({ canvas: target, viewport: view });
        await render.promise;
        if (!cancelled) onRendered();
      } catch (failure) {
        if (!cancelled) setError(failure instanceof Error ? failure.message : String(failure));
      }
    })();
    return () => { cancelled = true; render?.cancel(); };
  }, [pdf, page, zoom, width, onRendered]);
  return <div className="artefact-pdf">
    <div className="artefacts-toolbar">
      <button className="fv-icon-btn" aria-label="Previous page" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}><ChevronLeft /></button>
      <span className="fv-meta" aria-live="polite">Page {page} of {pdf?.numPages ?? "…"}</span>
      <button className="fv-icon-btn" aria-label="Next page" disabled={!pdf || page >= pdf.numPages} onClick={() => setPage((p) => p + 1)}><ChevronRight /></button>
      <span className="artefacts-spacer" />
      <button className="fv-icon-btn" aria-label="Zoom out" disabled={zoom <= 0.5} onClick={() => setZoom((z) => z - 0.25)}><Minus /></button>
      <span className="fv-meta">{Math.round(zoom * 100)}%</span>
      <button className="fv-icon-btn" aria-label="Zoom in" disabled={zoom >= 3} onClick={() => setZoom((z) => z + 0.25)}><Plus /></button>
    </div>
    {error ? <p className="artefact-notice" role="alert">{error}</p> : null}
    {!pdf && !error ? <p className="artefact-notice" role="status">Loading PDF…</p> : null}
    <div className="artefact-pdf-pages" ref={viewport}><canvas ref={canvas} aria-label={`PDF page ${page}`} role="img" /></div>
  </div>;
}
