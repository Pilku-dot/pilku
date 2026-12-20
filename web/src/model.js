// The same whole-number model as contract/src/model.rs, for checking pixels in the browser.
import { IN, REACH } from "./image.js";

// [radius of the layer's output patch, kernel, channels in, channels out, shift]
const LAYERS = [
  [3, 5, 1, 64, 11],
  [2, 3, 64, 64, 14],
  [1, 3, 64, 32, 14],
  [0, 3, 32, 9, 17],
];

/** What output pixel (x, y) must be, given the model bytes and the input image. */
export function pixel(model, input, x, y) {
  const view = new DataView(model.buffer, model.byteOffset, model.byteLength);
  const cx = Math.floor(x / 3);
  const cy = Math.floor(y / 3);
  const inside = (px, py) => px >= 0 && px < IN && py >= 0 && py < IN;

  let a = new Int32Array((2 * REACH + 1) ** 2);
  for (let v = -REACH, i = 0; v <= REACH; v++)
    for (let u = -REACH; u <= REACH; u++, i++)
      if (inside(cx + u, cy + v)) a[i] = input.at(cx + u, cy + v);

  let base = 0;
  for (const [radius, k, cin, cout, shift] of LAYERS) {
    const size = 2 * radius + 1;
    const stride = size + k - 1;
    const terms = k * k * cin;
    const b = new Int32Array(size * size * cout);
    // The last layer holds the 3 x 3 sub-pixels as 9 channels. Only one is needed.
    const from = radius ? 0 : (y % 3) * 3 + (x % 3);
    const to = radius ? cout : from + 1;
    for (let v = 0; v < size; v++)
      for (let u = 0; u < size; u++) {
        if (!inside(cx + u - radius, cy + v - radius)) continue;
        for (let c = from; c < to; c++) {
          let sum = view.getInt32(base + 4 * c, true);
          let w = base + 4 * cout + 2 * c * terms;
          for (let j = 0; j < k; j++) {
            const row = ((v + j) * stride + u) * cin;
            for (let i = 0; i < k * cin; i++, w += 2) sum += a[row + i] * view.getInt16(w, true);
          }
          // Plain numbers hold these sums exactly. Bit shifts would cut them to 32 bits.
          b[(v * size + u) * cout + c] = Math.min(
            16383,
            Math.max(0, Math.floor(sum / 2 ** shift + 0.5)),
          );
        }
      }
    if (!radius) return Math.min(255, b[from]);
    a = b;
    base += cout * (4 + 2 * terms);
  }
}
