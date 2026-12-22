import "@fontsource-variable/archivo/wdth.css";
import "./style.css";
import { ANSWERS, XLM, account, contractUrl, toBytes, txUrl } from "./chain.js";

const SIDE = 128;
const TERMS = { top: BigInt(50 * XLM), floor: BigInt(5 * XLM), fall: 600n }; // Ten minutes from 50 to 5 XLM.
const LOW = -56669; // Same limits as contract/src/model.rs, to draw the scale.
const HIGH = 12390;
const $ = (id) => document.getElementById(id);
const xlm = (n) => n.toLocaleString("en", { maximumFractionDigits: 1 });
const problem = (error) => (/fetch|timeout|network error/i.test(error.message) ? "Couldn’t reach the test network. Check your connection and try again." : error.message);

const choices = [
  { name: "Lemonade", src: "./samples/lemonade.png" },
  { name: "Beer", src: "./samples/beer.png" },
  { name: "Iced coffee", src: "./samples/coffee.png" },
];
let chosen = choices[0];
let buyer, owner, space;

function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

// ---------- Ads as pixels: three bytes each, exactly what the contract reads ----------

async function pixels(source) {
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

function picture(ad, label) {
  const canvas = element("canvas", { width: SIDE, height: SIDE });
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", label);
  const image = new ImageData(SIDE, SIDE);
  for (let i = 0; i < SIDE * SIDE; i++) image.data.set([ad[i * 3], ad[i * 3 + 1], ad[i * 3 + 2], 255], i * 4);
  canvas.getContext("2d").putImageData(image, 0, 0);
  return canvas;
}

// ---------- Choosing ----------

function drawChoices() {
  const cards = choices.map((choice) => {
    const card = element("button", { type: "button", onclick: () => pick(choice) }, picture(choice.ad, ""), choice.name);
    card.setAttribute("role", "radio");
    card.setAttribute("aria-checked", choice === chosen);
    return card;
  });
  const own = element("button", { type: "button", className: "own", onclick: () => $("file").click() }, element("span", {}, "+"), "Your own");
  $("ads").replaceChildren(...cards, own);
}

function pick(choice) {
  chosen = choice;
  $("result").replaceChildren(...(choice.own ? [element("p", { className: "soft" }, "If you offer this picture, it becomes public on the test network.")] : []));
  drawChoices();
}

$("file").onchange = async ({ target }) => {
  const [file] = target.files;
  target.value = "";
  if (!file) return;
  try {
    const mine = { name: "Your ad", ad: await pixels(file), own: true };
    choices.splice(3, 1, mine);
    pick(mine);
  } catch {
    $("result").replaceChildren(element("p", { className: "error" }, "Couldn’t open that picture. Try a JPG or PNG."));
  }
};

// ---------- What the contract holds ----------

function price() {
  const passed = Math.min(Math.max(Date.now() / 1000 - Number(space.since), 0), Number(space.fall));
  return (Number(space.top) - (Number(space.top - space.floor) * passed) / Number(space.fall)) / XLM;
}

function tick() {
  if (!space) return;
  const now = price();
  const floor = Number(space.floor) / XLM;
  $("price").textContent = `${now.toFixed(1)} XLM`;
  $("falls").textContent = now > floor ? `falling to ${xlm(floor)} until someone takes it` : "the lowest price";
  for (const node of document.querySelectorAll("[data-paid]")) {
    const early = Number(node.dataset.paid) < now;
    node.querySelector(".yes").disabled = early || busy;
    node.querySelector(".early").hidden = !early;
  }
}

async function refresh() {
  space = await owner.read("space", { owner: owner.address });
  const [ad, mine, theirs, ...waiting] = await Promise.all([
    owner.read("ad", { owner: owner.address }),
    buyer.balance(),
    owner.balance(),
    ...Array.from({ length: space.count }, async (_, i) => {
      const at = { owner: owner.address, number: i + 1 };
      const [ad, deal] = await Promise.all([owner.read("waiting_ad", at), owner.read("waiting", at).catch(() => null)]);
      return deal && { number: i + 1, ad, paid: Number(deal.paid) / XLM };
    }),
  ]);
  const queue = waiting.filter(Boolean);
  $("ad").replaceChildren(ad ? picture(ad, "The current ad") : element("span", {}, "This ad space is free"));
  $("money-buyer").textContent = xlm(mine);
  $("money-owner").textContent = xlm(theirs);
  $("money-held").textContent = xlm(queue.reduce((sum, w) => sum + w.paid, 0));
  $("ai").checked = space.ai;
  $("remove").hidden = !ad;
  $("waiting").replaceChildren(...(queue.length ? queue.map(waitingAd) : [element("p", { className: "soft" }, "No ads are waiting for an answer.")]));
  tick();
}

function waitingAd({ number, ad, paid }) {
  const answer = (yes) => act(() => owner.send("answer", { owner: owner.address, number, yes }), yes ? "The owner said yes" : "The owner said no", () => $("result").replaceChildren());
  const card = element(
    "div",
    { className: "wait" },
    ad ? picture(ad, "An ad waiting for an answer") : element("p", { className: "soft" }, "This picture expired."),
    element(
      "div",
      {},
      element("p", {}, `Someone offers ${xlm(paid)} XLM for this ad. Put it up?`),
      element("div", { className: "row" }, element("button", { type: "button", className: "main yes", onclick: () => answer(true) }, "Yes, put it up"), element("button", { type: "button", onclick: () => answer(false) }, "No, send the money back")),
      element("p", { className: "soft early", hidden: true }, "The price is above this offer right now. You can say yes when it falls."),
    ),
  );
  if (ad) card.dataset.paid = paid;
  else card.querySelector(".yes").hidden = true;
  return card;
}

// ---------- Actions ----------

let busy = false;
function lock(on) {
  busy = on;
  for (const node of document.querySelectorAll(".panel button, .owner button, #ai")) node.disabled = on;
}

/** Runs one transaction, logs it and redraws. */
async function act(send, label, done) {
  if (busy) return;
  lock(true);
  try {
    await ready;
    const sent = await send();
    $("record").hidden = false;
    const link = txUrl(sent.hash);
    const code = `${sent.hash.slice(0, 8)}…`;
    $("log").prepend(element("li", {}, element("span", {}, typeof label === "function" ? label(sent) : label), link ? element("a", { href: link, target: "_blank", rel: "noreferrer" }, code) : element("code", {}, code)));
    done?.(sent);
    await refresh();
  } catch (error) {
    $("result").replaceChildren(element("p", { className: "error" }, problem(error)));
    $("ai").checked = space?.ai ?? true;
  } finally {
    lock(false);
    tick();
  }
}

const VERDICTS = {
  yes: ["Accepted", "The contract saw no alcohol. The ad is up, and the website’s owner was paid."],
  no: ["Refused", "The contract saw alcohol. The ad is not up, and you didn’t pay for it."],
  unsure: ["Not sure", "The ad is not up. Your payment waits in the contract until the owner answers."],
  owner: ["Waiting for the owner", "The AI is off, so the owner decides. Your payment waits in the contract."],
};

function verdict(kind, score) {
  const [title, words] = VERDICTS[kind];
  const box = element("div", { className: `verdict ${kind}` }, element("h3", {}, title), element("p", {}, words));
  if (score !== null) {
    // Three equal zones. Each side saturates one zone-width of points away from its limit.
    const wide = HIGH - LOW;
    const at = Math.min(Math.max((score - LOW + wide) / (3 * wide), 0.02), 0.98);
    const pin = element("i");
    pin.style.left = `${at * 100}%`;
    box.append(element("div", { className: "scale" }, pin, element("span", {}, "No alcohol"), element("span", {}, "Not sure"), element("span", {}, "Alcohol")));
  }
  $("result").replaceChildren(box);
  if (matchMedia("(max-width: 860px)").matches) box.scrollIntoView({ block: "center" });
}

$("offer").onclick = () => {
  const { ad, name } = chosen;
  let score = null;
  $("result").replaceChildren(element("p", { className: "busy" }, "The contract is looking at the ad"));
  act(
    async () => {
      const call = { owner: owner.address, buyer: buyer.address, pay: space.top, ad: toBytes(ad) };
      const [sent, seen] = await Promise.all([buyer.send("offer", call), space.ai ? buyer.read("look", { ad: toBytes(ad) }) : null]);
      score = seen && Number(seen[1]);
      return sent;
    },
    ({ value }) => `${name}: ${space.ai ? VERDICTS[ANSWERS[value]][0].toLowerCase() : "waiting for the owner"}`,
    ({ value }) => verdict(space.ai ? ANSWERS[value] : "owner", score),
  );
};
$("ai").onchange = ({ target }) => act(() => owner.send("set_ai", { owner: owner.address, ai: target.checked }), target.checked ? "The owner turned the AI on" : "The owner turned the AI off");
$("remove").onclick = () => act(() => owner.send("remove", { owner: owner.address }), "The owner took the ad down", () => $("result").replaceChildren());

// ---------- Start ----------

async function prepare() {
  [buyer, owner] = await Promise.all([account("buyer"), account("owner")]);
  const open = await owner.read("space", { owner: owner.address }).catch(() => null);
  if (!open) await owner.send("open", { owner: owner.address, ...TERMS, ai: true });
  await refresh();
  $("ai").disabled = false;
}

for (const choice of choices) choice.ad = await pixels(await (await fetch(choice.src)).blob());
drawChoices();
if (contractUrl) Object.assign($("contract"), { href: contractUrl, hidden: false });
const start = () => prepare().catch((error) => { ready = null; throw error; });
let ready = start();
ready.catch((error) => {
  $("falls").textContent = "";
  $("result").replaceChildren(element("p", { className: "error" }, problem(error)), element("button", { type: "button", onclick: () => location.reload() }, "Try again"));
});
setInterval(tick, 200);
