import { describe, expect, it } from 'vitest';
import { compile } from '../src/cel';
import { derive } from '../src/derive';
import { corpusOf, storeFromItems } from '../src/store';
import { bakedAt, isStale, sameLayout, sheetFits, sourceBox, staleCount, type SheetManifest } from '../src/sheet';
import { SPEC, thing } from './fixture';

const manifest: SheetManifest = {
  level: 32, gutter: 2, pitch: 36, cols: 2, rows: 2, count: 4, size: 72,
  baked: { a: 'sha-a', b: 'sha-b' },
};

it('finds a cell row-major inside its gutter', () => {
  expect(sourceBox(manifest, 0)).toEqual({ sx: 2, sy: 2, sw: 32, sh: 32 });
  expect(sourceBox(manifest, 1)).toEqual({ sx: 38, sy: 2, sw: 32, sh: 32 });
  expect(sourceBox(manifest, 2)).toEqual({ sx: 2, sy: 38, sw: 32, sh: 32 });
});

it('has no box for an index outside the sheet', () => {
  expect(sourceBox(manifest, 4)).toBeNull();
  expect(sourceBox(manifest, -1)).toBeNull();
});

it('calls an item stale when the store has moved past the bake', () => {
  expect(isStale(manifest, { id: 'a', sha: 'sha-a' })).toBe(false);
  expect(isStale(manifest, { id: 'a', sha: 'sha-new' })).toBe(true);
  expect(isStale(manifest, { id: 'c', sha: 'sha-c' })).toBe(true);
});

it('counts a tile missing only for an item that has a picture to bake', () => {
  const items = [
    { id: 'a', sha: 'sha-a' },
    { id: 'b', sha: 'sha-newer' },
    { id: 'c', sha: 'sha-c' },
    { id: 'd', sha: null },
  ];
  expect(staleCount(manifest, items)).toEqual({ stale: 1, missing: 1, total: 4 });
});

it('does not call an item with no picture stale', () => {
  expect(isStale(manifest, { id: 'c', sha: null })).toBe(false);
});

describe('sameLayout', () => {
  const m = { level: 32, gutter: 2, pitch: 36, cols: 10, rows: 10, count: 100, size: 360, baked: {} };
  it('holds for two sheets of one geometry whatever they baked', () => {
    expect(sameLayout(m, { ...m, baked: { a: 'x' }, version: 'v2' })).toBe(true);
  });
  it('fails when a cell would land elsewhere', () => {
    expect(sameLayout(m, { ...m, count: 101 })).toBe(false);
    expect(sameLayout(m, { ...m, cols: 9 })).toBe(false);
  });
  it('fails for two sheets that say they are of different corpora', () => {
    expect(sameLayout({ ...m, corpus: 'x' }, { ...m, corpus: 'y' })).toBe(false);
    expect(sameLayout({ ...m, corpus: 'x' }, m)).toBe(true);
  });
});

describe('bakedAt', () => {
  it('answers per manifest, so a new sheet is read afresh', () => {
    const facts = derive(compile(SPEC), [thing('a', 0), thing('b', 1)]);
    const first = { ...manifest, baked: { a: 'sha-a' } };
    expect([bakedAt(facts, first, 0), bakedAt(facts, first, 1)]).toEqual([true, false]);
    expect(bakedAt(facts, first, 1)).toBe(false);
    const next = { ...manifest, baked: { a: 'sha-a', b: 'sha-b' } };
    expect([bakedAt(facts, next, 0), bakedAt(facts, next, 1)]).toEqual([true, true]);
  });
});

describe('a sheet and the corpus over it', () => {
  const abcd = ['a', 'b', 'c', 'd'].map((id, i) => thing(id, i));
  const baked = (over = abcd, extra: Partial<SheetManifest> = {}): SheetManifest => ({
    ...manifest, cols: 3, rows: 3, count: over.length, corpus: corpusOf(storeFromItems(over))!,
    baked: Object.fromEntries(over.map((t) => [t.id, t.sha!])), ...extra,
  });
  const store = storeFromItems(abcd);
  const drawn = (m: SheetManifest, over = store) => {
    const facts = derive(compile(SPEC), over);
    return Array.from({ length: over.length }, (_, row) => (bakedAt(facts, m, row) ? over.id(row) : '-')).join('');
  };

  it('draws every item it was baked for', () => {
    expect(drawn(baked())).toBe('abcd');
    expect(sheetFits(baked(), store)).toBe(true);
  });

  it('draws nothing over the same items in another order, or over others', () => {
    const swapped = storeFromItems([thing('b', 0), thing('a', 1), thing('c', 2), thing('d', 3)]);
    expect(drawn(baked(), swapped)).toBe('----');
    expect(sheetFits(baked(), swapped)).toBe(false);
    expect(drawn(baked(), storeFromItems(abcd.slice(1).map((t, index) => ({ ...t, index }))))).toBe('---');
  });

  it('still draws once items are added after its last', () => {
    const longer = storeFromItems([...abcd, thing('e', 4)]);
    expect(drawn(baked(), longer)).toBe('abcd-');
    // Baked, but not yet on a sheet: its cell is empty.
    expect(drawn(baked(abcd, { baked: { ...baked().baked, e: 'sha-e' } }), longer)).toBe('abcd-');
  });

  it('leaves out only the cells a poll gave to another item, until they are redrawn', () => {
    const { store: polled } = store.patch([thing('c', 1), thing('b', 2)]);
    expect(drawn(baked(), polled)).toBe('a--d');
    expect(drawn({ ...baked(), redrawn: { 1: 'c' } }, polled)).toBe('ac-d');
    expect(sheetFits(baked(), polled)).toBe(true);
    // Baked again since the poll, from the order as it now stands.
    expect(drawn(baked([thing('a', 0), thing('c', 1), thing('b', 2), thing('d', 3)]), polled)).toBe('acbd');
  });

  it('is taken to be for the items the feed first sent when it does not say', () => {
    const { corpus: _, ...old } = baked();
    expect(drawn(old)).toBe('abcd');
    expect(drawn(old, store.patch([thing('c', 1), thing('b', 2)]).store)).toBe('a--d');
  });
});
