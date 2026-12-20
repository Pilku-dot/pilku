import { readFileSync } from "node:fs";
import { IN, OUT, Image } from "../web/src/image.js";

const read = (name) => new Uint8Array(readFileSync(new URL(`../fixtures/${name}.bin`, import.meta.url)));
export const model = read("model");
export const input = new Image(read("input"), IN);
export const honest = new Image(read("honest"), OUT);
export const fake = new Image(read("fake"), OUT);
