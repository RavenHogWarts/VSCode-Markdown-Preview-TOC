import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ChevronsDownUp, ChevronsUpDown, Search, X } from 'lucide-react';
import { TocList } from './components/TocList';
import { useCollapsedNodes } from './hooks/useCollapsedNodes';
import { filterHeadings } from './lib/tree';
import type { EditorUpdate } from './types';

declare function acquireVsCodeApi(): { postMessage(message: unknown): void };
const host = acquireVsCodeApi();
type Outline = Extract<EditorUpdate, { type: 'outline' }>;
const expanded = new Set<string>();

function DocumentOutline({ state }: { state: Outline }) {
  const [query, setQuery] = useState<string | null>(null);
  return <OutlineView key={state.config.autoExpandDepth} state={state} query={query} setQuery={setQuery} />;
}

function OutlineView({ state, query, setQuery }: {
  state: Outline; query: string | null; setQuery: (query: string | null) => void;
}) {
  const { items, config, highlight, resource, revision } = state;
  const results = useMemo(() => filterHeadings(items, query ?? ''), [items, query]);
  const searchButton = useRef<HTMLButtonElement>(null);
  const searchOpen = query !== null;
  const closeSearch = useCallback(() => {
    setQuery(null);
    searchButton.current?.focus();
  }, [setQuery]);
  useEffect(() => {
    if (!searchOpen) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault();
        closeSearch();
      }
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [searchOpen, closeSearch]);
  const { activeId } = highlight;
  const visibleIds = useMemo(() => new Set(highlight.visibleIds), [highlight]);
  const pendingFollow = useRef<string | null>(null);
  const forgetMissing = useCallback((id: string) => {
    // Both unique and duplicate editor IDs store the heading level in the second field.
    const level = Number(id.split(':', 2)[1]);
    return level >= config.minDepth && level <= config.maxDepth;
  }, [config.minDepth, config.maxDepth]);
  const { collapsedIds, isAuto, toggleNode, setAllNodes } = useCollapsedNodes(
    items, config.autoExpandDepth, activeId, 'editor:collapsed:' + resource, state.error ? undefined : forgetMissing);
  useLayoutEffect(() => {
    const name = 'mdtoc-style-' + config.style;
    document.body.classList.add(name);
    return () => document.body.classList.remove(name);
  }, [config.style]);
  // Set before TocList's layout effects, so a new active row can scroll into view.
  const lastActive = useRef<string | null>(null);
  if (lastActive.current !== activeId) {
    pendingFollow.current = activeId;
    lastActive.current = activeId;
  }

  if (!resource || state.error) return <p className="mdtoc-empty">{state.error ?? 'Open a Markdown editor to see its headings.'}</p>;
  return <>
    <header id="mdtoc-header">
      <span id="mdtoc-title-text" hidden={searchOpen}>Headings</span>
      {searchOpen && <input className="mdtoc-searchbar-input" aria-label="Filter headings" aria-controls="mdtoc-list"
        placeholder="Filter headings…" autoFocus value={query} onChange={event => setQuery(event.target.value)} />}
      <div className="mdtoc-toolbar">
        <button ref={searchButton} className="mdtoc-tbtn" aria-label={searchOpen ? 'Close search' : 'Search headings'}
          title={searchOpen ? 'Close search' : 'Search headings'} aria-expanded={searchOpen}
          onClick={() => searchOpen ? closeSearch() : setQuery('')}>
          {searchOpen ? <X size={14} /> : <Search size={14} />}
        </button>
        {!searchOpen && <>
          <button className="mdtoc-tbtn" aria-label="Expand all" title="Expand all" onClick={() => setAllNodes(false)}><ChevronsUpDown size={14} /></button>
          <button className="mdtoc-tbtn" aria-label="Collapse all" title="Collapse all" onClick={() => setAllNodes(true)}><ChevronsDownUp size={14} /></button>
        </>}
      </div>
    </header>
    <TocList items={results ?? items} activeId={activeId} pendingFollow={pendingFollow} visibleIds={visibleIds}
      styleName={config.style} minDepth={config.minDepth} enabled filtering={results !== null} collapsedIds={results ? expanded : collapsedIds}
      showCollapseHint={isAuto && config.autoExpandDepth === 0}
      onJump={id => host.postMessage({ type: 'jump', revision, id })} onToggleNode={toggleNode} />
  </>;
}

function App() {
  const [state, setState] = useState<Outline>();
  useEffect(() => {
    function receive(event: MessageEvent<EditorUpdate>) {
      const msg = event.data;
      if (msg.type === 'outline') {
        setState(prev => {
          // Line positions can change while the displayed tree is identical.
          // Keep the user's manual collapse of the active branch during typing.
          const sameTree = prev && prev.resource === msg.resource && prev.items.length === msg.items.length &&
            prev.items.every((old, index) => old.id === msg.items[index].id);
          return sameTree ? { ...msg, items: prev.items } : msg;
        });
      }
      if (msg.type === 'highlight') setState(prev => prev?.revision === msg.revision ? { ...prev, highlight: msg.highlight } : prev);
    }
    window.addEventListener('message', receive);
    host.postMessage({ type: 'ready' });
    return () => window.removeEventListener('message', receive);
  }, []);
  return state && <DocumentOutline key={state.resource} state={state} />;
}

createRoot(document.getElementById('mdtoc-sidebar')!).render(<App />);
