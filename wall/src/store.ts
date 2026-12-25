import { DataType, Precision, type Data, type Table, type Utf8, type Vector } from 'apache-arrow';
import type { Item } from './schema';

/** A row's code where the item has no such field at all, as opposed to null. */
export const ABSENT = -1;

/** One field over every row: a code per row into `values`. Rows with equal
 *  values share a code, which is what lets `derive` evaluate an expression
 *  once per distinct value rather than once per row. */
export interface Column {
  codes: Int32Array;
  values: readonly unknown[];
}

/** A corpus as columns. Nothing here builds an object per item except `get`,
 *  which builds one on demand. */
export interface ItemStore<T extends Item> {
  readonly length: number;
  id(row: number): string;
  sha(row: number): string | null;
  index(row: number): number;
  get(row: number): T;
  column(field: string): Column;
  fields(): readonly string[];
  /** A store with each of `delta` replacing the row holding its index. The
   *  receiver is left as it was. */
  patch(delta: readonly T[]): { store: ItemStore<T>; changed: number[] };
}

/** A list or map's identity under CEL: by contents, and for a map regardless
 *  of key order. */
function canonical(v: unknown): string {
  // The common case, a list of scalars, skips the replacer: it runs per element on every row.
  if (Array.isArray(v) && v.every((x) => x === null || typeof x !== 'object')) return JSON.stringify(v);
  return JSON.stringify(v, (_, x: unknown) =>
    x !== null && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : x);
}

/** Values equal under CEL share a code. Scalars and lists or maps are coded
 *  apart, so no string can share a code with a list. */
class Coder {
  readonly values: unknown[] = [];
  readonly #scalars = new Map<unknown, number>();
  readonly #composites = new Map<string, number>();
  constructor(seed: readonly unknown[] = []) {
    for (const v of seed) this.code(v);
  }
  code(v: unknown): number {
    const composite = v !== null && typeof v === 'object';
    const codes: Map<unknown, number> = composite ? this.#composites : this.#scalars;
    const key = composite ? canonical(v) : v;
    let code = codes.get(key);
    if (code === undefined) {
      code = this.values.length;
      this.values.push(v);
      codes.set(key, code);
    }
    return code;
  }
}

function plain(v: unknown): unknown {
  if (typeof v === 'bigint') return Number(v);
  if (v !== null && typeof v === 'object' && typeof (v as Vector).toArray === 'function'
      && 'type' in (v as object)) {
    return Array.from((v as Vector).toArray() as ArrayLike<unknown>, plain);
  }
  return v;
}

function rowOfIndex<T extends Item>(store: ItemStore<T>): Int32Array {
  const out = new Int32Array(store.length).fill(-1);
  for (let row = 0; row < store.length; row++) {
    const index = store.index(row);
    if (index >= 0 && index < store.length) out[index] = row;
  }
  return out;
}

