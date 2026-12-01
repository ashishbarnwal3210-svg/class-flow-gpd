import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import * as pdfjsLib from 'pdfjs-dist';
import { 
  ArrowLeft, ArrowDownToLine, ZoomIn, ZoomOut, 
  AlertCircle, Loader2 
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import { getCachedSignedUrl } from '../lib/storage-cache';

// Configure PDF.js worker
if (typeof window !== 'undefined' && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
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
  initialCoverUrl?: string | null;
}

interface PdfPageViewProps {
  pdfDoc: any;
  pageNumber: number;
  zoomMultiplier: number;
  containerWidth: number;
  initialCoverUrl?: string | null;
  onVisible?: (pageNumber: number) => void;
}

function PdfPageView({
  pdfDoc,
  pageNumber,
  zoomMultiplier,
  containerWidth,
  initialCoverUrl,
  onVisible,
}: PdfPageViewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const renderTaskRef = useRef<any>(null);
  const [rendered, setRendered] = useState(false);
  const [isVisible, setIsVisible] = useState(pageNumber === 1);
  const [aspectRatio, setAspectRatio] = useState(1.414); // Standard A4 ratio default

  // Lazy render observer: start rendering when within 600px of viewport
  useEffect(() => {
    if (pageNumber === 1) {
      setIsVisible(true);
      return;
    }
    const el = containerRef.current;
    if (!el) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry.isIntersecting) {
          setIsVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '600px 0px 600px 0px', threshold: 0.01 }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [pageNumber]);

  // Active page tracking observer (updates WhatsApp-style floating page pill)
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry.isIntersecting) {
          onVisible?.(pageNumber);
        }
      },
      { threshold: 0.35 }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [pageNumber, onVisible]);

  // Render canvas once visible and document is ready
  useEffect(() => {
    if (!isVisible || !pdfDoc || !canvasRef.current) return;

    let isCancelled = false;

    async function doRender() {
      if (renderTaskRef.current) {
        try { renderTaskRef.current.cancel(); } catch {}
      }

      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (isCancelled || !canvasRef.current) return;

        const unscaledViewport = page.getViewport({ scale: 1.0 });
        const ratio = unscaledViewport.height / unscaledViewport.width;
        setAspectRatio(ratio);

        const availableWidth = Math.max(containerWidth - 16, 260);
        const fitScale = (availableWidth / unscaledViewport.width) * zoomMultiplier;
        const viewport = page.getViewport({ scale: fitScale });

        const dpr = Math.min(window.devicePixelRatio || 1, 2.0);
        const canvas = canvasRef.current;
        const ctx = canvas.getContext('2d', { alpha: false });
        if (!ctx) return;

        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        ctx.save();
        ctx.scale(dpr, dpr);

        const renderContext = {
          canvasContext: ctx,
          viewport,
          canvas,
        };

        const task = page.render(renderContext);
        renderTaskRef.current = task;
        await task.promise;
        ctx.restore();

        if (!isCancelled) {
          setRendered(true);
        }
      } catch (err: any) {
        if (err?.name !== 'RenderingCancelledException') {
          console.error(`Page ${pageNumber} render error:`, err);
        }
      }
    }

    void doRender();

    return () => {
      isCancelled = true;
      if (renderTaskRef.current) {
        try { renderTaskRef.current.cancel(); } catch {}
      }
    };
  }, [isVisible, pdfDoc, pageNumber, zoomMultiplier, containerWidth]);

  const targetWidth = Math.max(containerWidth - 16, 260) * zoomMultiplier;
  const estimatedHeight = targetWidth * aspectRatio;

  return (
    <div
      ref={containerRef}
      className="pdf-page-item"
      data-page-num={pageNumber}
      style={{
        minHeight: rendered ? undefined : `${estimatedHeight}px`,
        width: `${targetWidth}px`,
      }}
    >
      <canvas
        ref={canvasRef}
        className="pdf-page-canvas"
        style={{ display: rendered ? 'block' : 'none' }}
      />
      {!rendered && pageNumber === 1 && initialCoverUrl && (
        <img
          src={initialCoverUrl}
          alt={`Page ${pageNumber}`}
          className="pdf-page-preview-thumb"
          style={{ width: `${targetWidth}px`, height: `${estimatedHeight}px` }}
        />
      )}
      {!rendered && (!initialCoverUrl || pageNumber > 1) && (
        <div
          className="pdf-page-placeholder"
          style={{ width: `${targetWidth}px`, height: `${estimatedHeight}px` }}
        >
          <span className="page-placeholder-badge">Page {pageNumber}</span>
          <Loader2 className="spinner tiny" size={16} />
        </div>
      )}
    </div>
  );
}

