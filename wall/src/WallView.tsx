import {
  useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode,
} from 'react';
import {
  clientToCanvas, fitViewToBounds, useCanvasSize, useViewAnimation, viewToTransform, worldToScreen,
  zoomAt, type View,
} from '@weasel-js/core';
import { LabShell } from '@weasel-js/labkit';
import { SegmentedBar } from '@weasel-js/ui/components/Segmented';
import { CacheFailureButton } from './CacheFailureButton';
import { cacheReport } from './cacheReport';
import { compileSpec, type CompiledSpec, type CompileError } from './cel';
import { clampWallView, DEFAULT_BLANK_PX, sameView } from './clamp';
import { derive, rederive, rowOfId, type Facts } from './derive';
import type { DrawOptions } from './draw2d';
import { ItemCard } from './ItemCard';
import { gridLayout, rectAt, visibleCount, visiblePositions, type Layout } from './layout';
import { Legend } from './Legend';
import { DEFAULT_LADDER, levelFor, pickLevel, sheetFor, VECTOR_LEVEL, type Ladder } from './levels';
import { paramSchema, type Params } from './params';
import { BADGE_MIN_PX, type Appearance } from './paint';
import { centerReveal } from './reveal';
import type { CorpusSpec, Item } from './schema';
import { applySelection, prime } from './select';
import { sameLayout, sheetFits, staleCountOf } from './sheet';
import type { ItemStore } from './store';
import { Sidebar, type SidebarSelection } from './Sidebar';
import { filterCache, filterMap, type ImageFilter } from './filter';
import { STATUS } from './tint';
import type { SlotUrls } from './urls';
import { useItems, type FetchItems } from './useItems';
import { useLooseThumbs, type LooseHandle } from './useLooseThumbs';
import { useParams } from './useParams';
import { movedRenders, useSheets, type Sheet } from './useSheets';
import { targetPxFor, useVectorThumbs, type VectorHandle } from './useVectorThumbs';
import { useVisualViewport } from './useVisualViewport';
import { Wall, type Lens, type LensImages } from './Wall';
import { minZoomFor } from './zoom';
import { QuickLook } from './QuickLook';
import './WallView.css';

const IDENTITY_VIEW: View = { x: 0, y: 0, scale: { x: 1, y: 1 } };
/** Past this the compositor magnifies; the backing store costs its square. */
const MAX_PIXEL_SCALE = 3;
/** Slack around a pinched slice, so a pinch-pan has cells to reveal before
 *  its scroll event lands. */
const SLICE_PAD = 0.25;
const NONE = { key: 'none', label: 'nothing' };
const NO_ROWS = new Uint32Array(0);
/** The most cells on screen that the loose and vector rungs will fetch for. */
const MAX_THUMB_CELLS = 5_000;
/** How much of the viewport's height a revealed cell fills at least. */
const REVEAL_MIN_HEIGHT = 0.5;
/** How long a click waits for its second before the camera moves. The OS
 *  setting is not visible to a page. */
export const DOUBLE_CLICK_MS = 300;
/** How far past each edge of the screen, in screens, pictures load ahead. */
const THUMB_OVERSCAN = 0.5;

export interface WallGrouping<T extends Item> {
  key: string;
  label: string;
  /** The direction toggle's label, where the grouping's order has one. */
  desc?: string;
  layout: (desc: boolean) => Layout<T>;
}

export interface WallViewState {
  slot: string;
  selection: SidebarSelection;
  /** The item whose detail view is open. */
  opened: string | null;
}

/** What `reveal` found: drawn and now centered, loaded but hidden by the
 *  selection, or not in the drawn slot at all. */
export type RevealResult = 'shown' | 'filtered' | 'absent';

/** The slot state a host's header controls read and drive. `slots` is empty,
 *  and `slot` may be `''`, until the host's list arrives. */
export interface WallHeader {
  slots: { slot: string; n: number }[];
  slot: string;
  setSlot: (slot: string) => void;
  reveal: (id: string) => RevealResult;
  /** Ask the feed for changes now instead of at the next poll. A cell whose
   *  `sha` moved redraws its picture on every rung. */
  poll: () => void;
}

