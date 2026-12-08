// 采集原生 Markdown 标题，用同一帧的视口几何计算当前标题和可见章节。
import { useCallback, useEffect, useRef, useState } from 'react';
import type { MdtocConfig, TocItem } from '../types';
import { markTree } from '../lib/tree';

interface UseTocResult {
  items: TocItem[];
  activeId: string | null;
  /** 章节与视口有重叠的标题 id 集合（Starlight 轨道高亮用，按章节区间计算）。 */
  visibleIds: ReadonlySet<string>;
  beginReadingScroll: () => void;
  pendingFollow: { current: string | null };
  /** 点击 TOC 项：平滑滚动到标题 + 立即高亮 + 挂起滚动跟随。 */
  jump: (id: string) => void;
}

export function useToc(cfg: MdtocConfig): UseTocResult {
  const [items, setItems] = useState<TocItem[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [visibleIdsState, setVisibleIdsState] = useState<ReadonlySet<string>>(new Set());

  // ---- 跨渲染的可变状态（用 ref，不触发重渲染，语义等价 v1 的闭包变量）----
  const itemsRef = useRef<TocItem[]>([]);
  const lastSig = useRef('');
  const lastVisibleSig = useRef('');
  const activeRef = useRef<string | null>(null);
  const suspended = useRef(false);
  // 只在正文阅读滚动改变当前标题时消费一次。恢复高亮本身不移动目录。
  const pendingFollow = useRef<string | null>(null);

  const readingInput = useRef(false);
  const beginReadingScroll = useCallback(() => {
    readingInput.current = true;
    suspended.current = false;
  }, []);

  // 高亮/扫描/观察的完整生命周期。cfg 各字段来自 useConfig（稳定），一个会话内只建一次。
  useEffect(() => {
    if (!cfg.enabled) {
      setItems([]);
      itemsRef.current = [];
      setVisibleIdsState(new Set());
      lastVisibleSig.current = '';
      return;
    }

    let followOnFrame = false;
    let visRaf = 0;
    const computeVisibleSections = () => {
      visRaf = 0;
      const follow = followOnFrame;
      followOnFrame = false;
      if (document.hidden || !window.innerHeight) return;
      const bandBottom = window.innerHeight * 0.6;
      const activeBand = window.innerHeight * 0.3;
      let firstInBand: string | null = null;
      let preceding: string | null = null;
      const tops = itemsRef.current.map((it) => {
        const rect = document.getElementById(it.id)?.getBoundingClientRect();
        if (!rect || !rect.height) return Number.POSITIVE_INFINITY;
        if (rect.top <= 0) preceding = it.id;
        if (!firstInBand && rect.bottom > 0 && rect.top < activeBand) firstInBand = it.id;
        return rect.top;
      });
      const active = firstInBand ?? preceding;
      if (cfg.highlightOnScroll && !suspended.current && active !== activeRef.current) {
        activeRef.current = active;
        pendingFollow.current = follow ? active : null;
        setActiveId(active);
      }
      const next = new Set<string>();
      for (let i = 0; i < tops.length; i++) {
        const start = tops[i];
        const end = i + 1 < tops.length ? tops[i + 1] : Number.POSITIVE_INFINITY;
        if (end > 0 && start < bandBottom) next.add(itemsRef.current[i].id);
      }
      const sig = Array.from(next).join('|');
      if (sig !== lastVisibleSig.current) {
        lastVisibleSig.current = sig;
        setVisibleIdsState(next);
      }
    };
    const scheduleVisible = () => {
      if (!visRaf) visRaf = requestAnimationFrame(computeVisibleSections);
    };
    const resetFollow = () => {
      readingInput.current = false;
      followOnFrame = false;
      pendingFollow.current = null;
    };
    const onInput = (event: Event) => {
      if (event.target instanceof Element && event.target.closest('#mdtoc-sidebar, #mdtoc-fab, #mdtoc-searchbar')) {
        resetFollow();
        return;
      }
      if (event instanceof KeyboardEvent &&
          !['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '].includes(event.key)) return;
      beginReadingScroll();
    };
    const onScroll = () => {
      followOnFrame = readingInput.current;
      scheduleVisible();
    };
    const onResize = () => {
      resetFollow();
      scheduleVisible();
    };
    const onLeave = () => {
      resetFollow();
      if (suspended.current) {
        suspended.current = false;
        // 若用户在点击动画中途离开，将动画停在当前像素。
        if (document.documentElement.clientHeight) window.scrollTo({ top: window.scrollY, behavior: 'instant' });
      }
    };
    const onVisibility = () => {
      if (document.hidden) onLeave();
      else scheduleVisible();
    };
    const events = new AbortController();
    const options = { signal: events.signal, passive: true };
    for (const type of ['wheel', 'pointerdown', 'touchstart', 'keydown']) {
      window.addEventListener(type, onInput, { ...options, capture: true });
    }
    window.addEventListener('scroll', onScroll, options);
    window.addEventListener('scrollend', () => {
      readingInput.current = false;
      suspended.current = false;
    }, options);
    window.addEventListener('resize', onResize, options);
    window.addEventListener('blur', onLeave, options);
    window.addEventListener('pagehide', onLeave, options);
    document.addEventListener('visibilitychange', onVisibility, options);

    // 图片加载、折叠正文等布局变化也能改变高亮；观察回调只更新几何。
    const observer = new IntersectionObserver(scheduleVisible, { rootMargin: '0px 0px -70% 0px' });
    const rebuild = () => {
      const headings = Array.from(
        document.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')
      ).filter((h) => {
        const level = Number(h.tagName.slice(1));
        return level >= cfg.minDepth && level <= cfg.maxDepth && !!h.id;
      });

      const next: TocItem[] = headings.map((h) => ({
        id: h.id,
        text: h.textContent || '(无标题)',
        level: Number(h.tagName.slice(1)),
        hasChildren: false,
      }));
      markTree(next); // 标记可折叠父项（v2-M2 子树折叠用，O(n) 单遍栈）
      itemsRef.current = next;
      observer.disconnect();
      if (cfg.highlightOnScroll) headings.forEach(heading => observer.observe(heading));

      // 签名短路：仅在标题集合（层级/id/文本）变化时才 setItems，避免无谓重渲染。
      // React 的 keyed diff 会进一步把 DOM patch 降到最小；此处短路是「连 setState 都省」。
      // hasChildren 由 level 序列唯一决定，签名含 level 即已覆盖，无需单独入签。
      const sig = next.map((it) => `${it.level}:${it.id}:${it.text}`).join('|');
      if (sig !== lastSig.current) {
        lastSig.current = sig;
        setItems(next);
      }

      resetFollow();
      scheduleVisible();
    };

    const mut = new MutationObserver((records) => {
      const onlyControls = records.every(({ target }) => {
        const el = target instanceof Element ? target : target.parentElement;
        return el?.closest('#mdtoc-sidebar, #mdtoc-fab, #mdtoc-searchbar');
      });
      if (!onlyControls) rebuild();
    });
    mut.observe(document.body, {
      childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['id'],
    });

    rebuild(); // 首次

    return () => {
      events.abort();
      resetFollow();
      if (visRaf) cancelAnimationFrame(visRaf);
      mut.disconnect();
      observer.disconnect();
    };
    // cfg 来自 useConfig（稳定引用）；列出具体字段让依赖精确。
  }, [cfg.enabled, cfg.minDepth, cfg.maxDepth, cfg.highlightOnScroll, beginReadingScroll]);

  // 点击跳转（= v1 bindClicks + suspendHighlightForScroll）。
  const jump = useCallback((id: string) => {
    const target = document.getElementById(id);
    if (!target) return;
    suspended.current = true;
    pendingFollow.current = null;
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    // 点击后立刻置 active（目标标题即当前），不等 observer 回调（更跟手）。
    activeRef.current = id;
    setActiveId(id);
  }, []);

  return { items, activeId, visibleIds: visibleIdsState, pendingFollow, beginReadingScroll, jump };
}
