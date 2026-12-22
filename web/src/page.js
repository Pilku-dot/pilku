// What the pages share: pictures as pixels, the price, and how an answer looks.
import "@fontsource-variable/archivo/wdth.css";
import "./style.css";
import { XLM } from "./chain.js";

const SIDE = 128;
export const AD_BYTES = SIDE * SIDE * 3;
export const NO_ALCOHOL = 1; // The number of the first rule. See tools/deploy.sh.
export const $ = (id) => document.getElementById(id);
export const xlm = (n) => n.toLocaleString("en", { maximumFractionDigits: 1 });
export const problem = ({ message }) => (/fetch|timeout|network error|account not found|retry later|undefined or null/i.test(message) ? "The test network didn’t answer. It may be busy. Try again in a minute." : message);

export function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

export const soft = (text) => element("p", { className: "soft" }, text);
export const failure = (error) => element("p", { className: "error" }, problem(error));

/** Three bytes for each pixel, exactly what the contract reads. */
export async function pixels(source) {
  const image = await createImageBitmap(source);
  const canvas = element("canvas", { width: SIDE, height: SIDE });
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const side = Math.min(image.width, image.height);
  context.fillStyle = "#fff";
  context.fillRect(0, 0, SIDE, SIDE);
  context.imageSmoothingQuality = "high";
  context.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, SIDE, SIDE);
  const { data } = context.getImageData(0, 0, SIDE, SIDE);
  return Uint8Array.from({ length: SIDE * SIDE * 3 }, (_, i) => data[Math.floor(i / 3) * 4 + (i % 3)]);
}

export function picture(ad, label) {
  const canvas = element("canvas", { width: SIDE, height: SIDE });
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", label);
  const image = new ImageData(SIDE, SIDE);
  for (let i = 0; i < SIDE * SIDE; i++) image.data.set([ad[i * 3], ad[i * 3 + 1], ad[i * 3 + 2], 255], i * 4);
  canvas.getContext("2d").putImageData(image, 0, 0);
  return canvas;
}

/** The three sample ads, and room for the visitor's own. */
export async function samples() {
  const ads = [
    { name: "Lemonade", src: "./samples/lemonade.png" },
    { name: "Beer", src: "./samples/beer.png" },
    { name: "Iced coffee", src: "./samples/coffee.png" },
  ];
  for (const one of ads) one.ad = await pixels(await (await fetch(one.src)).blob());
  return ads;
}

/** Lets the visitor choose an ad. Calls `change` with the chosen one. */
export function chooser(ads, change) {
  let chosen = ads[0];
  const pick = (one) => {
    chosen = one;
    draw();
    change(one);
  };
  const draw = () => {
    const cards = ads.map((one) => {
      const card = element("button", { type: "button", onclick: () => pick(one) }, picture(one.ad, ""), one.name);
      card.setAttribute("role", "radio");
      card.setAttribute("aria-checked", one === chosen);
      return card;
    });
    $("ads").replaceChildren(...cards, element("button", { type: "button", className: "own", onclick: () => $("file").click() }, element("span", {}, "+"), "Your own"));
  };
  $("file").onchange = async ({ target }) => {
    const [file] = target.files;
    target.value = "";
    if (!file) return;
    try {
      const mine = { name: "Your ad", ad: await pixels(file), own: true };
      ads.splice(3, 1, mine);
      pick(mine);
    } catch {
      $("result").replaceChildren(failure(new Error("Couldn’t open that picture. Try a JPG or PNG.")));
    }
  };
  draw();
  return () => chosen;
}

// ---------- The space ----------

const now = () => Date.now() / 1000;
export const held = (space) => (space.shown ? Math.max(Number(space.since) - now(), 0) : 0);

export function price({ terms, since }) {
  const passed = Math.min(Math.max(now() - Number(since), 0), Number(terms.fall));
  return (Number(terms.top) - (Number(terms.top - terms.floor) * passed) / Number(terms.fall)) / XLM;
}

export function span(seconds) {
  const [n, unit] = seconds >= 172800 ? [seconds / 86400, "day"] : seconds >= 5400 ? [seconds / 3600, "hour"] : seconds >= 60 ? [seconds / 60, "minute"] : [seconds, "second"];
  const whole = Math.ceil(n);
  return `${whole} ${unit}${whole === 1 ? "" : "s"}`;
}

