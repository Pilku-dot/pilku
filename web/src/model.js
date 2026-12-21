// The same whole-number model as contract/src/model.rs, for checking pixels in the browser.
import { IN, REACH } from "./image.js";

const PATCH = 2 * REACH + 1;
const C = 32; // Hidden values per position.
const FIRST = 4 + 2 * 9;
const MIDDLE = 4 + 9 * C;
const DIRECT = 4 + 2 * 25;
const LAST = DIRECT + 2 * 9 * C;
export const MODEL_BYTES = C * FIRST + (REACH - 2) * C * MIDDLE + 9 * LAST;

const inside = (i) => Math.min(IN - 1, Math.max(0, i));
const scale = (sum, shift) => Math.min(255, Math.max(0, (sum + (1 << (shift - 1))) >> shift));

/** What output pixel (x, y) must be, given the model bytes and the input image. */
export function pixel(model, input, x, y) {
  const view = new DataView(model.buffer, model.byteOffset, model.byteLength);
  const signed = new Int8Array(model.buffer, model.byteOffset, model.byteLength);
  const cx = Math.floor(x / 3);
  const cy = Math.floor(y / 3);

  // Positions outside the image repeat the nearest pixel on its edge.
  const patch = new Uint8Array(PATCH * PATCH);
  for (let v = 0, i = 0; v < PATCH; v++)
    for (let u = 0; u < PATCH; u++, i++) patch[i] = input.at(inside(cx + u - REACH), inside(cy + v - REACH));

  let side = PATCH - 2;
  let values = new Uint8Array(side * side * C);
  for (let c = 0; c < C; c++)
    for (let v = 0; v < side; v++)
      for (let u = 0; u < side; u++) {
        let sum = view.getInt32(c * FIRST, true);
        for (let i = 0; i < 9; i++)
          sum += patch[(v + Math.floor(i / 3)) * PATCH + u + (i % 3)] * view.getInt16(c * FIRST + 4 + 2 * i, true);
        values[(v * side + u) * C + c] = scale(sum, 12);
      }

  let base = C * FIRST;
  while (side > 3) {
    const out = side - 2;
    const next = new Uint8Array(out * out * C);
    for (let c = 0; c < C; c++, base += MIDDLE) {
      const bias = view.getInt32(base, true);
      for (let v = 0; v < out; v++)
        for (let u = 0; u < out; u++) {
          let sum = bias;
          for (let j = 0, w = base + 4; j < 3; j++) {
            const row = ((v + j) * side + u) * C;
            for (let i = 0; i < 3 * C; i++, w++) sum += values[row + i] * signed[w];
          }
          next[(v * out + u) * C + c] = scale(sum, 7);
        }
    }
    values = next;
    side = out;
  }

  // The last layer makes 3 x 3 pixels. Only one is needed.
  base += ((y % 3) * 3 + (x % 3)) * LAST;
  let sum = view.getInt32(base, true);
  for (let i = 0; i < 25; i++)
    sum += patch[(REACH - 2 + Math.floor(i / 5)) * PATCH + REACH - 2 + (i % 5)] * view.getInt16(base + 4 + 2 * i, true);
  for (let i = 0; i < 9 * C; i++) sum += values[i] * view.getInt16(base + DIRECT + 2 * i, true);
  return scale(sum, 12);
}
