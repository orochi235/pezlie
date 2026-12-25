import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
// @ts-expect-error -- a plain Node module, for the browser benches.
import { assertWholeWall, cellCounts, zoomOutWhole } from '../bench/wholeWall.mjs';
import { defaultUrls } from '../src/urls';
import { WallView } from '../src/WallView';
import { SPEC, thing } from './fixture';

const STAGE = { left: 40, top: 30, width: 800, height: 600 };
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('{}', { status: 404 }))));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    ...STAGE, x: STAGE.left, y: STAGE.top, right: 840, bottom: 630, toJSON() { return {}; },
  } as DOMRect);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const items = Array.from({ length: 900 }, (_, i) => thing(`t${i}`, i, { sha: null }));
const urls = defaultUrls('/api');

/** The few Playwright calls the bench makes, over the wall mounted here. As
 *  square as the million-cell wall, with cells big enough to need as small a
 *  scale. */
async function openPage() {
  const { container } = render(
    <WallView title="things" spec={SPEC} urls={urls} defaultSlot="north" storageKey="test.whole"
              fetchItems={() => Promise.resolve({ items, version: 'v1' })}
              fetchSlots={() => Promise.resolve([{ slot: 'north', n: items.length }])}
              paramDefaults={{ cols: 30, cell: 400 }} />);
  await screen.findByText('warning');
  const said: string[] = [];
  vi.spyOn(console, 'warn').mockImplementation((m: string) => { said.push(m); });
  let at = { clientX: 0, clientY: 0 };
  return {
    locator: (css: string) => ({
      boundingBox: async () => {
        const { x, y, width, height } = container.querySelector(css)!.getBoundingClientRect();
        return { x, y, width, height };
      },
    }),
    mouse: {
      move: async (clientX: number, clientY: number) => { at = { clientX, clientY }; },
      wheel: async (_: number, deltaY: number) => {
        fireEvent.wheel(container.querySelector('.wall-stage')!, { deltaY, ...at });
      },
    },
    waitForTimeout: async () => {},
    waitForEvent: async (_: 'console', { predicate }: { predicate: (m: { text(): string }) => boolean }) => {
      const from = said.length;
      return vi.waitFor(() => {
        const found = said.slice(from).map((text) => ({ text: () => text })).find(predicate);
        if (!found) throw new Error('nothing said yet');
        return found;
      });
    },
    getByRole: (role: 'button', options: { name: string }) => ({
      click: async () => { const el = await screen.findByRole(role, options); await act(async () => { fireEvent.click(el); }); },
    }),
  };
}

it('gets every cell of a wall opened fitted to its width on screen', async () => {
  const page = await openPage();
  await expect(assertWholeWall(page)).rejects.toThrow(/not on screen: \d+ of its 900 cells/);
  await zoomOutWhole(page);
  expect(await assertWholeWall(page)).toBe(900);
});

it('catches a wall zoomed out about its middle, which stops with rows past an edge', async () => {
  const page = await openPage();
  await page.mouse.move(STAGE.left + STAGE.width / 2, STAGE.top + STAGE.height / 2);
  for (let i = 0; i < 8; i++) await page.mouse.wheel(0, 100);
  const { shown, visible } = await cellCounts(page);
  expect(shown).toBe(900);
  expect(visible).toBeLessThan(900);
  await expect(assertWholeWall(page)).rejects.toThrow(/not on screen/);
});
