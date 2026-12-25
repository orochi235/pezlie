import type { Facts } from './derive';
import type { Item } from './schema';
import { corpusOf, unpatched, type ItemStore } from './store';

export interface SheetManifest {
  level: number;
  gutter: number;
  pitch: number;
  cols: number;
  rows: number;
  count: number;
  size: number;
  baked: Record<string, string>;
  /** Names the items the sheet was baked for and their order, as `corpusOf`
   *  does. A cell is a place in that order, so over another corpus the sheet
   *  is refused. Absent on a sheet baked before `bakery` wrote it, which is
   *  taken to be for the items the feed first sent. */
  corpus?: string;
  /** By index, the item each cell the wall has redrawn since now shows. */
  redrawn?: Record<number, string>;
  /** Stamped by the server from the atlas image's mtime, so a rewritten sheet
   *  is not served from cache against a fresh manifest. Absent on a manifest
   *  read straight off disk. */
  version?: string;
}

/** Whether two sheets put every cell in the same place, and the same items in
 *  them as far as both say, so a pixel of one answers for the same pixel of
 *  the other. */
export function sameLayout(a: SheetManifest, b: SheetManifest): boolean {
  return a.level === b.level && a.gutter === b.gutter && a.pitch === b.pitch
    && a.cols === b.cols && a.rows === b.rows && a.count === b.count && a.size === b.size
    && (a.corpus === undefined || b.corpus === undefined || a.corpus === b.corpus);
}

export interface SourceBox { sx: number; sy: number; sw: number; sh: number }

export function sourceBox(m: SheetManifest, index: number): SourceBox | null {
  if (index < 0 || index >= m.cols * m.rows) return null;
  return {
    sx: (index % m.cols) * m.pitch + m.gutter,
    sy: Math.floor(index / m.cols) * m.pitch + m.gutter,
    sw: m.level,
    sh: m.level,
  };
}

/** Which of a store's rows a sheet's cells are for. `patched` is every row but
 *  those where a poll has since put another item: their cells still show the
 *  one before. */
type Fit = 'all' | 'patched' | 'none';

function fitOf<T extends Item>(m: SheetManifest, store: ItemStore<T>): Fit {
  const first = unpatched(store);
  if (m.corpus === undefined || corpusOf(first, m.count) === m.corpus) {
    return first === store ? 'all' : 'patched';
  }
  // Baked since the poll, from the corpus as the poll left it.
  return first !== store && corpusOf(store, m.count) === m.corpus ? 'all' : 'none';
}

/** Whether a sheet was baked for these items in this order. One that was not
 *  has some other item's picture in every cell, so none of it is drawn. Items
 *  added past the sheet's last cell do not put it out: they have no tile yet. */
export function sheetFits<T extends Item>(m: SheetManifest, store: ItemStore<T>): boolean {
  return fitOf(m, store) !== 'none';
}

/** Whether the sheet holds a tile for this item at all.
 *
 *  This, and not `isStale`, is what decides whether a sprite is drawn: a
 *  stale picture is worth drawing and an empty box never is. Gating the draw
 *  on freshness let one re-encode turn the whole wall into blank squares,
 *  silently, because every tile was "stale" and nothing said so. */
export function hasTile(m: SheetManifest,
                        item: { id: string }): boolean {
  return m.baked[item.id] !== undefined;
}

/** Whether a row's cell on the sheet holds a picture of its item, remembered
 *  per manifest the first time each row asks: reading a row's id off a column
 *  store is the costly part, and doing it for every row up front stalls a
 *  million-row wall. */
export function bakedAt<T extends Item>(facts: Facts<T>, m: SheetManifest, row: number): boolean {
  const { store } = facts;
  let held = facts.cache.baked.get(m);
  if (!held) facts.cache.baked.set(m, held = { fit: fitOf(m, store), rows: new Uint8Array(store.length) });
  const { fit, rows } = held;
  if (rows[row] === 0) {
    const id = store.id(row);
    const index = store.index(row);
    const shown = m.baked[id] !== undefined && (m.redrawn?.[index] === id
      || (index < m.count && (fit === 'all' || (fit === 'patched' && unpatched(store).id(row) === id))));
    rows[row] = shown ? 2 : 1;
  }
  return rows[row] === 2;
}

/** Whether the sheet's picture of this item is behind the store's.
 *
 *  An item with no picture yet (`sha` null) is not stale -- it is a
 *  placeholder, which is the common case on a wall still being filled.
 *
 *  Use this to decide whether to FETCH a fresher tile, never whether to draw
 *  one. */
export function isStale(m: SheetManifest,
                        item: { id: string; sha: string | null }): boolean {
  if (item.sha === null) return false;
  return m.baked[item.id] !== item.sha;
}

/** How many of `items` the sheet's picture is behind on.
 *
 *  Every item going stale at once is a bake that did not finish or a
 *  re-encode that changed every sha. It is worth saying out loud: the wall
 *  itself cannot tell the difference between that and a set with no pictures. */
export function staleCount(m: SheetManifest,
                           items: readonly { id: string; sha: string | null }[]):
                           { stale: number; missing: number; total: number } {
  return staleCountOf(m, items.length, (i) => items[i]!);
}

/** `staleCount` over `count` items read one at a time. */
export function staleCountOf(m: SheetManifest, count: number,
                             at: (i: number) => { id: string; sha: string | null }):
                             { stale: number; missing: number; total: number } {
  let stale = 0;
  let missing = 0;
  for (let i = 0; i < count; i++) {
    const item = at(i);
    // An item with no picture has nothing to bake, so no tile is not missing.
    if (!hasTile(m, item)) { if (item.sha !== null) missing++; }
    else if (isStale(m, item)) stale++;
  }
  return { stale, missing, total: count };
}

/** A sheet as the painters draw it: the fetched atlas, or a filtered copy. */
export type SheetImage = HTMLImageElement | HTMLCanvasElement | ImageBitmap;