export interface WallViewProps<T extends Item> {
  title: string;
  spec: CorpusSpec<T>;
  urls: SlotUrls;
  fetchItems: FetchItems<T>;
  fetchSlots: () => Promise<{ slot: string; n: number }[]>;
  /** The slot opened with nothing chosen; else the first the host lists. */
  defaultSlot?: string;
  /** Where the params panel persists. */
  storageKey: string;
  cssRoot?: string;
  pages?: ComponentProps<typeof LabShell>['pages'];
  /** Controls before the panels toggle, after the slot picker when it is
   *  drawn. A function gets the slot state and `reveal`, for a host drawing
   *  its own picker or search. Not drawn when `compact`. */
  header?: ReactNode | ((wall: WallHeader) => ReactNode);
  /** False drops the built-in slot select, for a host that draws its own. */
  slotPicker?: boolean;
  groupings?: WallGrouping<T>[];
  facet?: { key: string; label: string; groupOf?: (value: string) => string | null };
  /** The body of the card a click opens. No card without it. `open` opens the
   *  detail view, as a double click does; `tint` is what the wall is colored by. */
  renderCard?: (item: T, slot: string, card: { open: () => void; tint: string }) => ReactNode;
  /** The view a double click opens. */
  renderDetail?: (item: T, slot: string, close: () => void) => ReactNode;
  linkedBadges?: readonly string[];
  /** The id a linked badge leads to. */
  linkTarget?: (item: T, tag: string) => string | null;
  drawMark?: DrawOptions['drawMark'];
  washColor?: string;
  ground?: string;
  /** Run over every image a cell is drawn from; null draws them as fetched.
   *  Keep one object per look -- its `key` is what re-filters. */
  imageFilter?: ImageFilter | null;
  /** A second image per item, baked with the same layout as the first --
   *  sheets, loose tiles and renders alike -- and handed to `imageFilter` as
   *  its mask. Only the items its sheet manifest lists are fetched, and none
   *  while there is no filter. Pass a stable object. */
  maskUrls?: SlotUrls;
  describe?: (item: T) => string;
  initial?: { slot?: string; selection?: Partial<SidebarSelection>; opened?: string | null };
  /** Everything a host would put in an address bar, whenever it changes. */
  onChange?: (state: WallViewState) => void;
  /** Just the wall and its card: no header, sidebar or legend. For a page
   *  embedded somewhere too small for the chrome. */
  compact?: boolean;
  /** The color mode; by default the viewer's. */
  mode?: ComponentProps<typeof LabShell>['mode'];
  /** Params a first visit starts from, before anything is stored. Pass a
   *  stable object. */
  paramDefaults?: Partial<Params>;
}

/** The whole wall as a standalone lab page: slots, selection, layout, camera,
 *  the image rungs, and the chrome around the canvas. */
export function WallView<T extends Item>(props: WallViewProps<T>) {
  const { compiled, errors } = useMemo(() => compileSpec(props.spec), [props.spec]);
  if (!compiled) return <SpecProblems title={props.title} errors={errors} />;
  return <WallViewBody {...props} compiled={compiled} />;
}

/** A spec with mistakes says all of them in place of the wall: a filter that
 *  silently keeps nothing is an hour of chasing. */
function SpecProblems({ title, errors }: { title: string; errors: CompileError[] }) {
  return (
    <LabShell title={title}>
      <div className="wall-problems" role="alert">
        <h2>The corpus spec has {errors.length} problem{errors.length === 1 ? '' : 's'}</h2>
        <ul>
          {errors.map((e) => (
            <li key={`${e.table}.${e.key}`}>
              <code>{e.table}.{e.key}</code> {e.message}
            </li>
          ))}
        </ul>
      </div>
    </LabShell>
  );
}

function initialSelection<T extends Item>(compiled: CompiledSpec<T>,
                                          given?: Partial<SidebarSelection>): SidebarSelection {
  return {
    sort: compiled.spec.sorts[0]?.key ?? '',
    filter: compiled.spec.filters[0]?.key ?? '',
    shown: {}, exclude: {}, tags: [],
    tint: STATUS, gradient: 'ember', grouping: NONE.key, desc: true,
    ...given,
  };
}

