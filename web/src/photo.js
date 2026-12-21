// Cuts a photo of any shape into the 224 x 224 squares the contract can judge.
// Neighboring tiles overlap by the model's reach, so every visible pixel gets
// its full surroundings and the joined result has no seams.
import { IN, Image, OUT, REACH } from "./image.js";

const STEP = IN - 2 * REACH;
export const MAX_SIDE = 5 * STEP;

// Mirror positions outside the photo without repeating the edge pixel.
function mirror(i, length) {
  if (length === 1) return 0;
  const period = 2 * (length - 1);
  const n = Math.abs(i) % period;
  return Math.min(n, period - n);
}

/** Takes RGBA pixels. Returns the brightness tiles, left to right and top to bottom. */
export function split(rgba, width, height) {
  const columns = Math.ceil(width / STEP);
  const tiles = [];
  for (let top = -REACH; top + REACH < height; top += STEP)
    for (let left = -REACH; left + REACH < width; left += STEP) {
      const pixels = new Uint8Array(IN * IN);
      for (let y = 0, n = 0; y < IN; y++) {
        const row = mirror(top + y, height) * width;
        for (let x = 0; x < IN; x++, n++) {
          const i = 4 * (row + mirror(left + x, width));
          pixels[n] = Math.round(0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]);
        }
      }
      tiles.push(new Image(pixels, IN));
    }
  return { width: 3 * width, height: 3 * height, columns, tiles };
}

/** Finds the tile that holds a pixel of the enlarged photo, and the position inside it. */
export function locate({ columns }, x, y) {
  const column = Math.floor(x / (3 * STEP));
  const row = Math.floor(y / (3 * STEP));
  return {
    index: row * columns + column,
    x: x - 3 * (column * STEP - REACH),
    y: y - 3 * (row * STEP - REACH),
  };
}

/** Joins the enlarged tiles into one brightness image. */
export function join(photo, outputs) {
  const { width, height, columns } = photo;
  const pixels = new Uint8Array(width * height);
  outputs.forEach((output, index) => {
    const left = 3 * STEP * (index % columns);
    const top = 3 * STEP * Math.floor(index / columns);
    const right = Math.min(width, left + 3 * STEP);
    for (let y = top; y < Math.min(height, top + 3 * STEP); y++) {
      const from = (y - top + 3 * REACH) * OUT + 3 * REACH;
      pixels.set(output.pixels.subarray(from, from + right - left), y * width + left);
    }
  });
  return pixels;
}

/** Puts the enlarged brightness into an ordinary color enlargement, in place. */
export function tint(rgba, brightness) {
  for (let i = 0, n = 0; n < brightness.length; i += 4, n++) {
    const change = brightness[n] - (0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]);
    rgba[i] += change;
    rgba[i + 1] += change;
    rgba[i + 2] += change;
  }
}
