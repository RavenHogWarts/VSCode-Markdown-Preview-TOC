// Positions belong to a rendered preview of one resource, including when two
// editor groups display the same URI. Never use the URI alone as a fallback.
export function positionKey(part: 'body' | 'sidebar'): string | undefined {
  const id = document.getElementById('mdtoc-config')?.dataset.previewId;
  if (id) return `mdtoc:scroll:${id}:${document.querySelector('base')?.href ?? ''}:${part}`;
}

export function readPosition(key: string): number | undefined {
  try {
    const saved = sessionStorage.getItem(key);
    if (saved === null || !saved.trim()) return;
    const top = Number(saved);
    if (Number.isFinite(top) && top >= 0) return top;
  } catch { /* Storage can be unavailable in a restricted webview. */ }
}

export function writePosition(key: string, top: number) {
  try {
    sessionStorage.setItem(key, String(top));
  } catch { /* Keep the current DOM position when storage is unavailable. */ }
}

export function trackBodyPosition(): () => void {
  const key = positionKey('body');
  if (!key) return () => {};
  const events = new AbortController();
  const options = { signal: events.signal, passive: true };
  const initial = readPosition(key);
  let ready = false;
  let frame = 0;
  const measurable = () => !document.hidden && !!document.documentElement.clientHeight;
  const save = () => {
    if (ready && measurable()) writePosition(key, window.scrollY);
  };
  const restore = () => {
    frame = 0;
    if (ready || !measurable()) return;
    ready = true;
    if (initial !== undefined && Math.abs(window.scrollY - initial) > 0.5) {
      window.scrollTo({ top: initial, behavior: 'instant' });
    }
  };
  // The native renderer installs its initial source-line / scrollProgress
  // restoration when it inserts the Markdown and waits for document images.
  // Restore once after load and layout. A live tab never replays this on focus.
  const afterLoad = () => {
    if (!ready && !frame && document.readyState === 'complete') frame = requestAnimationFrame(restore);
  };
  const onInput = () => { ready = true; };
  for (const type of ['pointerdown', 'wheel', 'keydown', 'touchstart']) {
    window.addEventListener(type, onInput, { ...options, capture: true });
  }
  window.addEventListener('load', afterLoad, options);
  document.addEventListener('visibilitychange', afterLoad, options);
  window.addEventListener('resize', afterLoad, options);
  window.addEventListener('scroll', save, options);
  window.addEventListener('blur', save, options);
  afterLoad();
  return () => {
    events.abort();
    cancelAnimationFrame(frame);
  };
}
