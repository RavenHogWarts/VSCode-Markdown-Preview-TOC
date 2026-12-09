import { useLayoutEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';

interface Props {
  position: 'left' | 'right';
  width: number;
  onCommit: (width: number) => void;
}

const maximum = () => Math.min(480, Math.max(0, document.documentElement.clientWidth - 32));

export function ResizeHandle({ position, width, onCommit }: Props) {
  const [max, setMax] = useState(maximum);
  const [draft, setDraft] = useState<number | null>(null);
  const drag = useRef<{ id: number; x: number; width: number } | null>(null);
  const min = Math.min(180, max);
  const clamp = (value: number) => Math.max(min, Math.min(max, Math.round(value)));
  const shown = clamp(draft ?? width);
  const sign = position === 'left' ? 1 : -1;

  useLayoutEffect(() => {
    const update = () => {
      const limit = maximum();
      document.body.style.setProperty('--mdtoc-max-width', limit + 'px');
      setMax(limit);
    };
    const cancel = () => {
      drag.current = null;
      setDraft(null);
    };
    update();
    window.addEventListener('blur', cancel);
    const observer = new ResizeObserver(update);
    observer.observe(document.documentElement);
    return () => {
      observer.disconnect();
      window.removeEventListener('blur', cancel);
      document.body.style.removeProperty('--mdtoc-max-width');
    };
  }, []);

  useLayoutEffect(() => {
    if (draft === null) return;
    const body = document.body;
    body.style.setProperty('--mdtoc-drag-width', shown + 'px');
    body.classList.add('mdtoc-resizing');
    return () => {
      body.style.removeProperty('--mdtoc-drag-width');
      body.classList.remove('mdtoc-resizing');
    };
  }, [draft, shown]);

  function finish(event: PointerEvent<HTMLDivElement>, commit: boolean) {
    const start = drag.current;
    if (!start || event.pointerId !== start.id) return;
    drag.current = null;
    setDraft(null);
    const next = clamp(start.width + sign * (event.clientX - start.x));
    if (commit && next >= 180 && next !== start.width) onCommit(next);
  }

  return <div className="mdtoc-resizer" role="separator" tabIndex={0}
    aria-label="调整目录宽度" aria-orientation="vertical" aria-controls="mdtoc-list"
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={shown}
    onPointerDown={e => {
      if (drag.current || e.button !== 0 || !e.isPrimary) return;
      e.preventDefault();
      e.currentTarget.focus({ preventScroll: true });
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { id: e.pointerId, x: e.clientX, width: shown };
      setDraft(shown);
    }}
    onPointerMove={e => {
      const start = drag.current;
      if (start?.id === e.pointerId) setDraft(clamp(start.width + sign * (e.clientX - start.x)));
    }}
    onPointerUp={e => finish(e, true)}
    onPointerCancel={e => finish(e, false)}
    onLostPointerCapture={e => finish(e, false)}
    onKeyDown={e => {
      if (drag.current || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
      e.preventDefault();
      e.stopPropagation();
      const next = clamp(shown + sign * (e.key === 'ArrowRight' ? 8 : -8));
      if (next !== shown) onCommit(next);
    }}
  />;
}
