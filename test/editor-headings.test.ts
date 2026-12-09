import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { DocumentSymbol } from 'vscode';
import { editorHeadings, sectionAt, visibleSectionIds } from '../src/editorHeadings';

function symbol(name: string, start: number, end: number, children: DocumentSymbol[] = []) {
  return { name, children, selectionRange: { start: { line: start } },
    range: { start: { line: start }, end: { line: end } } } as DocumentSymbol;
}

test('filtered parent starts a gap for both the cursor and visible sections', () => {
  const items = editorHeadings([
    symbol('# Part one', 1, 5, [symbol('## A', 2, 5)]),
    symbol('# Part two', 6, 12, [symbol('## B', 9, 12, [symbol('#### Hidden child', 10, 12)])]),
  ], 2, 3, () => '');
  assert.deepEqual([0, 2, 5, 6, 8, 9, 12].map(line => sectionAt(items, line)), [-1, 0, 0, -1, -1, 1, 1]);
  const [a, b] = items.map(item => item.id);
  assert.deepEqual(visibleSectionIds(items, 6, 8), []);
  assert.deepEqual(visibleSectionIds(items, 5, 7), [a]);
  assert.deepEqual(visibleSectionIds(items, 7, 10), [b]);
  assert.deepEqual(visibleSectionIds(items, 4, 12), [a, b]);
});

test('inserting or deleting a duplicate never transfers its jump or collapse identity', () => {
  const ids = (...bodies: string[]) => editorHeadings(bodies.map((_, i) =>
    symbol('## Example', i * 2, i * 2 + 1)), 2, 6, first => '## Example\n' + bodies[first / 2]).map(item => item.id);
  const before = ids('one', 'two');
  assert.deepEqual(ids('new', 'one', 'two').slice(1), before);
  const identical = ids('same', 'same');
  const extra = ids('same', 'same', 'same');
  assert.equal(new Set(extra).size, 3);
  assert.ok(identical.every(id => !extra.includes(id)));
  assert.ok(!identical.includes(ids('same')[0]));
});
