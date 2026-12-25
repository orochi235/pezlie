import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defaultUrls } from '../src/urls';
import type { WallProps } from '../src/Wall';
import { WallView } from '../src/WallView';
import { SPEC, thing, type Thing } from './fixture';

// Stands in for the wall, to read the camera it is given.
const { seen } = vi.hoisted(() => ({ seen: { props: null as unknown } }));
vi.mock('../src/Wall', () => ({
  Wall: (props: unknown) => { seen.props = props; return <div data-testid="wall" />; },
}));
const wall = () => seen.props as WallProps<Thing>;

const STAGE = { width: 800, height: 600 };
beforeEach(() => {
  seen.props = null;
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('{}', { status: 404 }))));
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: STAGE.width, bottom: STAGE.height, x: 0, y: 0, ...STAGE, toJSON() { return {}; },
  } as DOMRect);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const items = Array.from({ length: 900 }, (_, i) => thing(`t${i}`, i));
const urls = defaultUrls('/api');

async function mount(paramDefaults: { cols: number; cell: number }) {
  const view = render(
    <WallView title="things" spec={SPEC} urls={urls} defaultSlot="north" storageKey="test.zoom"
              fetchItems={() => Promise.resolve({ items, version: 'v1' })}
              fetchSlots={() => Promise.resolve([{ slot: 'north', n: items.length }])}
              paramDefaults={paramDefaults} />);
  await waitFor(() => expect(wall()).toBeTruthy());
  return view.container.querySelector('.wall-stage')!;
}

it('opens a wall too big for weasel\'s least zoom fitted to its width', async () => {
  await mount({ cols: 30, cell: 400 });
  const { cam, laid } = wall();
  expect(laid.bounds.w * cam.scale.x).toBeCloseTo(STAGE.width, 5);
  expect(cam.scale.x).toBeLessThan(0.1);
});

it('wheels a tall wall out until all of it is on screen, and no further', async () => {
  const stage = await mount({ cols: 15, cell: 200 });
  for (let i = 0; i < 25; i++) fireEvent.wheel(stage, { deltaY: 100, clientX: 0, clientY: 0 });
  const { cam, laid } = wall();
  expect(laid.bounds.h * cam.scale.y).toBeCloseTo(STAGE.height, 5);
  expect(cam.y).toBeCloseTo(0, 5);
});