function patchStore<T extends Item>(base: ItemStore<T>, over: ReadonlyMap<number, T>,
                                    delta: readonly T[], rows: Int32Array):
                                    { store: ItemStore<T>; changed: number[] } {
  if (delta.length === 0) return { store: base, changed: [] };
  const next = new Map(over);
  const changed: number[] = [];
  for (const item of delta) {
    const row = rows[item.index];
    if (row === undefined || row < 0) continue;
    next.set(row, item);
    changed.push(row);
  }
  if (changed.length === 0) return { store: base, changed };
  return { store: new PatchedStore(base, next, rows), changed };
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

/** `crc`, a CRC-32 before its final flip, taken on over some bytes and then
 *  the zero byte that ends an id. */
function crcId(crc: number, bytes: Uint8Array, from: number, to: number): number {
  let c = crc;
  for (let i = from; i < to; i++) c = CRC_TABLE[(c ^ bytes[i]!) & 255]! ^ (c >>> 8);
  return CRC_TABLE[c & 255]! ^ (c >>> 8);
}

/** Taken once per store and count: a million ids is some 10 MB to read. */
const corpora = new WeakMap<object, Map<number, string | null>>();

/** Names a corpus's first `count` ids and the order their indices put them in,
 *  as `bakery` names the order a sheet was baked in: the CRC-32 of each id in
 *  turn, as UTF-8 ended by a zero byte, in hex. Null where the corpus is
 *  shorter than that. */
export function corpusOf<T extends Item>(store: ItemStore<T>, count = store.length): string | null {
  let held = corpora.get(store);
  if (!held) corpora.set(store, held = new Map());
  let name = held.get(count);
  if (name === undefined) held.set(count, name = nameCorpus(store, count));
  return name;
}

function nameCorpus<T extends Item>(store: ItemStore<T>, count: number): string | null {
  if (count > store.length) return null;
  if (store instanceof PatchedStore && !store.renamed()) return corpusOf(store.base, count);
  let crc = -1;
  if (store instanceof ArrowStore) crc = store.crcIds(count);
  else {
    const encoder = new TextEncoder();
    const rows = rowOfIndex(store);
    for (let index = 0; index < count; index++) {
      const bytes = encoder.encode(store.id(rows[index]!));
      crc = crcId(crc, bytes, 0, bytes.length);
    }
  }
  return (~crc >>> 0).toString(16).padStart(8, '0');
}

/** The store as its feed first sent it, under whatever `patch` has laid over. */
export function unpatched<T extends Item>(store: ItemStore<T>): ItemStore<T> {
  return store instanceof PatchedStore ? store.base : store;
}

class ItemsStore<T extends Item> implements ItemStore<T> {
  readonly length: number;
  readonly #columns = new Map<string, Column>();
  #fields: string[] | null = null;
  #rows: Int32Array | null = null;
  constructor(readonly items: readonly T[]) { this.length = items.length; }
  id(row: number) { return this.items[row]!.id; }
  sha(row: number) { return this.items[row]!.sha; }
  index(row: number) { return this.items[row]!.index; }
  get(row: number) { return this.items[row]!; }
  column(field: string): Column {
    let column = this.#columns.get(field);
    if (!column) {
      const coder = new Coder();
      const codes = new Int32Array(this.length);
      for (let row = 0; row < this.length; row++) {
        const item = this.items[row] as unknown as Record<string, unknown>;
        codes[row] = field in item ? coder.code(item[field]) : ABSENT;
      }
      column = { codes, values: coder.values };
      this.#columns.set(field, column);
    }
    return column;
  }
  fields() {
    if (!this.#fields) {
      const seen = new Set<string>();
      for (const item of this.items) for (const key of Object.keys(item)) seen.add(key);
      this.#fields = [...seen];
    }
    return this.#fields;
  }
  patch(delta: readonly T[]): { store: ItemStore<T>; changed: number[] } {
    this.#rows ??= rowOfIndex(this);
    return patchStore<T>(this, new Map(), delta, this.#rows);
  }
}

class PatchedStore<T extends Item> implements ItemStore<T> {
  readonly length: number;
  readonly #columns = new Map<string, Column>();
  constructor(readonly base: ItemStore<T>, readonly over: ReadonlyMap<number, T>,
              readonly rows: Int32Array) {
    this.length = base.length;
  }
  /** Whether a patch put a different item in some row. */
  renamed(): boolean {
    for (const [row, item] of this.over) if (item.id !== this.base.id(row)) return true;
    return false;
  }
  id(row: number) { return this.over.get(row)?.id ?? this.base.id(row); }
  sha(row: number) {
    const item = this.over.get(row);
    return item ? item.sha : this.base.sha(row);
  }
  index(row: number) { return this.over.get(row)?.index ?? this.base.index(row); }
  get(row: number) { return this.over.get(row) ?? this.base.get(row); }
  column(field: string): Column {
    let column = this.#columns.get(field);
    if (!column) {
      const under = this.base.column(field);
      const coder = new Coder(under.values);
      const codes = under.codes.slice();
      for (const [row, item] of this.over) {
        const record = item as unknown as Record<string, unknown>;
        codes[row] = field in record ? coder.code(record[field]) : ABSENT;
      }
      column = { codes, values: coder.values };
      this.#columns.set(field, column);
    }
    return column;
  }
  fields() {
    const seen = new Set(this.base.fields());
    for (const item of this.over.values()) for (const key of Object.keys(item)) seen.add(key);
    return [...seen];
  }
  patch(delta: readonly T[]) {
    return patchStore(this.base, this.over, delta, this.rows);
  }
}

/** A numeric column with no nulls whose every value exceeds the last, as
 *  plain numbers: each row is its own code, and a map over a million
 *  distinct numbers is the slow way to say so. */
function risingNumbers(chunks: readonly Data[]): number[] | null {
  let length = 0;
  for (const data of chunks) {
    const t = data.type;
    if (!(DataType.isInt(t) || (DataType.isFloat(t) && t.precision !== Precision.HALF))) return null;
    if (data.nullCount > 0) return null;
    length += data.length;
  }
  const out = new Array<number>(length);
  let row = 0;
  for (const data of chunks) {
    const values = data.values as ArrayLike<number | bigint>;
    for (let i = 0; i < data.length; i++, row++) {
      const v = Number(values[i]);
      if (row > 0 && !(v > out[row - 1]!)) return null;
      out[row] = v;
    }
  }
  return out;
}

/** A test of whether row `i` of `data` holds a value, made once per chunk, or
 *  null when every row does. Arrow's `nullCount` is a getter that re-checks
 *  the type each time, too slow to read once per row of a million. */
function validity(data: Data): ((i: number) => boolean) | null {
  const bitmap = data.nullCount > 0 ? data.nullBitmap : null;
  if (!bitmap) return null;
  const offset = data.offset;
  return (i) => {
    const bit = offset + i;
    return (bitmap[bit >> 3]! & (1 << (bit & 7))) !== 0;
  };
}

/** Rows over one table or several in order, as a feed split into parts
 *  arrives. Parts may differ in their dictionaries and index widths, which is
 *  why they are not joined into one Arrow table. */
class ArrowStore<T extends Item> implements ItemStore<T> {
  readonly length: number;
  readonly #columns = new Map<string, Column>();
  readonly #rows: Int32Array;
  readonly #parts: readonly Table[];
  readonly #starts: number[];
  readonly #fields: string[];
  constructor(parts: readonly Table[]) {
    this.#parts = parts;
    this.#fields = parts[0]?.schema.fields.map((f) => f.name) ?? ['id', 'index', 'sha'];
    this.#starts = [];
    let total = 0;
    for (const part of parts) {
      for (const name of ['id', 'index', 'sha']) {
        if (!part.getChild(name)) throw new Error(`an item table needs an ${name} column`);
      }
      this.#starts.push(total);
      total += part.numRows;
    }
    this.length = total;
    // A row's position is its index: the feed writer sorts by it.
    this.#rows = new Int32Array(total);
    let row = 0;
    for (const data of this.#chunks('index')) {
      const values = data.values as ArrayLike<number | bigint>;
      for (let i = 0; i < data.length; i++, row++) {
        const index = Number(values[i]);
        if (index !== row) throw new Error(`row ${row} has index ${index}; a feed is in index order`);
        this.#rows[row] = row;
      }
    }
  }
  #chunks(field: string): Data[] {
    return this.#parts.flatMap((part) => part.getChild(field)?.data ?? []);
  }
  /** Which part holds `row`, and where in it. */
  #locate(row: number): [Table, number] {
    let lo = 0;
    let hi = this.#starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.#starts[mid]! <= row) lo = mid; else hi = mid - 1;
    }
    return [this.#parts[lo]!, row - this.#starts[lo]!];
  }
  #read(field: string, row: number): unknown {
    const [part, local] = this.#locate(row);
    return part.getChild(field)?.get(local);
  }
  /** `crcId` over the first `count` ids, read off the feed's own bytes: a
   *  string per row is the slow way through Arrow. */
  crcIds(count: number): number {
    let crc = -1;
    let row = 0;
    for (const data of this.#chunks('id')) {
      const n = Math.min(data.length, count - row);
      if (DataType.isUtf8(data.type)) {
        const { valueOffsets, values } = data as Data<Utf8>;
        for (let i = 0; i < n; i++) crc = crcId(crc, values, valueOffsets[i]!, valueOffsets[i + 1]!);
      } else {
        const encoder = new TextEncoder();
        for (let i = 0; i < n; i++) {
          const bytes = encoder.encode(this.id(row + i));
          crc = crcId(crc, bytes, 0, bytes.length);
        }
      }
      row += n;
    }
    return crc;
  }
  id(row: number) { return this.#read('id', row) as string; }
  sha(row: number) { return (this.#read('sha', row) as string | null) ?? null; }
  index(row: number) { return row; }
  get(row: number): T {
    const [part, local] = this.#locate(row);
    const out: Record<string, unknown> = {};
    for (const name of this.#fields) out[name] = plain(part.getChild(name)?.get(local) ?? null);
    return out as unknown as T;
  }
  fields() { return this.#fields; }
  column(field: string): Column {
    let column = this.#columns.get(field);
    if (!column) {
      column = this.#build(field);
      this.#columns.set(field, column);
    }
    return column;
  }
  #build(field: string): Column {
    const codes = new Int32Array(this.length);
    const chunks = this.#chunks(field);
    if (chunks.length === 0) return { codes: codes.fill(ABSENT), values: [] };
    const rising = risingNumbers(chunks);
    if (rising) {
      for (let row = 0; row < this.length; row++) codes[row] = row;
      return { codes, values: rising };
    }
    // One dictionary and no nulls: Arrow's own indices are already codes.
    const only = chunks.length === 1 ? chunks[0]! : null;
    if (only && DataType.isDictionary(only.type) && only.dictionary && only.nullCount === 0
        && only.offset === 0 && only.length === this.length) {
      // The buffer can run past the last row.
      codes.set((only.values as Int32Array).subarray(0, only.length));
      return { codes, values: Array.from(only.dictionary.toArray() as ArrayLike<unknown>, plain) };
    }
    const coder = new Coder();
    let row = 0;
    for (const part of this.#parts) {
      const vector = part.getChild(field);
      if (!vector) { codes.fill(ABSENT, row, row + part.numRows); row += part.numRows; continue; }
      if (DataType.isUtf8(vector.type)) {
        // Decoded in one pass: a string read per row is the slow way through Arrow.
        const strings = vector.toArray() as (string | null)[];
        for (let i = 0; i < part.numRows; i++, row++) codes[row] = coder.code(strings[i] ?? null);
        continue;
      }
      let local = 0;
      for (const data of vector.data) {
        const values = data.values as ArrayLike<number | bigint>;
        if (DataType.isDictionary(data.type) && data.dictionary) {
          const lookup = Array.from(data.dictionary.toArray() as ArrayLike<unknown>,
                                    (v) => coder.code(plain(v)));
          const valid = validity(data);
          const none = valid ? coder.code(null) : -1;
          for (let i = 0; i < data.length; i++, row++) {
            codes[row] = !valid || valid(i) ? lookup[Number(values[i])]! : none;
          }
        } else if (DataType.isInt(data.type)
                   || (DataType.isFloat(data.type) && data.type.precision !== Precision.HALF)) {
          // Sorted and repeating columns are common, so skip the map for a run.
          let last: number | null | undefined;
          let lastCode = -1;
          const valid = validity(data);
          for (let i = 0; i < data.length; i++, row++) {
            const v = !valid || valid(i) ? Number(values[i]) : null;
            if (v !== last) { last = v; lastCode = coder.code(v); }
            codes[row] = lastCode;
          }
        } else {
          for (let i = 0; i < data.length; i++, row++) {
            codes[row] = coder.code(plain(vector.get(local + i)) ?? null);
          }
        }
        local += data.length;
      }
    }
    return { codes, values: coder.values };
  }
  patch(delta: readonly T[]) {
    return patchStore<T>(this, new Map(), delta, this.#rows);
  }
}

export function storeFromItems<T extends Item>(items: readonly T[]): ItemStore<T> {
  return new ItemsStore(items);
}

/** A store over an Arrow table, or over the parts of one in index order. */
export function storeFromArrow<T extends Item>(table: Table | readonly Table[]): ItemStore<T> {
  return new ArrowStore<T>(Array.isArray(table) ? table : [table as Table]);
}

/** Every row of a table as an object: for a delta, whose rows are whatever
 *  changed rather than the corpus in index order. */
export function itemsFromArrow<T extends Item>(table: Table): T[] {
  const names = table.schema.fields.map((f) => f.name);
  const vectors = names.map((name) => table.getChild(name)!);
  return Array.from({ length: table.numRows }, (_, row) => {
    const out: Record<string, unknown> = {};
    names.forEach((name, k) => { out[name] = plain(vectors[k]!.get(row)); });
    return out as unknown as T;
  });
}
