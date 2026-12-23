// What the pages share: pictures as pixels, the price, and how an answer looks.
import "@fontsource-variable/instrument-sans";
import "@fontsource-variable/martian-mono";
import "./style.css";
import { XLM, toBytes } from "./chain.js";
import { $, element, failure, nameOfSpace, problem, readable, siteLink, soft, website } from "./dom.js";
import { NO_SITE, findPicture } from "./find.js";
import { xray } from "./xray.js";

export { $, element, failure, nameOfSpace, problem, readable, siteLink, soft, website };

const SIDE = 128;
export const AD_BYTES = SIDE * SIDE * 3;
// The numbers of the first rules. See tools/deploy.sh.
export const NO_ALCOHOL = 1;
export const GENERAL = 2; // The AI that owners fine-tune.
/** The rule that decides in a space. 0 is the owner. A fine-tuning uses the general AI. */
export const ruleOf = ({ terms: { judge } }) => ({ Owner: 0, Rule: judge.values?.[0], Taste: GENERAL })[judge.tag];
export const xlm = (n) => n.toLocaleString("en", { maximumFractionDigits: 1 });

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
  const apart = $("samples"); // Some pages keep the samples apart, and choose none of them.
  let chosen = apart ? undefined : ads[0];
  const pick = (one) => {
    chosen = one;
    draw();
    change(one);
  };
  const draw = () => {
    const card = (one) => {
      const card = element("button", { type: "button", onclick: () => pick(one) }, picture(one.ad, ""), one.name);
      card.setAttribute("role", "radio");
      card.setAttribute("aria-checked", one === chosen);
      return card;
    };
    apart?.replaceChildren(...ads.filter(({ own }) => !own).map(card));
    $("ads").replaceChildren(...ads.filter(({ own }) => own || !apart).map(card), element("button", { type: "button", className: "own", onclick: () => $("file").click() }, element("span", {}, "+"), "Your own"));
  };
  $("file").onchange = async ({ target }) => {
    const [file] = target.files;
    target.value = "";
    if (!file) return;
    try {
      const mine = { name: "Your ad", ad: await pixels(file), own: true };
      const old = ads.findIndex(({ own }) => own);
      ads.splice(old < 0 ? ads.length : old, 1, mine);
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

/** Tries again once: a server can be a moment behind the ledger. */
const pictureOf = (owner, space, ad) =>
  findPicture(owner, space, ad)
    .catch(() => null)
    .then(async (found) => found ?? (await new Promise((done) => setTimeout(done, 1500)), findPicture(owner, space, ad)))
    .catch(() => null);

/** The ad that is up, drawn. */
export async function current(party, owner, space) {
  const up = await party.read("ad", { owner, space });
  const ad = up && (await pictureOf(owner, space, up));
  return { up, drawn: ad ? picture(ad, "The current ad") : element("span", {}, up ? "Couldn’t read the picture" : "This ad space is free") };
}

/** The newest ads that wait for the owner's answer. */
export async function waiting(party, owner, space, { count }) {
  const numbers = Array.from({ length: Math.min(count, 20) }, (_, i) => count - i);
  const all = await Promise.all(numbers.map((number) => party.read("waiting", { owner, space, number }).then((deal) => ({ number, ...deal }), () => null)));
  return all.filter(Boolean);
}

/** The same ads with their pictures. */
export async function queue(party, owner, space, about) {
  const all = await waiting(party, owner, space, about);
  return Promise.all(all.map(async ({ number, ad, paid, buyer }) => ({ number, ad: await pictureOf(owner, space, ad), paid: Number(paid) / XLM, buyer, link: String(ad.link) })));
}

/** Sends the owner's answer. A yes brings the picture again, so it can be read for one more week. */
export function reply(party, space, { number, ad }, yes) {
  const which = { owner: party.address, space, number };
  return yes ? party.send("accept", { ...which, picture: toBytes(ad) }) : party.send("decline", which);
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
  const site = one.link === NO_SITE ? ["It has no website, so a click does nothing."] : ["A click opens ", element("span", { className: "link" }, one.link)];
  const text = [element("p", {}, `Someone offers ${xlm(one.paid)} XLM for this ad. Put it up?`), element("p", { className: "soft" }, ...site), element("p", { className: "soft early", hidden: true })];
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

/** Scrolls only if part of the answer is out of sight. */
const bring = () => $("result").scrollIntoView({ block: "nearest", behavior: "smooth" });

let view; // The X-ray of the picture that was asked about last.

/** Shows a picture under the X-ray while the contract looks at it. Without a rule no AI looks, so there is none. */
export function checking(ad, text, rule = GENERAL) {
  const busy = element("p", { className: "busy" }, text);
  view = undefined;
  if (!rule) return $("result").replaceChildren(busy);
  view = xray();
  view.picture(() => picture(ad, ""));
  view.answer("checking");
  $("result").replaceChildren(view.node, busy);
  bring();
}

/** Draws the numbers the AI describes the picture with. If they don't arrive the ring stays empty. */
export function trace(party, rule, ad) {
  const { numbers } = view;
  party.read("see", { rule, picture: ad }).then(numbers, () => {});
}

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
  view?.answer(kind);
  if (view?.node.isConnected) view.node.nextSibling.replaceWith(box); // The ring keeps moving.
  else $("result").replaceChildren(...(view ? [view.node] : []), box);
  bring();
}

/** What an owner's fine-tuning says about a picture. The score is turned around to fit `verdict`. */
export async function judged(party, owner, taste, ad) {
  const [answer, score] = await party.read("ask", { owner, taste, picture: ad });
  return { answer, score: { value: -Number(score), low: -250, high: 250 } }; // SURE in contract/src/taste.rs.
}

/** What a rule says about a picture. */
export async function looked(party, rule, ad) {
  const [{ low, high }, [answer, value]] = await Promise.all([party.read("rule", { rule }), party.read("look", { rule, ad })]);
  return { answer, score: { value: Number(value), low, high } };
}

/** Sends an ad, and asks the AI for its score so the page can draw it. */
export async function offer(buyer, owner, space, { terms: { judge } }, ad, link) {
  const payment = await buyer.read("price", { owner, space }); // It only falls from here, and the change comes back.
  if (judge.tag !== "Owner") trace(buyer, ruleOf({ terms: { judge } }), ad);
  const asking = { Owner: () => null, Rule: (rule) => looked(buyer, rule, ad), Taste: (taste) => judged(buyer, owner, taste, ad) }[judge.tag];
  const [sent, seen] = await Promise.all([
    buyer.send("offer", { owner, space, buyer: buyer.address, payment, ad, link }),
    Promise.resolve(asking(...(judge.values ?? []))).catch(() => null),
  ]);
  return { ...sent, score: seen && seen.score };
}
