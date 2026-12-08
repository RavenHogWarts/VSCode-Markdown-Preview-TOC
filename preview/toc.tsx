// preview/toc.tsx
// 预览脚本入口（React）。运行在预览 webview（浏览器环境，无 acquireVsCodeApi、无 vscode），
// 构建为 media/toc.js（IIFE）经 markdown.previewScripts 注入。
//
// 架构：React「岛屿」模型（见 dev/260804/05-react-migration.md §5）——
//   React 只接管注入的 #mdtoc-sidebar 这一个 widget；正文 h1-h6 由 VSCode 渲染，
//   useToc 用 observer 从外部 DOM 采集标题/高亮，React 只负责画侧栏。
//
// v2-M1（dev/260804/01 + 06 §4）：双层状态模型落地——
//   position / collapsed 的真相源从「cfg 直写 body class」迁为 useOverrideState
//   （localStorage 即时层 > <meta> 配置默认层），body class 降级为派生副作用。
//   工具栏（Toolbar）承载左右切换 / 整栏折叠 / 全部展开收起 / 回到顶部。
// v2-M2（dev/260804/03 + 06 §5）：子树折叠——useCollapsedNodes 管理折叠集
//   （autoExpandDepth 在此激活）+ active 祖先链手风琴跟随，显隐由 TocList 纯函数推导；
//   工具栏「全部展开/收起」从 M1 的哨兵 no-op 接上真实现。

import { useCallback, useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createPortal, flushSync } from 'react-dom';

import { trackBodyPosition } from './lib/scrollPosition';
import { useConfig } from './hooks/useConfig';
import { useMediaQuery } from './hooks/useMediaQuery';
import { useOverrideState, type OverrideCodec } from './hooks/useOverrideState';
import { useCollapsedNodes } from './hooks/useCollapsedNodes';
import { useToc } from './hooks/useToc';
import { useSearch } from './hooks/useSearch';
import { STYLE_NAMES, type StyleName } from './types';
import { ResizeHandle } from './components/ResizeHandle';
import { Header } from './components/Header';
import { Toolbar } from './components/Toolbar';
import { TocList } from './components/TocList';
import { Fab } from './components/Fab';
import { SearchBar } from './components/SearchBar';

interface WindowWithMdtoc extends Window {
  __mdtoc_cleanup__?: () => void;
}

const NARROW_QUERY = '(max-width: 720px)';

// 工具栏在此宽度以下进入紧凑模式（隐藏文字标题）。与 toc.css 的 @container 断点一致。
const COMPACT_WIDTH = 220;

// codec 必须模块级（引用稳定），见 useOverrideState 头注释。
// 键名/取值约定见 dev/260804/01 §3.1。
const WIDTH_CODEC: OverrideCodec<number> = {
  parse: raw => {
    const value = Number(raw);
    return Number.isFinite(value) && value >= 180 && value <= 480 ? value : null;
  },
  serialize: String,
};
const POSITION_CODEC: OverrideCodec<'left' | 'right'> = {
  parse: (raw) => (raw === 'left' || raw === 'right' ? raw : null),
  serialize: (v) => v,
};
const COLLAPSED_CODEC: OverrideCodec<boolean> = {
  parse: (raw) => (raw === '1' ? true : raw === '0' ? false : null),
  serialize: (v) => (v ? '1' : '0'),
};
const STYLE_CODEC: OverrideCodec<StyleName> = {
  parse: (raw) => (STYLE_NAMES.includes(raw as StyleName) ? (raw as StyleName) : null),
  serialize: (v) => v,
};

