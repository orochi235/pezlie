// Puts the whole wall on screen in a Playwright page, and checks that it is there.

/** More than enough wheel events, at a tenth each, to go from the width the
 *  wall opens fitted to down to the scale where all of it fits. */
const ZOOM_OUTS = 12;
const REPORT = '[wall] cache failure report';

/** Wheels out about the stage's top left corner, where a fitted wall opens. A
 *  zoom holds the point under the pointer still, so about any other it can
 *  stop with part of the wall past an edge. */
export async function zoomOutWhole(page) {
  const stage = await page.locator('.wall-stage').boundingBox();
  await page.mouse.move(Math.ceil(stage.x), Math.ceil(stage.y));
  for (let i = 0; i < ZOOM_OUTS; i++) {
    await page.mouse.wheel(0, 100);
    await page.waitForTimeout(30);
  }
}

/** How many cells the selection shows, and how many of them are on screen, as
 *  the wall's own cache report counts them. Asking resets the image caches. */
export async function cellCounts(page) {
  const said = page.waitForEvent('console', { predicate: (m) => m.text().startsWith(REPORT), timeout: 30_000 });
  await page.getByRole('button', { name: 'Cache failure' }).click();
  const { cells } = JSON.parse((await said).text().slice(REPORT.length));
  await page.getByRole('button', { name: 'Dismiss' }).click();
  return { shown: cells.shown, visible: cells.visible };
}

/** Throws unless every cell is on screen: a figure for the whole wall taken
 *  over part of it is a figure for something else. */
export async function assertWholeWall(page) {
  const { shown, visible } = await cellCounts(page);
  if (shown === 0 || visible !== shown) {
    throw new Error(`the whole wall is not on screen: ${visible} of its ${shown} cells are`);
  }
  return shown;
}