export function FilePreviewModal({
  isOpen,
  onClose,
  file,
  resourceTitle,
  onDownload,
  downloading,
  initialCoverUrl
}: FilePreviewModalProps) {
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // PDF specific state
  const [pdfDoc, setPdfDoc] = useState<any>(null);
  const [activePage, setActivePage] = useState(1);
  const [numPages, setNumPages] = useState(0);
  
  // zoomMultiplier: 1 = exact responsive fit-to-width
  const [zoomMultiplier, setZoomMultiplier] = useState(1);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(360);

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

  // Track container width for responsive fit
  useEffect(() => {
    if (!isOpen) return;
    const measure = () => {
      if (containerRef.current) {
        setContainerWidth(containerRef.current.clientWidth || window.innerWidth);
      } else {
        setContainerWidth(window.innerWidth);
      }
    };
    measure();

    const resizeObserver = new ResizeObserver(() => {
      measure();
    });
    if (containerRef.current) {
      resizeObserver.observe(containerRef.current);
    }
    window.addEventListener('resize', measure);
    return () => {
      resizeObserver.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [isOpen]);

  // Reset zoom on document change
  useEffect(() => {
    setZoomMultiplier(1);
    setActivePage(1);
  }, [file?.storage_path]);

  // Fetch signed URL fast using cache
  useEffect(() => {
    if (!isOpen || !file || !supabase) {
      setFileUrl(null);
      setPdfDoc(null);
      setTextContent(null);
      setError(null);
      setActivePage(1);
      setZoomMultiplier(1);
      return;
    }

    let isCancelled = false;
    setLoading(true);
    setError(null);

    async function loadUrl() {
      try {
        const url = await getCachedSignedUrl(file!.storage_path);
        if (!url) throw new Error('Could not generate preview link.');

        if (!isCancelled) {
          setFileUrl(url);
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

  // Fast PDF initialization
  useEffect(() => {
    if (!fileUrl || !isPDF) return;

    let isCancelled = false;
    // Don't show full loading spinner if we have initialCoverUrl for instant page 1 display
    if (!initialCoverUrl) {
      setLoading(true);
    }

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
          setActivePage(1);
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
  }, [fileUrl, isPDF, initialCoverUrl]);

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

  // Keyboard navigation listener (Escape)
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose]);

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

  const pageNumbers = useMemo(() => {
    const total = numPages || (initialCoverUrl ? 1 : 0);
    return Array.from({ length: total }, (_, i) => i + 1);
  }, [numPages, initialCoverUrl]);

  const handlePageVisible = useCallback((pageNum: number) => {
    setActivePage(pageNum);
  }, []);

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

          {/* Center: Title */}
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

            {/* Prominent Download Button */}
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

        {/* Responsive Document Viewer Body with Continuous WhatsApp-style Scroll */}
        <div 
          ref={containerRef}
          className="pdf-preview-body"
        >
          {loading && !initialCoverUrl && (
            <div className="pdf-preview-loading">
              <Loader2 className="spinner" size={28} />
              <p>Opening document…</p>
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

          {/* PDF Continuous Vertical Scroll: WhatsApp / Google Drive style */}
          {isPDF && !error && (
            <div className="pdf-continuous-scroll">
              {pageNumbers.map((num) => (
                <PdfPageView
                  key={num}
                  pdfDoc={pdfDoc}
                  pageNumber={num}
                  zoomMultiplier={zoomMultiplier}
                  containerWidth={containerWidth}
                  initialCoverUrl={initialCoverUrl}
                  onVisible={handlePageVisible}
                />
              ))}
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

        {/* Sleek Floating Page Counter Badge (WhatsApp Document Viewer Style) */}
        {isPDF && numPages > 1 && (
          <div className="pdf-floating-pill">
            <span>Page <b>{activePage}</b> of {numPages}</span>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