function WallViewBody<T extends Item>({
  compiled, title, urls, fetchItems, fetchSlots, defaultSlot, storageKey, cssRoot = '--wall',
  pages, header, slotPicker = true, groupings = [], facet, renderCard, renderDetail, linkedBadges,
  linkTarget, drawMark, washColor, ground, imageFilter, maskUrls, describe, initial, onChange, compact = false, mode,
  paramDefaults,
}: WallViewProps<T> & { compiled: CompiledSpec<T> }) {
  const schema = useMemo(() => {
    const base = paramSchema(compiled.states);
    return paramDefaults ? { ...base, defaults: { ...base.defaults, ...paramDefaults } as Params } : base;
  }, [compiled, paramDefaults]);
  const { params, setParam, reset: resetParams } = useParams(schema, { storageKey, root: cssRoot });

  const [slots, setSlots] = useState<{ slot: string; n: number }[]>([]);
  const [slot, setSlot] = useState(initial?.slot ?? defaultSlot ?? '');
  // Nothing is fetched until there is a slot to fetch.
  const fetchSlot = useCallback<FetchItems<T>>(
    (s, since) => (s ? fetchItems(s, since) : new Promise(() => {})), [fetchItems]);
  const fetched = useItems(fetchSlot, slot, params.pollMs);
  const loaded = useSheets(urls, slot);
  const [level, setLevel] = useState(DEFAULT_LADDER.sheets[DEFAULT_LADDER.sheets.length - 1]!);
  const [selection, setSelection] = useState(() => initialSelection(compiled, initial?.selection));
  const [cam, setCam] = useState<View | null>(null);
  const [opened, setOpened] = useState<string | null>(initial?.opened ?? null);
  // The row as well as the id: finding a row by id means reading every id in
  // the store, which at a million items is a second.
  // The draw position too: the card frames the cell, and the rect it frames is
  // recomputed from the position on every camera move.
  const [carded, setCarded] = useState<
    { id: string; row: number; position: number; at: { x: number; y: number } } | null>(null);
  const [openedRow, setOpenedRow] = useState<number | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [highlightTag, setHighlightTag] = useState<string | null>(null);
  const [legendOpen, setLegendOpen] = useState(true);
  const [explicitCaret, setExplicitCaret] = useState<number | null>(null);
  // A ref: the wheel handler reads it in the same tick the pointer moved.
  const overCard = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  const { width, height } = useCanvasSize(box);
  const size = useMemo(() => ({ width, height }), [width, height]);

  // The panels set their own width from this property, and the pan allowance
  // has to be the same number.
  const [blankPx, setBlankPx] = useState(DEFAULT_BLANK_PX);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const declared = getComputedStyle(el).getPropertyValue(`${cssRoot}-panel-width`).trim();
    const px = declared.endsWith('rem')
      ? parseFloat(declared) * parseFloat(getComputedStyle(document.documentElement).fontSize)
      : parseFloat(declared);
    if (Number.isFinite(px) && px > 0) setBlankPx(px);
  }, [width, cssRoot]);

  const vv = useVisualViewport();
  const pixelScale = Math.min(vv.scale, MAX_PIXEL_SCALE);
  const slice = useMemo(() => {
    const el = box.current;
    if (!el || vv.scale <= 1) return { x: 0, y: 0, width, height };
    const r = el.getBoundingClientRect();
    const padX = vv.width * SLICE_PAD;
    const padY = vv.height * SLICE_PAD;
    const x0 = Math.max(0, vv.left - r.left - padX);
    const y0 = Math.max(0, vv.top - r.top - padY);
    const x1 = Math.min(width, vv.left + vv.width - r.left + padX);
    const y1 = Math.min(height, vv.top + vv.height - r.top + padY);
    return { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) };
  }, [vv, width, height]);

  const touched = useRef(false);
  const camInitialized = useRef(false);
  const camRef = useRef<View | null>(null);
  camRef.current = cam;
  const fittedGrouping = useRef(selection.grouping);

  // Polled: a slot appears when the host indexes it. A later poll never moves
  // anyone off the slot they are looking at — including one picked before the
  // first poll lands.
  const opens = useRef(!!slot);
  const chooseSlot = useCallback((s: string) => { opens.current = true; setSlot(s); }, []);
  useEffect(() => {
    let live = true;
    const load = () => void fetchSlots().then((got) => {
      if (!live) return;
      setSlots(got);
      if (!opens.current && got[0]) {
        opens.current = true;
        setSlot(got[0].slot);
      }
    }).catch(() => {});
    load();
    const id = setInterval(load, params.pollMs);
    return () => { live = false; clearInterval(id); };
  }, [fetchSlots, params.pollMs]);

  // What is on screen: the newest slot whose items and sheets are both in
  // hand. A new slot's items beside the old slot's sheets would draw every
  // cell stale, so the two travel together.
  const drawn = useRef<{ slot: string; store: ItemStore<T>; sheets: Record<number, Sheet>;
                         ladder: Ladder; changed: number[] | null } | null>(null);
  if (fetched.store && fetched.slot === loaded.slot
      && (drawn.current?.store !== fetched.store || drawn.current.sheets !== loaded.sheets)) {
    drawn.current = { slot: fetched.slot, store: fetched.store, sheets: loaded.sheets,
                      ladder: loaded.ladder,
                      changed: drawn.current?.slot === fetched.slot ? fetched.changed : null };
  }
  const view = drawn.current;
  const sheets = view?.sheets ?? {};
  const ladder = view?.ladder ?? DEFAULT_LADDER;
  const drawnSlot = view?.slot ?? slot;
  const stale = view !== null && drawnSlot !== slot;

  const derived = useRef<{ compiled: CompiledSpec<T>; slot: string; store: ItemStore<T>;
                           facts: Facts<T> } | null>(null);
  const facts = useMemo(() => {
    if (!view) return null;
    const held = derived.current;
    if (held && held.compiled === compiled && held.store === view.store) return held.facts;
    let next: Facts<T>;
    if (held && held.compiled === compiled && held.slot === view.slot && view.changed
        && held.store.length === view.store.length) {
      rederive(compiled, held.facts, view.store, view.changed);
      // A new wrapper over the same columns, so everything keyed on it recomputes.
      next = { ...held.facts };
    } else {
      next = derive(compiled, view.store);
    }
    derived.current = { compiled, slot: view.slot, store: view.store, facts: next };
    return next;
  }, [compiled, view]);

  const rows = useMemo(
    () => (facts ? applySelection(compiled, facts, selection) : NO_ROWS),
    [compiled, facts, selection]);
  useEffect(() => (facts ? prime(facts) : undefined), [facts]);
  // What the legend's tag rows count over: picking a tag must not zero the rest.
  const tagRows = useMemo(
    () => (facts && (selection.tags?.length ?? 0) > 0
      ? applySelection(compiled, facts, { ...selection, tags: [] }) : rows),
    [compiled, facts, selection, rows]);

  const facetCounts = useMemo(() => {
    const out = new Map<string, number>();
    const column = facet && facts ? facts.facets[facet.key] : undefined;
    if (!column) return out;
    const perCode = new Uint32Array(column.values.length);
    for (const code of column.codes) perCode[code]!++;
    column.values.forEach((value, code) => {
      if (value === null || !perCode[code]) return;
      out.set(value as string, (out.get(value as string) ?? 0) + perCode[code]!);
    });
    return out;
  }, [facet, facts]);

  const layout = useMemo<Layout<T>>(() => {
    const g = groupings.find((x) => x.key === selection.grouping);
    return g ? g.layout(selection.desc) : gridLayout as unknown as Layout<T>;
  }, [groupings, selection.grouping, selection.desc]);

  const cols = params.cols > 0 ? params.cols : Math.max(1, Math.ceil(Math.sqrt(rows.length)));
  const laid = useMemo(
    () => layout({ rows, facts: facts ?? undefined },
                 { cell: params.cell, gap: params.gap, cols, fill: params.fill }),
    [layout, rows, facts, cols, params.cell, params.gap, params.fill]);

  useEffect(() => { onChange?.({ slot, selection, opened }); }, [onChange, slot, selection, opened]);

  const clampCam = (next: View) => (laid.bounds.w > 0 && size.width > 0 && size.height > 0
    ? clampWallView(next, laid.bounds, size, compact ? 0 : blankPx) : next);
  // Every camera write goes through this, inertia included.
  const updateCam = (next: View) => {
    const clamped = clampCam(next);
    // By value: a clamp builds a new object even when its numbers stand still.
    setCam((current) => (sameView(current, clamped) ? current : clamped));
  };
  // Where a momentum pan is headed, and the camera it left from.
  const [fling, setFling] = useState<{ from: View; to: View } | null>(null);
  const camAnim = useViewAnimation({ get: () => camRef.current ?? IDENTITY_VIEW, set: updateCam });

  // Fit the wall's width and let it run off the bottom, top-left at top-left.
  const fitToWall = useCallback(() => {
    if (laid.bounds.w <= 0 || size.width <= 0 || size.height <= 0) return;
    const fitted = fitViewToBounds(
      { x: 0, y: 0, width: laid.bounds.w, height: laid.bounds.h },
      size, camRef.current ?? IDENTITY_VIEW,
      { mode: 'fill', padding: 0, minScale: minZoomFor(laid.bounds, size) });
    if (!fitted) return;
    updateCam({ x: 0, y: 0, scale: fitted.scale });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [laid.bounds.w, laid.bounds.h, size.width, size.height]);

  // A regroup is a different arrangement, not a request for the camera back.
  useEffect(() => {
    if (fittedGrouping.current !== selection.grouping) return;
    if (touched.current) return;
    fitToWall();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [laid.bounds.w, laid.bounds.h, size.width, size.height]);
  useEffect(() => { fittedGrouping.current = selection.grouping; }, [selection.grouping]);

  // cmd-0 puts the whole wall back, the way it opened.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '0' || !(e.metaKey || e.ctrlKey) || e.altKey) return;
      e.preventDefault();
      touched.current = false;
      camInitialized.current = false;
      fitToWall();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fitToWall]);

  // The drawn cell size on the glass, pinch included, is all a level is read
  // off; keyed on it rather than the camera object, which a clamp rewrites.
  const cellPx = cam ? params.cell * cam.scale.x * pixelScale : 0;
  useEffect(() => {
    if (!cam) return;
    if (camInitialized.current) {
      setLevel((current) => pickLevel(current, cellPx, params.levelUpHysteresis,
                                      params.levelDownHysteresis, ladder));
    } else {
      camInitialized.current = true;
      setLevel(levelFor(cellPx, ladder));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cellPx, size.width, size.height, params.levelUpHysteresis, params.levelDownHysteresis,
      ladder]);

  // Only the loose and vector rungs fetch per cell, and by then few are on screen.
  // On-screen cells first, then a margin half a screen wide, fetched ahead.
  // Through a fling: where it lands, then the screen it left, which keeps its
  // pictures; nothing for the cells flown past, which are gone before they land.
  // A zoom mid-fling moves the landing, so the fling is dropped from then on.
  // `near` counts the on-screen ones at the front.
  const flight = fling && cam && fling.to.scale.x === cam.scale.x ? fling : null;
  const { cells: visible, near } = useMemo(() => {
    const at = flight?.to ?? cam;
    if (!at || !facts || level < ladder.loose) return { cells: [], near: 0 };
    const on = visiblePositions(laid, at, slice, MAX_THUMB_CELLS) ?? [];
    const left = flight ? visiblePositions(laid, flight.from, slice, MAX_THUMB_CELLS) ?? [] : [];
    const wide = visiblePositions(laid, at, {
      x: slice.x - slice.width * THUMB_OVERSCAN, y: slice.y - slice.height * THUMB_OVERSCAN,
      width: slice.width * (1 + 2 * THUMB_OVERSCAN), height: slice.height * (1 + 2 * THUMB_OVERSCAN),
    }, MAX_THUMB_CELLS) ?? [];
    const onScreen = new Set([...on, ...left]);
    return { cells: [...new Set([...onScreen, ...wide])], near: onScreen.size };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [laid, flight, flight ? null : cam, slice, level, facts, ladder]);
  const visibleItems = useMemo(
    () => (facts ? visible.map((p) => facts.store.get(laid.order[p]!)) : []),
    [facts, visible, laid]);
  const visibleAt = useMemo(() => visibleItems.map((_, i) => i), [visibleItems]);
  // At the vector rung a loose tile only stands in until the render lands: the
  // margin's would take the connections ahead of the renders.
  const looseAt = useMemo(() => (level === VECTOR_LEVEL ? visibleAt.slice(0, near) : visibleAt),
                          [level, visibleAt, near]);
  const looseHandle = useRef<LooseHandle | null>(null);
  const vectorHandle = useRef<VectorHandle | null>(null);
  const loose = useLooseThumbs(visibleItems, looseAt, level, drawnSlot, urls, looseHandle,
                               ladder.loose);
  const vector = useVectorThumbs(visibleItems, visibleAt, level, drawnSlot, urls, cellPx,
                                 vectorHandle);
  const maskLayer = imageFilter && maskUrls ? maskUrls : null;
  const masks = useSheets(maskLayer, drawnSlot);
  // A poll's rows whose sha moved redraw their cells on the sheets; the loose
  // and vector rungs refetch on their own, since they key on the sha.
  const polledFrom = useRef<{ slot: string; store: ItemStore<T> } | null>(null);
  const { refresh: refreshSheets } = loaded;
  const { refresh: refreshMasks } = masks;
  useEffect(() => {
    const before = polledFrom.current;
    if (!fetched.store) return;
    polledFrom.current = { slot: fetched.slot, store: fetched.store };
    if (!before || before.slot !== fetched.slot || before.store === fetched.store
        || !fetched.changed) return;
    const cells = movedRenders(before.store, fetched.store, fetched.changed);
    refreshSheets(cells);
    refreshMasks(cells);
  }, [fetched.store, fetched.slot, fetched.changed, refreshSheets, refreshMasks]);
  const masked = useMemo(() => {
    const first = Object.values(masks.sheets)[0];
    return masks.slot === drawnSlot && first ? new Set(Object.keys(first.manifest.baked)) : null;
  }, [masks, drawnSlot]);
  const looseMasks = useLooseThumbs(visibleItems, looseAt, level, drawnSlot,
                                    masked ? maskLayer : null, undefined, ladder.loose, masked);
  const vectorMasks = useVectorThumbs(visibleItems, visibleAt, level, drawnSlot,
                                      masked ? maskLayer : null, cellPx, undefined, masked);
  const filterImage = useMemo(filterCache, []);
  const shownLoose = useMemo(() => filterMap(loose, imageFilter, filterImage, looseMasks),
                            [loose, imageFilter, filterImage, looseMasks]);
  const shownVector = useMemo(() => filterMap(vector, imageFilter, filterImage, vectorMasks),
                             [vector, imageFilter, filterImage, vectorMasks]);

  const gatherCacheReport = async () => {
    const seen = cam && facts ? visiblePositions(laid, cam, slice, MAX_THUMB_CELLS) : null;
    return cacheReport({
      slot: drawnSlot, cellPx, dpr: window.devicePixelRatio || 1, level, ladder,
      cells: { shown: rows.length, visible: cam ? visibleCount(laid, cam, slice) : 0,
               visibleWithSha: (seen ?? []).filter((p) => facts!.store.sha(laid.order[p]!)).length },
      sheets: ladder.sheets.map((lvl) => {
        const sheet = sheets[lvl];
        return { level: lvl, loaded: sheet !== undefined,
                 version: sheet?.manifest.version ?? null,
                 baked: sheet ? Object.keys(sheet.manifest.baked).length : 0,
                 fits: !sheet || !facts || sheetFits(sheet.manifest, facts.store) };
      }),
      loose: looseHandle.current?.stats() ?? { loaded: 0, requested: 0 },
      vector: vectorHandle.current?.stats()
        ?? { resident: 0, inFlight: 0, queued: 0, bytesCached: 0, rasterPx: [] },
    });
  };
  void targetPxFor;

  const shownSheet = useCallback((sheet: Sheet | null) => {
    const image = sheet?.image ?? null;
    if (!sheet || !image || !imageFilter) return image;
    const mask = masks.slot === drawnSlot ? masks.sheets[sheet.manifest.level] : undefined;
    return filterImage(image, imageFilter,
                       mask && sameLayout(mask.manifest, sheet.manifest) ? mask.image : null);
  }, [imageFilter, filterImage, masks, drawnSlot]);
  const active = sheets[sheetFor(level, ladder)] ?? null;
  const activeImage = useMemo(() => shownSheet(active), [shownSheet, active]);

  // The magnifier draws its cells at `factor` times their size, so it loads
  // them at the level that size calls for, on the same rungs as the camera.
  const [lens, setLens] = useState<Lens | null>(null);
  const lensPx = cellPx * (lens?.factor ?? 1);
  const lensLevel = lens ? levelFor(lensPx, ladder) : 0;
  const lensItems = useMemo(
    () => (lens && facts ? lens.positions.map((p) => facts.store.get(laid.order[p]!)) : []),
    [lens, facts, laid]);
  const lensAt = useMemo(() => lensItems.map((_, i) => i), [lensItems]);
  const lensLoose = useLooseThumbs(lensItems, lensAt, lensLevel, drawnSlot, urls, undefined,
                                   ladder.loose);
  const lensVector = useVectorThumbs(lensItems, lensAt, lensLevel, drawnSlot, urls, lensPx);
  const lensLooseMasks = useLooseThumbs(lensItems, lensAt, lensLevel, drawnSlot,
                                        masked ? maskLayer : null, undefined, ladder.loose, masked);
  const lensVectorMasks = useVectorThumbs(lensItems, lensAt, lensLevel, drawnSlot,
                                          masked ? maskLayer : null, lensPx, undefined, masked);
  const lensSheet = lens && lensLevel < ladder.loose ? sheets[sheetFor(lensLevel, ladder)] ?? null : null;
  const lensImages = useMemo<LensImages>(() => ({
    sheet: lensSheet && lensSheet !== active ? shownSheet(lensSheet) : null,
    manifest: lensSheet && lensSheet !== active ? lensSheet.manifest : null,
    loose: filterMap(lensLoose, imageFilter, filterImage, lensLooseMasks),
    vector: filterMap(lensVector, imageFilter, filterImage, lensVectorMasks),
  }), [lensSheet, active, shownSheet, lensLoose, lensVector, lensLooseMasks, lensVectorMasks,
       imageFilter, filterImage]);

  const reported = useRef('');
  useEffect(() => {
    if (!active?.manifest || !rows.length || !facts) return;
    const key = `${drawnSlot}:${active.manifest.level}`;
    if (reported.current === key) return;
    reported.current = key;
    if (!sheetFits(active.manifest, facts.store)) {
      console.warn(`[wall] ${drawnSlot} sheet-${active.manifest.level} was baked for other items, or `
        + 'another order of them, so none of it is drawn; re-bake the slot.');
      return;
    }
    const { stale: behind, missing, total } = staleCountOf(active.manifest, rows.length,
      (i) => ({ id: facts.store.id(rows[i]!), sha: facts.store.sha(rows[i]!) }));
    if (behind + missing > total / 10) {
      console.warn(`[wall] ${drawnSlot} sheet-${active.manifest.level}: ${behind} of ${total} `
        + `cells stale, ${missing} with no tile; re-bake the slot.`);
    }
  }, [active, rows, facts, drawnSlot]);

  const appearance = useMemo<Appearance>(() => ({
    thickBorderFactor: params.thickBorderFactor, thinBorderFactor: params.thinBorderFactor,
    maxBorderPx: params.maxBorderPx, dimAlpha: params.dimAlpha,
    showBadges: params.showBadges, showCaptions: params.showCaptions,
    wash: params.wash, washStrength: params.washStrength,
  }), [params.thickBorderFactor, params.thinBorderFactor, params.maxBorderPx, params.dimAlpha,
       params.showBadges, params.showCaptions, params.wash, params.washStrength]);

  const itemAt = (id: string | null) => {
    if (id === null || !facts) return undefined;
    const row = rowOfId(facts, id);
    return row === undefined ? undefined : facts.store.get(row);
  };
  const cardItem = carded && facts && carded.row < facts.store.length
    && facts.store.id(carded.row) === carded.id ? facts.store.get(carded.row) : undefined;
  // Space held shows the hovered cell large, or the picked one with the
  // pointer off the wall; letting go puts it away.
  const [hovered, setHovered] = useState<number | null>(null);
  const [looking, setLooking] = useState<number | null>(null);
  const lookTarget = useRef<number | null>(null);
  lookTarget.current = hovered ?? carded?.position ?? explicitCaret;
  useEffect(() => {
    const typing = (t: EventTarget | null) => t instanceof HTMLElement
      && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));
    const down = (e: KeyboardEvent) => {
      if (e.key !== ' ' || e.repeat || e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
      if (lookTarget.current === null) return;
      e.preventDefault();
      setLooking(lookTarget.current);
    };
    const up = (e: KeyboardEvent) => { if (e.key === ' ') setLooking(null); };
    const away = () => setLooking(null);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', away);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', away);
    };
  }, []);
  const lookRow = looking !== null ? laid.order[looking] : undefined;
  const lookItem = lookRow !== undefined && facts && lookRow < facts.store.length
    ? facts.store.get(lookRow) : undefined;
  const openedItem = opened !== null && openedRow !== null && facts && openedRow < facts.store.length
    && facts.store.id(openedRow) === opened ? facts.store.get(openedRow) : itemAt(opened);

  // What a host's search calls. The caret and card follow the pointer's own
  // path; the camera move counts as the reader's, so a regroup keeps it.
  const reveal = useCallback((id: string): RevealResult => {
    if (!facts) return 'absent';
    const row = rowOfId(facts, id);
    if (row === undefined) return 'absent';
    const position = laid.order.indexOf(row);
    if (position < 0) return 'filtered';
    const rect = rectAt(laid, position);
    const at = camRef.current;
    if (rect && at) {
      touched.current = true;
      camAnim.animate(centerReveal(rect, at, size, REVEAL_MIN_HEIGHT));
    }
    setExplicitCaret(position);
    setOpened(null);
    setOpenedRow(null);
    setCarded({ id, row, position, at: { x: size.width / 2, y: size.height / 2 } });
    return 'shown';
  }, [facts, laid, size, camAnim]);

  // Where the carded cell is on screen now, not where it was when it was
  // picked: the frame stays around the cell through a camera glide.
  const cardCell = useMemo(() => {
    if (!carded || !cam) return undefined;
    const rect = rectAt(laid, carded.position);
    if (!rect) return undefined;
    const [x, y] = worldToScreen(rect.x, rect.y, viewToTransform(cam));
    return { x, y, w: rect.w * cam.scale.x, h: rect.h * cam.scale.y };
  }, [carded, cam, laid]);

  // A clicked cell too small to read glides in until it is one loose tile tall;
  // one already that big does not move the camera.
  const glideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const holdGlide = () => { clearTimeout(glideTimer.current); glideTimer.current = undefined; };
  useEffect(() => holdGlide, []);
  const glide = (position: number) => {
    const rect = rectAt(laid, position);
    const at = camRef.current;
    if (!rect || !at || size.height <= 0 || rect.h * at.scale.y >= ladder.loose) return;
    touched.current = true;
    camAnim.animate(centerReveal(rect, at, size, ladder.loose / size.height));
  };

  return (
    <LabShell title={title} pages={pages} mode={mode}
              header={compact ? undefined : (
                <>
                  {slotPicker && slots.length > 0 && (
                    <label className="wall-slot">
                      <span>slot</span>
                      <select value={slot} onChange={(e) => chooseSlot(e.target.value)}>
                        {slots.map((s) => (
                          <option key={s.slot} value={s.slot}>{s.slot} ({s.n.toLocaleString()})</option>
                        ))}
                      </select>
                    </label>
                  )}
                  {typeof header === 'function'
                    ? header({ slots, slot, setSlot: chooseSlot, reveal, poll: fetched.poll }) : header}
                  <SegmentedBar mode="multiple" size="sm" variant="minimal" aria-label="Panels"
                                className="wall-panels"
                                items={[{ value: 'legend', label: 'Legend' }]}
                                value={legendOpen ? ['legend'] : []}
                                onChange={(v) => setLegendOpen(v.includes('legend'))} />
                  <CacheFailureButton
                    report={gatherCacheReport}
                    reset={() => { looseHandle.current?.reset(); vectorHandle.current?.reset(); }} />
                </>
              )}>
      <div className={compact ? 'wall-app wall-app--compact' : 'wall-app'}>
        {!compact && <Sidebar compiled={compiled} selection={selection} onChange={setSelection}
                 groupings={[NONE, ...groupings]}
                 facet={facet && { ...facet, counts: facetCounts }}
                 shown={rows.length} total={facts?.store.length ?? 0}
                 paramSchema={schema} params={params} setParam={setParam}
                 resetParams={resetParams} />}
        {/* Mounted from the start: the canvas size is measured on first mount. */}
        <div className="wall-stage" ref={box}
             onWheel={(e) => {
               if (!cam) return;
               touched.current = true;
               const [sx, sy] = clientToCanvas(e.currentTarget, e.clientX, e.clientY);
               // A zoom moves the cell out from under its card, unless that
               // card is the one being read.
               if (!overCard.current) setCarded(null);
               updateCam(zoomAt(cam, { x: sx, y: sy }, e.deltaY < 0 ? 1.1 : 1 / 1.1,
                                { min: minZoomFor(laid.bounds, size) }));
             }}>
          {!facts && (
            <div className="wall-skeleton" aria-busy="true" role="status">
              <span className="wall-skeleton__say">loading the corpus…</span>
            </div>
          )}
          {cam && facts && (
            <Wall compiled={compiled} facts={facts} laid={laid} cam={cam}
                  sheet={activeImage} manifest={active?.manifest ?? null}
                  loose={shownLoose} vector={shownVector} width={size.width} height={size.height}
                  highlight={highlight} highlightTag={highlightTag}
                  tint={selection.tint} gradient={selection.gradient}
                  explicitCaret={explicitCaret} onExplicitCaretChange={setExplicitCaret}
                  onPan={(next) => { touched.current = true; updateCam(next); }}
                  onFling={(to) => setFling(to && camRef.current ? { from: camRef.current, to: clampCam(to) } : null)}
                  onPick={(row, at, position, via) => {
                    holdGlide();
                    // A double click opens the detail view; the camera waits
                    // until the first click is known not to be one.
                    if (via === 'click' && renderDetail) {
                      glideTimer.current = setTimeout(() => glide(position), DOUBLE_CLICK_MS);
                    } else glide(position);
                    setCarded({ id: facts.store.id(row), row, position, at });
                  }}
                  onDragStart={() => { holdGlide(); setCarded(null); }}
                  onLens={setLens} lensImages={lensImages} onHover={setHovered}
                  onOpen={(row) => {
                    // With no detail view to show, an open would only hide every card after it.
                    if (!renderDetail) return;
                    holdGlide();
                    setCarded(null); setOpenedRow(row); setOpened(facts.store.id(row));
                  }}
                  dragThresholdPx={params.dragThresholdPx} appearance={appearance}
                  stale={stale} pixelScale={pixelScale} sceneRenderer={params.sceneRenderer}
                  linkedBadges={linkedBadges}
                  linkTarget={linkTarget && ((row, tag) => {
                    const id = linkTarget(facts.store.get(row), tag);
                    return id === null ? null : rowOfId(facts, id) ?? null;
                  })}
                  cssRoot={cssRoot} drawMark={drawMark} washColor={washColor} ground={ground}
                  describe={describe && ((row) => describe(facts.store.get(row)))}
                  tiled={params.cell * cam.scale.x < BADGE_MIN_PX && level < ladder.loose} />
          )}
          {lookItem && (
            <QuickLook item={lookItem} slot={drawnSlot} urls={urls} stage={size}
                       placeholder={shownLoose.get(lookItem.id) ?? null}
                       filter={imageFilter} filterImage={filterImage} maskUrls={maskLayer}
                       label={describe?.(lookItem)} />
          )}
          {stale && (
            <p className="wall-stale" role="status">
              still showing <b>{drawnSlot}</b> while <b>{slot}</b> loads
            </p>
          )}
          {cardItem && carded && !(opened && renderDetail) && renderCard && (
            <ItemCard {...(cardCell ? { cell: cardCell } : { at: carded.at })} viewport={size}
                      onClose={() => setCarded(null)}
                      onHoverChange={(over) => { overCard.current = over; }}>
              {renderCard(cardItem, drawnSlot, {
                tint: selection.tint,
                open: () => {
                  if (!renderDetail) return;
                  setCarded(null); setOpenedRow(carded.row); setOpened(cardItem.id);
                },
              })}
            </ItemCard>
          )}
          {facts && legendOpen && !compact && (
            <Legend compiled={compiled} facts={facts} rows={rows} tagRows={tagRows}
                    highlight={highlight} onHighlight={setHighlight}
                    tags={[...(selection.tags ?? [])]}
                    onTags={(update) => setSelection((s) => ({ ...s, tags: update([...(s.tags ?? [])]) }))}
                    highlightTag={highlightTag} onHighlightTag={setHighlightTag}
                    onClose={() => setLegendOpen(false)}
                    tint={selection.tint} gradient={selection.gradient}
                    root={cssRoot} storageKey={storageKey} />
          )}
        </div>
        {openedItem && renderDetail && renderDetail(openedItem, drawnSlot, () => setOpened(null))}
      </div>
    </LabShell>
  );
}
