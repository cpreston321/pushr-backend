/**
 * Re-pads a logo so it sits inside the round avatar with breathing room.
 *
 * Every client draws a sender's logo cropped to a circle. Artwork on a plain
 * square (an app icon, a mark on white) usually runs close to its edges, so
 * the circle clips it or leaves it touching the rim. This finds the artwork
 * on that plain background and redraws it centred at a set size, on the same
 * background, so it reads the same everywhere the logo URL is shown.
 *
 * Left alone, returning null: photos and busy artwork (no plain border),
 * marks that are already a disc (`logoShape` 'circle'), and logos whose
 * artwork already sits at about the right size.
 *
 * Pure and runtime-free so it can be tested directly; decoding and encoding
 * live in `convex/logoColor.ts`.
 */

export type Rgba = { data: ArrayLike<number>; width: number; height: number };

/** Side of the framed square, in pixels. */
export const FRAME_SIZE = 512;

/**
 * The artwork's box must fit within this share of the circle's diameter, and
 * its diagonal within `DIAGONAL`, so a wide wordmark and a square glyph both
 * clear the rim.
 */
const SIDE = 0.66;
const DIAGONAL = 0.84;

/** Artwork already within this factor of the target is left as it is. */
const CLOSE_ENOUGH = 0.1;

const MAX_ENLARGE = 3;

/** Share of the border that must be background for the logo to count as "on a plain square". */
const PLAIN_BORDER = 0.9;

/** Below this alpha a pixel is see-through. */
const CLEAR = 24;

export function frameLogo(img: Rgba): Rgba | null {
  const { data, width: w, height: h } = img;
  if (w < 32 || h < 32) return null;
  const px = (x: number, y: number) => {
    const i = (y * w + x) * 4;
    return [data[i], data[i + 1], data[i + 2], data[i + 3]] as const;
  };

  const inset = Math.max(1, Math.round(Math.min(w, h) * 0.01));
  const corners = [px(inset, inset), px(w - 1 - inset, inset), px(inset, h - 1 - inset), px(w - 1 - inset, h - 1 - inset)];
  const clear = corners.every((c) => c[3] < CLEAR);
  const bg = corners[0];
  const isBg = clear
    ? (p: readonly number[]) => p[3] < CLEAR
    : (p: readonly number[]) =>
        p[3] >= 200 && Math.abs(p[0] - bg[0]) + Math.abs(p[1] - bg[1]) + Math.abs(p[2] - bg[2]) <= 48;
  if (!corners.every(isBg)) return null;

  // The whole border, not just the corners: a photo of a wall can have four
  // matching corners and still be a photo.
  let border = 0;
  let plain = 0;
  const step = Math.max(1, Math.floor(Math.min(w, h) / 128));
  for (let x = 0; x < w; x += step) {
    for (const y of [inset, h - 1 - inset]) {
      border++;
      if (isBg(px(x, y))) plain++;
    }
  }
  for (let y = 0; y < h; y += step) {
    for (const x of [inset, w - 1 - inset]) {
      border++;
      if (isBg(px(x, y))) plain++;
    }
  }
  if (plain / border < PLAIN_BORDER) return null;

  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < h; y += step) {
    for (let x = 0; x < w; x += step) {
      if (isBg(px(x, y))) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) return null;
  minX = Math.max(0, minX - step);
  minY = Math.max(0, minY - step);
  maxX = Math.min(w - 1, maxX + step);
  maxY = Math.min(h - 1, maxY + step);
  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;

  // A disc filling its square is already round; the client crops it cleanly.
  if (isDisc(px, w, h, isBg)) return null;

  const side = Math.min(w, h);
  // Enlarging more than this blurs a small mark more than its margin hurts it.
  const fit = Math.min(MAX_ENLARGE, (SIDE * side) / Math.max(bw, bh), (DIAGONAL * side) / Math.hypot(bw, bh));
  const centred = Math.abs(minX + bw / 2 - w / 2) < side * 0.04 && Math.abs(minY + bh / 2 - h / 2) < side * 0.04;
  if (w === h && centred && Math.abs(fit - 1) <= CLOSE_ENOUGH) return null;

  const out = new Uint8Array(FRAME_SIZE * FRAME_SIZE * 4);
  const fill = clear ? [0, 0, 0, 0] : [bg[0], bg[1], bg[2], 255];
  for (let i = 0; i < out.length; i += 4) out.set(fill, i);

  // Pixels per output pixel, and where the artwork lands.
  const scale = (fit * FRAME_SIZE) / side;
  const dw = Math.max(1, Math.round(bw * scale));
  const dh = Math.max(1, Math.round(bh * scale));
  const ox = Math.round((FRAME_SIZE - dw) / 2);
  const oy = Math.round((FRAME_SIZE - dh) / 2);
  for (let y = 0; y < dh; y++) {
    const sy0 = minY + (y / dh) * bh;
    const sy1 = minY + ((y + 1) / dh) * bh;
    for (let x = 0; x < dw; x++) {
      const sx0 = minX + (x / dw) * bw;
      const sx1 = minX + ((x + 1) / dw) * bw;
      const p = boxSample(data, w, h, sx0, sy0, sx1, sy1);
      const o = ((oy + y) * FRAME_SIZE + ox + x) * 4;
      if (clear) {
        out.set([p[0], p[1], p[2], p[3]].map(Math.round), o);
        continue;
      }
      // Over the fill, so a see-through edge blends into the background.
      const a = p[3] / 255;
      out.set([p[0] * a + fill[0] * (1 - a), p[1] * a + fill[1] * (1 - a), p[2] * a + fill[2] * (1 - a), 255].map(Math.round), o);
    }
  }
  return { data: out, width: FRAME_SIZE, height: FRAME_SIZE };
}

/** Is the artwork one disc touching the middle of each edge, with background in the corners? */
function isDisc(
  px: (x: number, y: number) => readonly number[],
  w: number,
  h: number,
  isBg: (p: readonly number[]) => boolean
): boolean {
  const e = Math.max(2, Math.round(Math.min(w, h) * 0.03));
  const mids = [px(w >> 1, e), px(w >> 1, h - 1 - e), px(e, h >> 1), px(w - 1 - e, h >> 1)];
  const d = Math.round(Math.min(w, h) * 0.1);
  const nearCorners = [px(d, d), px(w - 1 - d, d), px(d, h - 1 - d), px(w - 1 - d, h - 1 - d)];
  return mids.filter((p) => !isBg(p)).length >= 3 && nearCorners.every(isBg);
}

/** Mean of the source pixels under one output pixel, alpha-weighted so see-through pixels don't darken edges. */
function boxSample(data: ArrayLike<number>, w: number, h: number, x0: number, y0: number, x1: number, y1: number) {
  const xa = Math.max(0, Math.floor(x0));
  const ya = Math.max(0, Math.floor(y0));
  const xb = Math.min(w - 1, Math.max(xa, Math.ceil(x1) - 1));
  const yb = Math.min(h - 1, Math.max(ya, Math.ceil(y1) - 1));
  let r = 0;
  let g = 0;
  let b = 0;
  let a = 0;
  let n = 0;
  for (let y = ya; y <= yb; y++) {
    for (let x = xa; x <= xb; x++) {
      const i = (y * w + x) * 4;
      const al = data[i + 3];
      r += data[i] * al;
      g += data[i + 1] * al;
      b += data[i + 2] * al;
      a += al;
      n++;
    }
  }
  if (a === 0) return [0, 0, 0, 0] as const;
  return [r / a, g / a, b / a, a / n] as const;
}
