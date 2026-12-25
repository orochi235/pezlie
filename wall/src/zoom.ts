import { DEFAULT_MIN_ZOOM, zoomAt, type CanvasSize, type View } from '@weasel-js/core';
import type { WallBounds } from './clamp';

/** The camera scale zooming out stops at: weasel's, or the one a wall too big
 *  for that needs to be on screen whole. */
export function minZoomFor(bounds: WallBounds, canvas: CanvasSize): number {
  const whole = Math.min(canvas.width / bounds.w, canvas.height / bounds.h);
  return whole > 0 ? Math.min(DEFAULT_MIN_ZOOM, whole) : DEFAULT_MIN_ZOOM;
}

/** The camera a lens draws from: `cam` magnified by exactly `factor` about
 *  `aim`, whatever the camera itself may zoom to. */
export function magnify(cam: View, aim: { x: number; y: number }, factor: number): View {
  const scale = { x: Math.abs(cam.scale.x * factor), y: Math.abs(cam.scale.y * factor) };
  return zoomAt(cam, aim, factor, { min: scale, max: scale });
}
