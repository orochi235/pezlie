import { describe, expect, it } from 'vitest';
import { magnify, minZoomFor } from '../src/zoom';

const CANVAS = { width: 1600, height: 1000 };

describe('minZoomFor', () => {
  it('stops where a million-cell wall is on screen whole', () => {
    const side = Math.ceil(Math.sqrt(1_114_112)) * 36 - 4;
    const min = minZoomFor({ w: side, h: side }, CANVAS);
    expect(min).toBeCloseTo(1000 / side, 10);
    expect(side * min).toBeLessThanOrEqual(1000 + 1e-9);
  });

  it('leaves a wall that already fits weasel\'s own limit, and one with no size', () => {
    expect(minZoomFor({ w: 1000, h: 800 }, CANVAS)).toBe(0.1);
    expect(minZoomFor({ w: 0, h: 0 }, CANVAS)).toBe(0.1);
    expect(minZoomFor({ w: 1000, h: 800 }, { width: 0, height: 0 })).toBe(0.1);
  });
});

describe('magnify', () => {
  it.each([[4, 6], [0.03, 2], [1, 32]])('draws a wall at %s exactly %s times larger, holding the aim', (scale, factor) => {
    const cam = { x: 50, y: 20, scale: { x: scale, y: scale } };
    const aim = { x: 300, y: 200 };
    const out = magnify(cam, aim, factor);
    expect(out.scale.x).toBeCloseTo(scale * factor, 10);
    expect(out.scale.y).toBeCloseTo(scale * factor, 10);
    expect(out.x + aim.x / out.scale.x).toBeCloseTo(cam.x + aim.x / scale, 6);
    expect(out.y + aim.y / out.scale.y).toBeCloseTo(cam.y + aim.y / scale, 6);
  });
});
