import { useEffect, useRef, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import * as pdfjsLib from 'pdfjs-dist';
import { 
  ArrowLeft, ArrowDownToLine, ChevronLeft, ChevronRight, ZoomIn, ZoomOut, 
  AlertCircle, Loader2 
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
  
  // zoomMultiplier: 1 = exact responsive fit-to-width (100% of screen width)
  const [zoomMultiplier, setZoomMultiplier] = useState(1);
  const [pageRendering, setPageRendering] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const renderTaskRef = useRef<any>(null);

  // Swipe gesture tracking
  const touchStartX = useRef<number | null>(null);
  const touchStartY = useRef<number | null>(null);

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

  // Reset zoom on document change and scroll to top on page change
  useEffect(() => {
    setZoomMultiplier(1);
    setPageNum(1);
  }, [file?.storage_path]);

  useEffect(() => {
    if (containerRef.current) {
      containerRef.current.scrollTo({ top: 0 });
    }
  }, [pageNum]);

  // Fetch signed URL when opened
  useEffect(() => {
    if (!isOpen || !file || !supabase) {
      setFileUrl(null);
      setPdfDoc(null);
      setTextContent(null);
      setError(null);
      setPageNum(1);
      setZoomMultiplier(1);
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

  // Load PDF document fast once URL is ready
  useEffect(() => {
    if (!fileUrl || !isPDF) return;

    let isCancelled = false;
    setLoading(true);

    const loadingTask = pdfjsLib.getDocument({
      url: fileUrl,
      disableRange: false,
      disableStream: false,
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
          setError('Could not render PDF directly. You can still download the complete file.');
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

  // RESPONSIVE FIT-TO-WIDTH CALCULATION AND RENDER
  const renderPage = useCallback(async (num: number, zoom: number) => {
    if (!pdfDoc || !canvasRef.current) return;

    // Cancel any active rendering task
    if (renderTaskRef.current) {
      try {
        renderTaskRef.current.cancel();
      } catch {}
    }

    setPageRendering(true);
    try {
      const page = await pdfDoc.getPage(num);
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      // 1. Measure container available width
      const containerEl = containerRef.current;
      const containerWidth = containerEl ? containerEl.clientWidth : window.innerWidth;
      
      // Calculate available width with comfortable side padding (16px total)
      const availableWidth = Math.max(containerWidth - 16, 260);

      // 2. Get unscaled PDF page dimensions
      const unscaledViewport = page.getViewport({ scale: 1.0 });

      // 3. Perfect Responsive Fit-to-Width Scale:
      // When zoom === 1, the page width matches available width EXACTLY — 0 cut-offs!
      const fitScale = (availableWidth / unscaledViewport.width) * zoom;
      const viewport = page.getViewport({ scale: fitScale });

      // 4. Sharp High-DPI scaling (up to 2x for Retina clarity)
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);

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

      const task = page.render(renderContext);
      renderTaskRef.current = task;
      await task.promise;
      ctx.restore();
    } catch (err: any) {
      if (err?.name !== 'RenderingCancelledException') {
        console.error('Page render error:', err);
      }
    } finally {
      setPageRendering(false);
    }
  }, [pdfDoc]);

  // Trigger page render when pageNum, zoomMultiplier, or doc changes
  useEffect(() => {
    if (pdfDoc && isPDF) {
      void renderPage(pageNum, zoomMultiplier);
    }
  }, [pdfDoc, pageNum, zoomMultiplier, renderPage, isPDF]);

  // ResizeObserver to re-fit automatically when orientation or screen width changes
  useEffect(() => {
    if (!containerRef.current || !pdfDoc || !isPDF) return;

    let timeoutId: any;
    const resizeObserver = new ResizeObserver(() => {
      clearTimeout(timeoutId);
      timeoutId = setTimeout(() => {
        void renderPage(pageNum, zoomMultiplier);
      }, 150);
    });

    resizeObserver.observe(containerRef.current);
    return () => {
      clearTimeout(timeoutId);
      resizeObserver.disconnect();
    };
  }, [pdfDoc, pageNum, zoomMultiplier, renderPage, isPDF]);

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

  // Touch Swipe Gesture handler for mobile page flipping
  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 1) {
      touchStartX.current = e.touches[0].clientX;
      touchStartY.current = e.touches[0].clientY;
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (touchStartX.current === null || touchStartY.current === null) return;
    const deltaX = e.changedTouches[0].clientX - touchStartX.current;
    const deltaY = e.changedTouches[0].clientY - touchStartY.current;

    // Trigger page flip on intentional horizontal swipe (> 60px)
    if (Math.abs(deltaX) > 60 && Math.abs(deltaX) > Math.abs(deltaY) * 1.5) {
      if (deltaX < 0 && pageNum < numPages) {
        setPageNum((p) => p + 1); // Swipe Left -> Next Page
      } else if (deltaX > 0 && pageNum > 1) {
        setPageNum((p) => p - 1); // Swipe Right -> Prev Page
      }
    }

    touchStartX.current = null;
    touchStartY.current = null;
  };

  // Hardware / Android Back Button gesture listener
  const popStateTriggeredRef = useRef(false);

  useEffect(() => {
    if (!isOpen) return;

    popStateTriggeredRef.current = false;
    window.history.pushState({ classflowPreviewOpen: true }, '');

    const handlePopState = () => {
      popStateTriggeredRef.current = true;
      onClose();
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      if (!popStateTriggeredRef.current && window.history.state?.classflowPreviewOpen) {
        window.history.back();
      }
    };
  }, [isOpen, onClose]);

  // Keyboard navigation listener (Escape, Left/Right arrows)
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'ArrowRight' && isPDF && pageNum < numPages) {
        setPageNum((p) => p + 1);
      } else if (e.key === 'ArrowLeft' && isPDF && pageNum > 1) {
        setPageNum((p) => p - 1);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, isPDF, pageNum, numPages, onClose]);

  // Prevent background body scroll when open
  useEffect(() => {
    if (isOpen) {
      const originalOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      return () => {
        document.body.style.overflow = originalOverflow;
      };
    }
  }, [isOpen]);

  if (!isOpen || !file || typeof document === 'undefined') return null;

  return createPortal(
    <div className="pdf-preview-backdrop" onClick={onClose} role="dialog" aria-modal="true">
      <div className="pdf-preview-modal" onClick={(e) => e.stopPropagation()}>
        {/* Sleek, Fully Responsive Top Header */}
        <div className="pdf-preview-header">
          {/* Left: Professional Back Button */}
          <div className="pdf-header-start">
            <button
              type="button"
              className="preview-back-btn"
              onClick={onClose}
              aria-label="Back to library"
              title="Back to library"
            >
              <ArrowLeft size={16} />
              <span>Back</span>
            </button>
          </div>

          {/* Center: Title & Page Indicator */}
          <div className="pdf-header-center">
            <div className="pdf-preview-titles">
              <h3 title={file.original_name}>{file.original_name}</h3>
              {resourceTitle && <p>{resourceTitle}</p>}
            </div>
          </div>

          {/* Right: Zoom & Download Controls */}
          <div className="pdf-header-end">
            {(isPDF || isImage) && (
              <div className="pdf-zoom-group">
                <button
                  type="button"
                  className="icon-button tiny"
                  onClick={() => setZoomMultiplier((z) => Math.max(0.65, Number((z - 0.2).toFixed(2))))}
                  aria-label="Zoom out"
                  title="Zoom out"
                >
                  <ZoomOut size={14} />
                </button>
                <button
                  type="button"
                  className="zoom-level-btn"
                  onClick={() => setZoomMultiplier(1)}
                  title="Reset to Fit Width (100%)"
                >
                  {Math.round(zoomMultiplier * 100)}%
                </button>
                <button
                  type="button"
                  className="icon-button tiny"
                  onClick={() => setZoomMultiplier((z) => Math.min(2.5, Number((z + 0.2).toFixed(2))))}
                  aria-label="Zoom in"
                  title="Zoom in"
                >
                  <ZoomIn size={14} />
                </button>
              </div>
            )}

            {/* Prominent, separated Download Button */}
            <button
              type="button"
              className="button primary compact download-cta"
              onClick={onDownload}
              disabled={downloading}
              aria-label="Download original file"
            >
              <ArrowDownToLine size={13} />
              <span>Download</span>
            </button>
          </div>
        </div>

        {/* Responsive Document Viewer Canvas Body */}
        <div 
          ref={containerRef}
          className="pdf-preview-body"
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
        >
          {loading && (
            <div className="pdf-preview-loading">
              <Loader2 className="spinner" size={28} />
              <p>Opening document preview…</p>
            </div>
          )}

          {error && (
            <div className="pdf-preview-error">
              <AlertCircle size={32} />
              <p>{error}</p>
              <button type="button" className="button primary compact" onClick={onDownload}>
                <ArrowDownToLine size={13} /> Download File Instead
              </button>
            </div>
          )}

          {/* PDF Canvas: 100% Fit-to-Width Responsive Rendering */}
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
                style={{ transform: `scale(${zoomMultiplier})` }}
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

          {/* Office Documents (Word / PowerPoint / Excel) Embed */}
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

        {/* Clean Docked Page Switcher Footer for PDFs */}
        {isPDF && numPages > 1 && (
          <div className="pdf-preview-footer-dock">
            <button
              type="button"
              className="preview-footer-btn"
              onClick={() => setPageNum((p) => Math.max(1, p - 1))}
              disabled={pageNum <= 1 || pageRendering}
              aria-label="Previous Page"
            >
              <ChevronLeft size={15} /> <span>Prev</span>
            </button>
            <span className="pdf-dock-counter">
              Page <b>{pageNum}</b> of {numPages}
            </span>
            <button
              type="button"
              className="preview-footer-btn"
              onClick={() => setPageNum((p) => Math.min(numPages, p + 1))}
              disabled={pageNum >= numPages || pageRendering}
              aria-label="Next Page"
            >
              <span>Next</span> <ChevronRight size={15} />
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
