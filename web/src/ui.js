// Small page helpers shared by the tool and the example.
import { OUT } from "./image.js";

export async function bytes(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error("Couldn’t load the photo. Reload the page.");
  return new Uint8Array(await response.arrayBuffer());
}

export function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

export function button(label, className, onclick) {
  return element("button", { type: "button", className, onclick }, label);
}

export function text(content, className = "") {
  return element("p", { className }, content);
}

export function closeUp(x, y, value, width = OUT, height = OUT) {
  const canvas = element("canvas", { width: 231, height: 231 });
  const context = canvas.getContext("2d");
  for (let v = 0; v < 11; v++)
    for (let u = 0; u < 11; u++) {
      const [px, py] = [x + u - 5, y + v - 5];
      const level = px >= 0 && py >= 0 && px < width && py < height ? value(px, py) : 0;
      context.fillStyle = `rgb(${level} ${level} ${level})`;
      context.fillRect(u * 21, v * 21, 21, 21);
    }
  context.strokeStyle = "#ff4a2e";
  context.lineWidth = 3;
  context.strokeRect(5 * 21 - 1, 5 * 21 - 1, 23, 23);
  return canvas;
}
