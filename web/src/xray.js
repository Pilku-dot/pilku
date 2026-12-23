// The X-ray: a picture inside a ring with one line for each of the 192 numbers the AI describes it with.
import { element } from "./dom.js";

const LINES = 192;
const LINE = Array.from({ length: LINES }, (_, i) => `<g transform="rotate(${(i * 360) / LINES}) translate(0 -148)"><line y2="-100" style="transition-delay:${i * 5}ms"/></g>`).join("");

function ring(values, colors) {
  const box = element("div", { className: "ring", innerHTML: `<svg viewBox="-250 -250 500 500" aria-hidden="true">${LINE}</svg>` });
  const lines = [...box.querySelectorAll("line")];
  const numbers = (all = []) => {
    const most = Math.max(...all, 1);
    lines.forEach((line, i) => line.style.setProperty("--long", 0.04 + (0.96 * (all[i] ?? 0)) / most));
  };
  numbers(values);
  colors?.forEach((name, i) => lines[i].classList.add(name));
  return { box, numbers };
}

/** An empty X-ray. `picture` takes a function that draws the picture, because it is shown twice. */
export function xray() {
  const { box, numbers } = ring();
  const lens = element("div", { className: "lens" });
  const node = element("div", { className: "xray" }, box);
  box.append(lens);
  return {
    node,
    numbers,
    picture: (draw) => lens.replaceChildren(element("div", { className: "negative" }, draw()), element("div", { className: "clear" }, draw()), element("i")),
    /** "checking", "yes", "no" or "unsure". */
    answer: (kind) => (node.dataset.answer = kind),
  };
}

/** What a fine-tuning learned: longer lines are numbers that differ more between the two kinds of pictures. */
export function learned({ fits, other }) {
  const mean = ({ count, sum }) => {
    const view = new DataView(Uint8Array.from(sum).buffer);
    return Array.from({ length: LINES }, (_, i) => view.getUint32(i * 4, true) / count);
  };
  const [a, b] = [mean(fits), mean(other)];
  const { box } = ring(a.map((x, i) => Math.sqrt(Math.abs(x - b[i]))), a.map((x, i) => (x >= b[i] ? "fits" : "other")));
  box.classList.add("small");
  return box;
}
