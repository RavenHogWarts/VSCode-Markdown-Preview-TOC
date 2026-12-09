import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { filterHeadings } from '../preview/lib/tree';
import type { TocItem } from '../preview/types';

const headings = [
  [2, 'Setup'], [4, 'Device Settings'], [5, '设备管理'], [4, 'Device  Status'],
  [2, 'Archive'], [3, 'Device Settings'], [4, 'Details'],
].map(([level, text], index) => ({
  id: String(index), text: String(text), level: Number(level), hasChildren: false,
})) satisfies TocItem[];

const ids = (query: string) => filterHeadings(headings, query)?.map(item => Number(item.id));

test('heading filter trims the query and preserves internal spaces and character order', () => {
  assert.deepEqual(ids(' ICE SET '), [0, 1, 4, 5]);
  assert.deepEqual(ids('ice  set'), []);
  assert.deepEqual(ids('dset'), []);
  assert.deepEqual(ids('设备'), [0, 1, 2]);
  assert.deepEqual(ids('ice  sta'), [0, 3]);
  assert.equal(filterHeadings(headings, ' \t '), null);
});

test('heading filter retains original items, ancestors and order, omitting unrelated descendants', () => {
  assert.deepEqual(ids('device'), [0, 1, 3, 4, 5]);
  assert.deepEqual(ids('setup'), [0]);
  const results = filterHeadings(headings, 'settings')!;
  assert.equal(results[1], headings[1]);
  assert.equal(results[3], headings[5]);
  assert.deepEqual(filterHeadings([], 'query'), []);
});
