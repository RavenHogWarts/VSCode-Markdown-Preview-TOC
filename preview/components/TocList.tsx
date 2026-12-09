// preview/components/TocList.tsx
// TOC 列表容器（<nav id="mdtoc-list">）。
//   - enabled=false：渲染空 nav（= v1 `if(!cfg.enabled) return`，骨架在、列表不填充）。
//   - 无标题：空状态提示（= v1 nav.mdtoc-empty「暂无可跳转的标题」）。
//   - 正文阅读滚动时将高亮项带入目录视区，恢复与刷新只更新高亮。
//
// v2-M2：折叠显隐在 render 期由 deriveHidden 纯函数推导，被隐藏项直接不渲染
// （React 下无需提案 03 §3.3 的 .mdtoc-hidden class + 命令式遍历；不渲染 = 同时
// 从视觉与无障碍树移除，语义一致且零 CSS）。折叠全收起且从未手动操作时，
// 列表尾部给「逐级展开」提示（03 §6.3）。

import { useLayoutEffect, useMemo, useRef } from 'react';
import type { StyleName, TocItem as TocItemModel } from '../types';
import { positionKey, readPosition, writePosition } from '../lib/scrollPosition';
import { cssEscape } from '../lib/dom';
import { ancestorIds, deriveHidden } from '../lib/tree';
import { TocItem } from './TocItem';
import { StarlightRail } from './StarlightRail';

interface TocListProps {
  items: TocItemModel[];
  activeId: string | null;
  pendingFollow: { current: string | null };
  /** 当前在视口内的标题 id 集合（Starlight 等变体用）。 */
  visibleIds?: ReadonlySet<string>;
  /** 当前风格：starlight 时额外渲染蛇形轨道线 SVG（StarlightRail）。 */
  styleName: StyleName;
  minDepth: number;
  enabled: boolean;
  filtering?: boolean;
  collapsedIds: ReadonlySet<string>;
  /** autoExpandDepth=0 且用户未操作过时，在列表尾部提示如何展开（03 §6.3）。 */
  showCollapseHint: boolean;
  onJump: (id: string) => void;
  onToggleNode: (id: string) => void;
}

export function TocList({
  items,
  activeId,
  pendingFollow,
  visibleIds,
  styleName,
  minDepth,
  enabled,
  filtering = false,
  collapsedIds,
  showCollapseHint,
  onJump,
  onToggleNode,
}: TocListProps) {
  const navRef = useRef<HTMLElement>(null);

  const restoreAfterLayout = useRef<(() => void) | null>(null);
  const key = positionKey('sidebar');
  const hasItems = enabled && items.length > 0;
  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav || !hasItems || !key) return;
    let pending = readPosition(key);
    const restore = () => {
      if (pending === undefined || document.hidden || !nav.clientHeight) return;
      const max = nav.scrollHeight - nav.clientHeight;
      const top = Math.min(pending, max);
      if (nav.scrollTop !== top) nav.scrollTop = top;
      // The restored body highlight can still be expanding a collapsed subtree.
      if (pending <= max) pending = undefined;
    };
    const save = () => {
      if (pending !== undefined || document.hidden || !nav.isConnected || !nav.clientHeight) return;
      writePosition(key, nav.scrollTop);
    };
    const useCurrentPosition = () => {
      if (pending === undefined) return;
      pending = undefined;
      save();
    };
    restoreAfterLayout.current = restore;
    const events = new AbortController();
    const options = { signal: events.signal, passive: true };
    for (const type of ['wheel', 'pointerdown', 'keydown', 'touchstart']) {
      window.addEventListener(type, useCurrentPosition, { ...options, capture: true });
    }
    nav.addEventListener('scroll', save, options);
    window.addEventListener('blur', save, options);
    document.addEventListener('visibilitychange', restore, options);
    return () => {
      events.abort();
      restoreAfterLayout.current = null;
    };
  }, [key, hasItems]);

  useLayoutEffect(() => {
    restoreAfterLayout.current?.();
  }, [key, hasItems, items, collapsedIds]);

  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav || document.hidden || !activeId || pendingFollow.current !== activeId) return;
    const el = nav.querySelector<HTMLElement>(`.mdtoc-item[data-target="${cssEscape(activeId)}"]`);
    if (!el) return; // 等待折叠的祖先展开
    pendingFollow.current = null;
    const row = el.getBoundingClientRect();
    const list = nav.getBoundingClientRect();
    if (row.top < list.top) nav.scrollTop += row.top - list.top;
    else if (row.bottom > list.bottom) nav.scrollTop += row.bottom - list.bottom;
  }, [activeId, collapsedIds, pendingFollow]);

  // active 项的祖先链：用于弱化高亮当前阅读路径（设计文档 §6.4）。
  // 注意：Hooks 必须放在所有早期 return 之前，以保证每次渲染调用顺序一致。
  const ancestorSet = useMemo(
    () => new Set(activeId ? ancestorIds(items, activeId) : []),
    [activeId, items]
  );

  if (!enabled) {
    return <nav id="mdtoc-list" ref={navRef} />;
  }

  if (items.length === 0) {
    return (
      <nav id="mdtoc-list" ref={navRef} className="mdtoc-empty" aria-labelledby="mdtoc-title-text">
        {filtering ? 'No matching headings' : '暂无可跳转的标题'}
      </nav>
    );
  }

  const hidden = deriveHidden(items, collapsedIds);
  const hiddenCount = hidden.reduce((n, h) => n + (h ? 1 : 0), 0);

  return (
    <nav id="mdtoc-list" ref={navRef} aria-labelledby="mdtoc-title-text">
      {styleName === 'starlight' && (
        <StarlightRail
          navRef={navRef}
          items={items}
          collapsedIds={collapsedIds}
          visibleIds={visibleIds ?? new Set()}
          activeId={activeId}
        />
      )}
      {items.map((it, i) =>
        hidden[i] ? null : (
          <TocItem
            key={it.id}
            item={it}
            active={it.id === activeId}
            ancestor={ancestorSet.has(it.id)}
            inView={visibleIds ? visibleIds.has(it.id) : it.id === activeId}
            minDepth={minDepth}
            collapsed={it.hasChildren && collapsedIds.has(it.id)}
            onJump={onJump}
            onToggle={filtering ? undefined : onToggleNode}
          />
        )
      )}
      {showCollapseHint && hiddenCount > 0 && (
        <div className="mdtoc-hint">
          共 {items.length} 个标题，点 ▸ 逐级展开
        </div>
      )}
    </nav>
  );
}
