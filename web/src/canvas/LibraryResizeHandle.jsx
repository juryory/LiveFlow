import React, {useCallback, useEffect, useRef, useState} from 'react';
import './library-resize.css';

const STORAGE_KEY = 'liveflow-library-width';
export const MIN_LIBRARY_WIDTH = 220;
export const MAX_LIBRARY_WIDTH = 460;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const viewportWidth = () => typeof window === 'undefined' ? 1440 : window.innerWidth;

function readStoredWidth() {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    if (value === null) return null;
    const width = Number(value);
    return Number.isFinite(width) ? clamp(width, MIN_LIBRARY_WIDTH, MAX_LIBRARY_WIDTH) : null;
  } catch { return null; }
}

function responsiveDefault(viewport) {
  return viewport >= 1700 ? 270 : viewport > 1250 ? 250 : MIN_LIBRARY_WIDTH;
}

function availableWidth(viewport, inspectorOpen) {
  const rail = viewport >= 1700 ? 74 : viewport > 1250 ? 68 : viewport > 1000 ? 58 : 55;
  const canvas = viewport >= 1700 ? 380 : viewport > 1250 ? 340 : 300;
  const inspector = !inspectorOpen || viewport <= 1000 ? 0 : viewport >= 1700 ? 365 : viewport > 1250 ? 345 : 300;
  return Math.max(MIN_LIBRARY_WIDTH, Math.min(MAX_LIBRARY_WIDTH, viewport - rail - canvas - inspector));
}

/** The chosen width persists; temporary viewport limits do not overwrite it. */
export function useLibraryWidth({inspectorOpen = false} = {}) {
  const [preferred, setPreferred] = useState(readStoredWidth);
  const [viewport, setViewport] = useState(viewportWidth);
  useEffect(() => {
    const resize = () => setViewport(viewportWidth());
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  const maxWidth = availableWidth(viewport, inspectorOpen);
  const width = Math.round(clamp(preferred ?? responsiveDefault(viewport), MIN_LIBRARY_WIDTH, maxWidth));
  const setWidth = useCallback(value => {
    if (!Number.isFinite(value)) return;
    const next = Math.round(clamp(value, MIN_LIBRARY_WIDTH, maxWidth));
    setPreferred(next);
    try { localStorage.setItem(STORAGE_KEY, String(next)); } catch { /* Resizing still works without storage. */ }
  }, [maxWidth]);
  const resetWidth = useCallback(() => {
    setPreferred(null);
    try { localStorage.removeItem(STORAGE_KEY); } catch { /* Reset remains available. */ }
  }, []);
  return {width, setWidth, maxWidth, resetWidth};
}

/** Place directly in the app grid after the sidebar, rather than inside its scroll area. */
export default function LibraryResizeHandle({width, onChange, maxWidth = MAX_LIBRARY_WIDTH, onReset, controls = 'library-sidebar'}) {
  const drag = useRef(null);
  const [dragging, setDragging] = useState(false);
  const upper = Math.max(MIN_LIBRARY_WIDTH, Math.min(MAX_LIBRARY_WIDTH, maxWidth));

  useEffect(() => {
    if (!dragging) return;
    document.documentElement.classList.add('library-resize-active');
    return () => document.documentElement.classList.remove('library-resize-active');
  }, [dragging]);

  const stopDrag = event => {
    if (!drag.current || (event?.pointerId != null && event.pointerId !== drag.current.pointerId)) return;
    const session = drag.current;
    drag.current = null;
    setDragging(false);
    if (session.target.hasPointerCapture?.(session.pointerId)) session.target.releasePointerCapture(session.pointerId);
  };
  const keyDown = event => {
    // The focused separator must not send keyboard shortcuts to the canvas behind it.
    event.stopPropagation();
    const step = event.shiftKey ? 40 : 10;
    let next;
    if (event.key === 'ArrowLeft') next = width - step;
    else if (event.key === 'ArrowRight') next = width + step;
    else if (event.key === 'Home') next = MIN_LIBRARY_WIDTH;
    else if (event.key === 'End') next = upper;
    else if (event.key === 'Escape' && drag.current) {
      onChange(drag.current.width);
      stopDrag();
    } else return;
    event.preventDefault();
    if (next != null) onChange(clamp(next, MIN_LIBRARY_WIDTH, upper));
  };

  return <div className={`library-resize-handle${dragging ? ' is-dragging' : ''}`} role="separator" tabIndex={0}
    aria-label="调整素材与节点侧栏宽度" aria-orientation="vertical" aria-controls={controls}
    aria-valuemin={MIN_LIBRARY_WIDTH} aria-valuemax={upper} aria-valuenow={Math.round(width)} aria-valuetext={`${Math.round(width)} 像素`}
    title="拖动调整侧栏宽度；双击恢复默认；方向键微调"
    onPointerDown={event => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.focus({preventScroll: true});
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = {pointerId: event.pointerId, x: event.clientX, width, target: event.currentTarget};
      setDragging(true);
    }}
    onPointerMove={event => {
      if (!drag.current || event.pointerId !== drag.current.pointerId) return;
      event.preventDefault();
      event.stopPropagation();
      onChange(clamp(drag.current.width + event.clientX - drag.current.x, MIN_LIBRARY_WIDTH, upper));
    }}
    onPointerUp={event => {event.stopPropagation(); stopDrag(event);}}
    onPointerCancel={stopDrag} onLostPointerCapture={stopDrag}
    onDoubleClick={event => {event.preventDefault(); event.stopPropagation(); onReset?.();}}
    onContextMenu={event => event.preventDefault()} onKeyDown={keyDown}
  ><span aria-hidden="true" /></div>;
}