function App({ fabHost, searchHost }: { fabHost: HTMLElement; searchHost: HTMLElement }) {
  const cfg = useConfig();
  const narrow = useMediaQuery(NARROW_QUERY);
  const { items, activeId, visibleIds, pendingFollow, beginReadingScroll, jump } = useToc(cfg);

  // 页内搜索（v2-M4）：原生预览无 find-in-page，Ctrl/Cmd+F 唤起自实现搜索栏。
  // 与 TOC 功能正交（markdownToc.enabled=false 时也可用），高亮走 CSS Custom Highlight。
  const search = useSearch(beginReadingScroll);

  // 子树折叠（M2）：折叠集三态管理 + autoExpandDepth 激活 + 手风琴跟随——
  // activeId 的祖先链作为会话 overlay 从折叠集减除：全部折叠时滚动正文，
  // 只展开当前在读的子树，active 移走后自动回收（详见 useCollapsedNodes 头注释）。
  const { collapsedIds, isAuto, toggleNode, setAllNodes } = useCollapsedNodes(
    items,
    cfg.autoExpandDepth,
    activeId
  );

  // 双层状态：localStorage（工具栏即时层）> cfg（配置默认层）。
  // setter 同步写 localStorage（跨刷新记忆），body class 在下方 effect 派生。
  const [position, setPosition] = useOverrideState<'left' | 'right'>(
    'position',
    cfg.position,
    POSITION_CODEC
  );
  const [wideCollapsed, setWideCollapsed] = useOverrideState<boolean>(
    'collapsed',
    cfg.defaultCollapsed,
    COLLAPSED_CODEC
  );
  // 风格（M3）：base 来自 meta 配置，但 settings.json 可写任意字符串，先校验兜底。
  const [style, setStyle] = useOverrideState<StyleName>(
    'style',
    STYLE_NAMES.includes(cfg.style) ? cfg.style : 'indented',
    STYLE_CODEC
  );

  const [drawerOpen, setDrawerOpen] = useState(false);
  const collapsed = narrow ? !drawerOpen : wideCollapsed;
  useLayoutEffect(() => {
    if (!narrow) setDrawerOpen(false);
  }, [narrow]);
  const baseWidth = Number.isFinite(cfg.width) ? Math.max(180, Math.min(480, cfg.width)) : 260;
  const [width, setWidth] = useOverrideState('width', baseWidth, WIDTH_CODEC);
  useLayoutEffect(() => {
    document.body.style.setProperty('--mdtoc-preferred-width', width + 'px');
  }, [width]);
  useLayoutEffect(() => {
    document.body.classList.toggle('mdtoc-right', position === 'right');
  }, [position]);
  useLayoutEffect(() => {
    document.body.classList.toggle('mdtoc-collapsed', collapsed);
  }, [collapsed]);
  // TOC 禁用态（enabled=false）：隐藏整个侧栏壳 + FAB、正文不再让位（CSS §11）。
  // 此前 meta 注入失效时该态不可达；修复后必须真正隐藏，否则剩标题+工具栏的空壳。
  useLayoutEffect(() => {
    document.body.classList.toggle('mdtoc-disabled', !cfg.enabled);
  }, [cfg.enabled]);
  // 风格 class：互斥切换（body.mdtoc-style-<name>），CSS 变体规则据此生效（02 §3.1）。
  useLayoutEffect(() => {
    for (const s of STYLE_NAMES) {
      document.body.classList.toggle(`mdtoc-style-${s}`, s === style);
    }
  }, [style]);

  // 窄屏响应式：matchMedia → body class（与 CSS @media(max-width:720px) 配合，= v1 applyNarrow）。
  useLayoutEffect(() => {
    document.body.classList.toggle('mdtoc-narrow', narrow);
  }, [narrow]);

  // 窄 sidebar（如用户设 sidebarWidth: 180）下标题+按钮挤不下 → .mdtoc-compact 隐藏标题。
  // 主方案是 CSS container query（toc.css §2.5）；这里用 ResizeObserver 作 JS 兜底，
  // 两者规则镜像，不支持 @container 的老 webview 也能降级（dev/260804/01 §9.1）。
  useLayoutEffect(() => {
    const sidebar = document.getElementById('mdtoc-sidebar');
    if (!sidebar || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      sidebar.classList.toggle('mdtoc-compact', sidebar.clientWidth <= COMPACT_WIDTH);
    });
    ro.observe(sidebar);
    return () => ro.disconnect();
  }, []);

  // 折叠交互：标题/工具栏切换（经 setCollapsed 持久化）；FAB 展开。
  const changeCollapsed = (next: boolean) => {
    document.body.classList.add('mdtoc-layout-interactive');
    if (narrow) setDrawerOpen(!next);
    else setWideCollapsed(next);
  };
  const changePosition = (next: 'left' | 'right') => {
    document.body.classList.add('mdtoc-layout-interactive');
    setPosition(next);
  };
  const toggleCollapsed = () => changeCollapsed(!collapsed);
  const expand = () => changeCollapsed(false);

  const backToTop = useCallback(() => {
    beginReadingScroll();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [beginReadingScroll]);

  // 风格循环切换（02 §3.2：单按钮循环省横向空间，4 按钮在窄 sidebar 挤不下）。
  const cycleStyle = () => {
    setStyle(STYLE_NAMES[(STYLE_NAMES.indexOf(style) + 1) % STYLE_NAMES.length]);
  };

  return (
    <>
      {cfg.enabled && !collapsed && (
        <ResizeHandle key={position} position={position} width={width} onCommit={setWidth} />
      )}
      <Header onToggle={toggleCollapsed}>
        <Toolbar
          position={position}
          collapsed={collapsed}
          styleName={style}
          onPosition={changePosition}
          onToggleCollapsed={toggleCollapsed}
          onSetAllNodes={setAllNodes}
          onBackToTop={backToTop}
          onCycleStyle={cycleStyle}
          onOpenSearch={search.openSearch}
        />
      </Header>
      <TocList
        items={items}
        activeId={activeId}
        pendingFollow={pendingFollow}
        visibleIds={visibleIds}
        styleName={style}
        minDepth={cfg.minDepth}
        enabled={cfg.enabled}
        collapsedIds={collapsedIds}
        // 空态提示仅在「配置全收起且用户从未手动操作」时出现（03 §6.3）。
        showCollapseHint={isAuto && cfg.autoExpandDepth <= 0}
        onJump={jump}
        onToggleNode={toggleNode}
      />
      {/* FAB 是 body 下的独立浮层（折叠态才显示），用 portal 渲染进 #mdtoc-fab 容器 */}
      {createPortal(<Fab onExpand={expand} />, fabHost)}
      {/* 搜索栏同模式：打开态才挂载（挂载即聚焦，见 SearchBar），portal 进 #mdtoc-searchbar */}
      {search.open &&
        createPortal(
          <SearchBar
            query={search.query}
            matchCount={search.matchCount}
            activeIndex={search.activeIndex}
            onQuery={search.setQuery}
            onNext={search.next}
            onPrev={search.prev}
            onClose={search.closeSearch}
          />,
          searchHost
        )}
    </>
  );
}

