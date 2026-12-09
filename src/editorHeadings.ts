import { createHash } from 'node:crypto';
import type { DocumentSymbol, SymbolInformation } from 'vscode';
import { markTree } from '../preview/lib/tree';
import type { TocItem } from '../preview/types';

export interface EditorHeading extends TocItem {
  line: number;
  endLine: number;
}

// Markdown's symbol provider includes the real heading level in the symbol
// name, even for Setext headings and skipped levels.
export function editorHeadings(symbols: readonly (DocumentSymbol | SymbolInformation)[],
  min: number, max: number, sectionText: (first: number, last: number) => string): EditorHeading[] {
  const lines = new Map<number, EditorHeading>();
  function visit(symbol: DocumentSymbol | SymbolInformation) {
    const match = /^(#{1,6})(?:\s+(.*)|$)/u.exec(symbol.name);
    if (match && match[1].length >= min && match[1].length <= max) {
      const level = match[1].length;
      const range = 'range' in symbol ? symbol.range : symbol.location.range;
      const line = 'selectionRange' in symbol ? symbol.selectionRange.start.line : range.start.line;
      lines.set(line, { id: '', text: match[2] || '(Untitled heading)', level, line, endLine: range.end.line, hasChildren: false });
    }
    if ('children' in symbol) symbol.children.forEach(visit);
  }
  symbols.forEach(visit);
  const items = [...lines.values()].sort((a, b) => a.line - b.line);
  const totals = new Map<string, number>();
  for (const item of items) {
    item.id = item.level + ':' + item.text;
    totals.set(item.id, (totals.get(item.id) ?? 0) + 1);
  }
  // Distinct same-name sections keep their identity when a sibling is inserted.
  // For byte-identical copies, invalidate the ordinal if the copy count changes.
  const copies = new Map<string, EditorHeading[]>();
  for (const item of items) {
    if (totals.get(item.id) === 1) {
      item.id = '0:' + item.id;
      continue;
    }
    const digest = createHash('sha256').update(sectionText(item.line, item.endLine)).digest('hex');
    const key = 'dup:' + item.id + ':' + digest;
    const group = copies.get(key);
    if (group) group.push(item);
    else copies.set(key, [item]);
  }
  for (const [key, group] of copies) {
    group.forEach((item, index) => { item.id = `${key}:${group.length}:${index}`; });
  }
  markTree(items);
  return items;
}

function headingAtOrBefore(items: readonly EditorHeading[], line: number) {
  let low = 0, high = items.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (items[mid].line <= line) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}

export function sectionAt(items: readonly EditorHeading[], line: number) {
  const i = headingAtOrBefore(items, line);
  return i >= 0 && line <= items[i].endLine ? i : -1;
}

/** Include the section covering the first line and headings entering the viewport. */
export function visibleSectionIds(items: readonly EditorHeading[], first: number, last: number) {
  const ids: string[] = [];
  for (let i = Math.max(0, headingAtOrBefore(items, first)); i < items.length && items[i].line <= last; i++) {
    if (items[i].endLine >= first) ids.push(items[i].id);
  }
  return ids;
}