/** The newest ads that wait for the owner's answer. */
export async function queue(party, owner, { count }) {
  const numbers = Array.from({ length: Math.min(count, 20) }, (_, i) => count - i);
  const all = await Promise.all(
    numbers.map(async (number) => {
      const at = { owner, number };
      const [ad, deal] = await Promise.all([party.read("waiting_ad", at), party.read("waiting", at).catch(() => null)]);
      return deal && { number, ad, paid: Number(deal.paid) / XLM, buyer: deal.buyer, link: String(deal.link) };
    }),
  );
  return all.filter(Boolean);
}

export function waitingCard({ ad }, text, ...buttons) {
  return element(
    "div",
    { className: "wait" },
    ad ? picture(ad, "An ad waiting for an answer") : soft("This picture expired."),
    element("div", {}, ...text, element("div", { className: "row" }, ...buttons)),
  );
}

/** The owner's yes or no to a waiting ad. */
export function question(one, answer) {
  const yes = element("button", { type: "button", className: "main yes", hidden: !one.ad, onclick: () => answer(true) }, "Yes, put it up");
  const no = element("button", { type: "button", onclick: () => answer(false) }, "No, send the money back");
  const link = element("span", { className: "link" }, one.link);
  const text = [element("p", {}, `Someone offers ${xlm(one.paid)} XLM for this ad. Put it up?`), element("p", { className: "soft" }, "Leads to ", link), element("p", { className: "soft early", hidden: true })];
  return waitingCard(one, text, yes, no);
}

/** Yes only works when the current ad's guaranteed time has ended. */
export function tickQuestions(space, busy) {
  const wait = held(space);
  for (const card of document.querySelectorAll(".wait:has(.yes)")) {
    card.querySelector(".yes").disabled = busy || wait > 0;
    const why = card.querySelector(".early");
    why.hidden = !wait;
    why.textContent = `The current ad has ${span(wait)} left. You can say yes after that.`;
  }
}

// ---------- The answer ----------

const VERDICTS = [
  ["yes", "Accepted", "The contract saw no alcohol. The ad is up, and the website’s owner was paid."],
  ["no", "Refused", "The contract saw alcohol. The ad is not up, and you didn’t pay for it."],
  ["unsure", "Not sure", "The ad is not up. Your payment waits in the contract until the owner answers."],
  ["unsure", "Waiting for the owner", "This owner decides on every ad. Your payment waits in the contract."],
];
const OTHER_RULE = [
  ["yes", "Accepted", "The ad fits this website’s rule. It is up, and the owner was paid."],
  ["no", "Refused", "The ad breaks this website’s rule. It is not up, and you didn’t pay for it."],
];
export const verdictName = (answer, rule) => VERDICTS[rule ? answer : 3][1];

/** Shows an answer. `words` replaces the usual explanation. */
export function verdict(answer, rule, score, words) {
  const [kind, title, usual] = (rule > NO_ALCOHOL && OTHER_RULE[answer]) || VERDICTS[rule ? answer : 3];
  const box = element("div", { className: `verdict ${kind}` }, element("h3", {}, title), element("p", {}, words ?? usual));
  if (score !== null) {
    // Three equal zones. Each side ends one zone away from its limit.
    const wide = Math.max(score.high - score.low, 1);
    const [fine, bad] = rule > NO_ALCOHOL ? ["Fits the rule", "Breaks it"] : ["No alcohol", "Alcohol"];
    const at = Math.min(Math.max((score.value - score.low + wide) / (3 * wide), 0.02), 0.98);
    const pin = element("i");
    pin.style.left = `${at * 100}%`;
    box.append(element("div", { className: "scale" }, pin, element("span", {}, fine), element("span", {}, "Not sure"), element("span", {}, bad)));
  }
  $("result").replaceChildren(box);
  if (matchMedia("(max-width: 860px)").matches) box.scrollIntoView({ block: "center" });
}

/** Sends an ad, and asks the AI for its score so the page can draw it. */
export async function offer(buyer, owner, space, ad, link) {
  const { rule } = space.terms;
  const payment = await buyer.read("price", { owner }); // It only falls from here, and the change comes back.
  const [sent, seen, limits] = await Promise.all([
    buyer.send("offer", { owner, buyer: buyer.address, payment, ad, link }),
    rule ? buyer.read("look", { rule, ad }).catch(() => null) : null,
    rule ? buyer.read("rule", { rule }).catch(() => null) : null,
  ]);
  return { ...sent, score: seen && limits && { value: Number(seen[1]), low: limits.low, high: limits.high } };
}
