// Images as the contract sees them: rows of brightness values under a tree of hashes.
// Leaf: SHA-256(0x00, row index as 4 bytes, row). Parent: SHA-256(0x01, left, right).
import { sha256 } from "@noble/hashes/sha2";

export const IN = 224;
export const OUT = 672;
export const REACH = 5;

export function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export class Image {
  constructor(pixels, side) {
    if (pixels.length !== side * side) throw new Error("Wrong image size");
    this.pixels = pixels;
    this.side = side;
    let level = Array.from({ length: side }, (_, y) => {
      const index = new Uint8Array(4);
      new DataView(index.buffer).setUint32(0, y);
      return sha256(concat([0], index, this.row(y)));
    });
    // Fill up to a power of two with a leaf that can never be a real row.
    const empty = sha256(Uint8Array.of(2));
    while (level.length & (level.length - 1)) level.push(empty);
    this.tree = [level];
    while (level.length > 1) {
      level = Array.from({ length: level.length / 2 }, (_, i) =>
        sha256(concat([1], level[2 * i], level[2 * i + 1])),
      );
      this.tree.push(level);
    }
  }
  get root() {
    return this.tree.at(-1)[0];
  }
  row(y) {
    return this.pixels.subarray(y * this.side, (y + 1) * this.side);
  }
  at(x, y) {
    return this.pixels[y * this.side + x];
  }
  /** The row followed by its sibling hashes, from leaf to root. */
  record(y) {
    return concat(this.row(y), ...this.tree.slice(0, -1).map((level, i) => level[(y >> i) ^ 1]));
  }
}

/** Everything the contract needs to recompute output pixel (x, y). */
export function evidence(input, output, y) {
  const cy = Math.floor(y / 3);
  const rows = [];
  for (let r = Math.max(0, cy - REACH); r <= Math.min(IN - 1, cy + REACH); r++)
    rows.push(input.record(r));
  return { rows: concat(...rows), delivered_row: output.record(y) };
}