// ---- 幂等挂载 ----
// VSCode 内容变更（日常编辑 md）由 useToc 内部的 MutationObserver 处理，**不重跑本脚本**。
// 本脚本重跑仅发生在预览刷新/重开（如改配置触发 markdown.preview.refresh）时，window 可能保留。
// 策略：每次重跑先 cleanup（unmount 旧 root + 移除旧 DOM）再全新挂载 —— 与 v1 init 的
// 「先 remove 再重建」等价，保证读到最新配置、无重复挂载、无 observer 泄漏。
// （日常编辑不走这里，故刷新时的一次性重建不影响输入流畅度。）
function mount() {
  const w = window as unknown as WindowWithMdtoc;
  w.__mdtoc_cleanup__?.();

  // 防御性清理：即便上一轮未设 cleanup，也不残留重复节点（= v1 的 `?.remove()`）。
  document.getElementById('mdtoc-sidebar')?.remove();
  document.getElementById('mdtoc-fab')?.remove();
  document.getElementById('mdtoc-searchbar')?.remove();

  const sidebar = document.createElement('aside');
  sidebar.id = 'mdtoc-sidebar';
  sidebar.setAttribute('aria-label', 'Table of contents');
  document.body.prepend(sidebar);

  const fab = document.createElement('div');
  fab.id = 'mdtoc-fab';
  document.body.appendChild(fab);

  const searchbar = document.createElement('div');
  searchbar.id = 'mdtoc-searchbar';
  document.body.appendChild(searchbar);

  const root = createRoot(sidebar);
  // 原生预览会按正文高度恢复滚动比例。先同步确定边栏宽度和折叠状态。
  flushSync(() => root.render(<App fabHost={fab} searchHost={searchbar} />));

  const stopTracking = document.body.classList.contains('mdtoc-disabled') ? undefined : trackBodyPosition();
  w.__mdtoc_cleanup__ = () => {
    stopTracking?.();
    try {
      root.unmount(); // React 卸载 → 各 hook 的 useEffect cleanup 断开 observer/监听
    } catch {
      /* 已卸载则忽略 */
    }
    document.body.classList.remove('mdtoc-layout-interactive');
    sidebar.remove();
    fab.remove();
    searchbar.remove();
  };
}

// previewScripts 异步加载，可能早于原生脚本插入正文和配置 meta。
if (document.getElementById('vscode-markdown-preview-data') && !document.querySelector('.markdown-body')) {
  const content = new MutationObserver(() => {
    if (!document.querySelector('.markdown-body')) return;
    content.disconnect();
    mount();
  });
  content.observe(document.body, { childList: true });
} else {
  mount();
}
