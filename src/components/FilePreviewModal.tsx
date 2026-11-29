import { useEffect, useRef, useState, useCallback } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import { 
  ArrowLeft, ArrowDownToLine, ChevronLeft, ChevronRight, ZoomIn, ZoomOut, 
  FileText, AlertCircle, Loader2 
} from 'lucide-react';
import { requireBackend, supabase } from '../lib/supabase';

// Configure PDF.js worker
if (typeof window !== 'undefined') {
  pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
}

interface FilePreviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  file: {
    original_name: string;
    storage_path: string;
    mime_type?: string;
    size_bytes?: number;
  } | null;
  resourceTitle?: string;
  onDownload: () => void;
  downloading?: boolean;
}

export function FilePreviewModal({
  isOpen,
  onClose,
  file,
  resourceTitle,
  onDownload,
  downloading
}: FilePreviewModalProps) {
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // PDF specific state
  const [pdfDoc, setPdfDoc] = useState<any>(null);
  const [pageNum, setPageNum] = useState(1);
  const [numPages, setNumPages] = useState(0);
  const [scale, setScale] = useState(1.15);
  const [pageRendering, setPageRendering] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Text specific state
  const [textContent, setTextContent] = useState<string | null>(null);

  const isPDF = Boolean(
    file && (
      file.original_name.toLowerCase().endsWith('.pdf') ||
      file.mime_type === 'application/pdf'
    )
  );

  const isImage = Boolean(
    file && (
      /\.(png|jpe?g|webp|gif|svg)$/i.test(file.original_name) ||
      file.mime_type?.startsWith('image/')
    )
  );

  const isText = Boolean(
    file && (
      /\.(txt|md|csv|json|py|js|ts|c|cpp|java|html)$/i.test(file.original_name) ||
      file.mime_type?.startsWith('text/')
    )
  );

  const isOfficeDoc = Boolean(
    file && (
      /\.(docx?|pptx?|xlsx?)$/i.test(file.original_name) ||
      file.mime_type?.includes('officedocument') ||
      file.mime_type?.includes('msword') ||
      file.mime_type?.includes('ms-powerpoint') ||
      file.mime_type?.includes('ms-excel')
    )
  );

  // Fetch signed URL when opened
  useEffect(() => {
    if (!isOpen || !file || !supabase) {
      setFileUrl(null);
      setPdfDoc(null);
      setTextContent(null);
      setError(null);
      setPageNum(1);
      return;
    }

    let isCancelled = false;
    setLoading(true);
    setError(null);

    async function loadUrl() {
      try {
        const { data, error: urlError } = await requireBackend().storage
          .from('classflow-resources')
          .createSignedUrl(file!.storage_path, 3600);

        if (urlError) throw urlError;
        if (!data?.signedUrl) throw new Error('Could not generate preview link.');

        if (!isCancelled) {
          setFileUrl(data.signedUrl);
        }
      } catch (err: any) {
        if (!isCancelled) {
          setError(err.message || 'Failed to load file preview.');
          setLoading(false);
        }
      }
    }

    void loadUrl();

    return () => {
      isCancelled = true;
    };
  }, [isOpen, file?.storage_path]);

  // Load PDF document once URL is ready
  useEffect(() => {
    if (!fileUrl || !isPDF) return;

    let isCancelled = false;
    setLoading(true);

    const loadingTask = pdfjsLib.getDocument({
      url: fileUrl,
      cMapUrl: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/cmaps/',
      cMapPacked: true,
    });

    loadingTask.promise.then(
      (doc) => {
        if (!isCancelled) {
          setPdfDoc(doc);
          setNumPages(doc.numPages);
          setPageNum(1);
          setLoading(false);
        }
      },
      () => {
        if (!isCancelled) {
          setError('Could not render PDF pages directly. You can still download the complete file.');
          setLoading(false);
        }
      }
    );

    return () => {
      isCancelled = true;
      try {
        loadingTask.destroy();
      } catch {}
    };
  }, [fileUrl, isPDF]);

  // Render current PDF page on canvas
  const renderPage = useCallback(async (num: number, currentScale: number) => {
    if (!pdfDoc || !canvasRef.current) return;

    setPageRendering(true);
    try {
      const page = await pdfDoc.getPage(num);
      const canvas = canvasRef.current;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const dpr = window.devicePixelRatio || 1;
      const viewport = page.getViewport({ scale: currentScale });

      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = `${Math.floor(viewport.width)}px`;
      canvas.style.height = `${Math.floor(viewport.height)}px`;

      ctx.save();
      ctx.scale(dpr, dpr);

      const renderContext: any = {
        canvasContext: ctx,
        viewport,
        canvas,
      };

      await page.render(renderContext).promise;
      ctx.restore();
    } catch (err: any) {
      if (err?.name !== 'RenderingCancelledException') {
        console.error('Page render error:', err);
      }
    } finally {
      setPageRendering(false);
    }
  }, [pdfDoc]);

  // Trigger page render when pageNum, scale, or doc changes
  useEffect(() => {
    if (pdfDoc && isPDF) {
      void renderPage(pageNum, scale);
    }
  }, [pdfDoc, pageNum, scale, renderPage, isPDF]);

  // Load Text content if text file
  useEffect(() => {
    if (!fileUrl || !isText) return;
    let isCancelled = false;

    fetch(fileUrl)
      .then((res) => res.text())
      .then((txt) => {
        if (!isCancelled) {
          setTextContent(txt);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!isCancelled) {
          setError('Failed to fetch text content.');
          setLoading(false);
        }
      });

    return () => {
      isCancelled = true;
    };
  }, [fileUrl, isText]);

  // Hardware / Android Back Button gesture listener & Escape key
  useEffect(() => {
    if (!isOpen) return;

    // Push state so Android back gesture closes modal instead of exiting website
    window.history.pushState({ classflowPreviewOpen: true }, '');

    const handlePopState = () => {
      onClose();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'ArrowRight' && isPDF && pageNum < numPages) {
        setPageNum((p) => p + 1);
      } else if (e.key === 'ArrowLeft' && isPDF && pageNum > 1) {
        setPageNum((p) => p - 1);
      }
    };

    window.addEventListener('popstate', handlePopState);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, isPDF, pageNum, numPages, onClose]);

  if (!isOpen || !file) return null;

  return (
    <div className="pdf-preview-backdrop" onClick={onClose} role="dialog" aria-modal="true">
      <div className="pdf-preview-modal" onClick={(e) => e.stopPropagation()}>
        {/* Full-Screen Top Navigation Bar with Back Button */}
        <div className="pdf-preview-header">
          <div className="pdf-preview-left">
            <button
              type="button"
              className="preview-back-btn"
              onClick={onClose}
              aria-label="Back to library"
              title="Back"
            >
              <ArrowLeft size={19} />
              <span>Back</span>
            </button>
            <div className="pdf-preview-info">
              <span className="pdf-preview-badge">
                <FileText size={13} />
                {isPDF ? 'PDF' : isImage ? 'IMAGE' : isOfficeDoc ? 'OFFICE' : 'FILE'}
              </span>
              <div className="pdf-preview-titles">
                <h3 title={file.original_name}>{file.original_name}</h3>
                {resourceTitle && <p>{resourceTitle}</p>}
              </div>
            </div>
          </div>

          {/* PDF Page Navigator */}
          {isPDF && numPages > 0 && (
            <div className="pdf-preview-pagination">
              <button
                type="button"
                className="icon-button tiny"
                onClick={() => setPageNum((p) => Math.max(1, p - 1))}
                disabled={pageNum <= 1 || pageRendering}
                aria-label="Previous page"
              >
                <ChevronLeft size={16} />
              </button>
              <span className="pdf-page-counter">
                Page <b>{pageNum}</b> of {numPages}
              </span>
              <button
                type="button"
                className="icon-button tiny"
                onClick={() => setPageNum((p) => Math.min(numPages, p + 1))}
                disabled={pageNum >= numPages || pageRendering}
                aria-label="Next page"
              >
                <ChevronRight size={16} />
              </button>
            </div>
          )}

          {/* Zoom & Action Controls */}
          <div className="pdf-preview-actions">
            {(isPDF || isImage) && (
              <div className="pdf-zoom-group">
                <button
                  type="button"
                  className="icon-button tiny"
                  onClick={() => setScale((s) => Math.max(0.6, Number((s - 0.2).toFixed(1))))}
                  aria-label="Zoom out"
                  title="Zoom out"
                >
                  <ZoomOut size={15} />
                </button>
                <span className="zoom-level">{Math.round(scale * 100)}%</span>
                <button
                  type="button"
                  className="icon-button tiny"
                  onClick={() => setScale((s) => Math.min(2.5, Number((s + 0.2).toFixed(1))))}
                  aria-label="Zoom in"
                  title="Zoom in"
                >
                  <ZoomIn size={15} />
                </button>
              </div>
            )}

            {/* ONLY this button triggers actual device download! */}
            <button
              type="button"
              className="button primary compact download-cta"
              onClick={onDownload}
              disabled={downloading}
              aria-label="Download original file"
            >
              <ArrowDownToLine size={14} />
              <span>{downloading ? 'Downloading…' : 'Download'}</span>
            </button>
          </div>
        </div>

        {/* Preview Viewer Body */}
        <div className="pdf-preview-body">
          {loading && (
            <div className="pdf-preview-loading">
              <Loader2 className="spinner" size={32} />
              <p>Opening document preview…</p>
              <small>Rendering inside app without downloading</small>
            </div>
          )}

          {error && (
            <div className="pdf-preview-error">
              <AlertCircle size={36} />
              <p>{error}</p>
              <button type="button" className="button primary compact" onClick={onDownload}>
                <ArrowDownToLine size={14} /> Download File Instead
              </button>
            </div>
          )}

          {/* PDF In-App Canvas Viewer */}
          {isPDF && !error && (
            <div className="pdf-canvas-wrap">
              <canvas ref={canvasRef} className="pdf-page-canvas" />
            </div>
          )}

          {/* Image Viewer */}
          {isImage && fileUrl && !error && (
            <div className="image-preview-wrap">
              <img
                src={fileUrl}
                alt={file.original_name}
                style={{ transform: `scale(${scale})` }}
                onLoad={() => setLoading(false)}
              />
            </div>
          )}

          {/* Text/Code Viewer */}
          {isText && textContent !== null && !error && (
            <div className="text-preview-wrap">
              <pre>
                <code>{textContent}</code>
              </pre>
            </div>
          )}

          {/* Office Documents (Word / PowerPoint / Excel) Google Viewer Embed */}
          {isOfficeDoc && fileUrl && !error && (
            <div className="office-preview-wrap">
              <iframe
                src={`https://docs.google.com/viewer?url=${encodeURIComponent(fileUrl)}&embedded=true`}
                title={file.original_name}
                onLoad={() => setLoading(false)}
              />
            </div>
          )}
        </div>

        {/* Mobile Page Switcher Footer for PDFs */}
        {isPDF && numPages > 1 && (
          <div className="pdf-preview-footer-mobile">
            <button
              type="button"
              className="button compact secondary"
              onClick={() => setPageNum((p) => Math.max(1, p - 1))}
              disabled={pageNum <= 1 || pageRendering}
            >
              <ChevronLeft size={15} /> Prev Page
            </button>
            <span>
              <b>{pageNum}</b> / {numPages}
            </span>
            <button
              type="button"
              className="button compact secondary"
              onClick={() => setPageNum((p) => Math.min(numPages, p + 1))}
              disabled={pageNum >= numPages || pageRendering}
            >
              Next Page <ChevronRight size={15} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
