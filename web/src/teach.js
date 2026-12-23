import { contractUrl, toBytes, txUrl } from "./chain.js";
import { fill, readAis, row, trying } from "./ais.js";
import { connect } from "./connect.js";
import { $, GENERAL, element, failure, picture, pixels, soft } from "./page.js";
import { xray } from "./xray.js";

const ENOUGH = 5; // Of each kind. The same as in contract/src/taste.rs.
const MOST = 40; // Of each kind, so one transaction holds them all.
const FLOWERS = ["Gerberas", "Orange dahlia", "Red dahlia", "Hamburger", "Chair", "Watch"];
const SIDES = { fits: "These fit", other: "These don’t" };
const shown = { fits: [], other: [] };
let me, adding;
let tuned = [];
let busy = false;
const say = (...nodes) => $("message").replaceChildren(...nodes);
const waitFor = (text) => say(element("p", { className: "busy" }, text));

function draw() {
  for (const side of Object.keys(SIDES)) {
    const cards = shown[side].map((ad, i) => {
      const card = element("button", { type: "button", disabled: busy, title: "Remove", onclick: () => (shown[side].splice(i, 1), draw()) }, picture(ad, ""));
      card.setAttribute("aria-label", `Remove picture ${i + 1}, ${SIDES[side].toLowerCase()}`);
      return card;
    });
    const more = element("button", { type: "button", className: "own", disabled: busy, onclick: () => ((adding = side), $("files").click()) }, "+");
    more.setAttribute("aria-label", `Add pictures: ${SIDES[side].toLowerCase()}`);
    $(side).replaceChildren(...cards, more);
    $(`${side}-count`).textContent = shown[side].length || "";
  }
  $("name").disabled = busy;
  $("teach").disabled = busy || !me || !$("name").value.trim() || shown.fits.length < ENOUGH || shown.other.length < ENOUGH;
}

/** Reads the visitor's fine-tunings again and draws them. */
async function refresh() {
  ({ tuned } = await readAis(me.address));
  $("yours").hidden = $("trying").hidden = !tuned.length;
  $("tuned").replaceChildren(...tuned.map((ai) => row(ai, `${ai.fits.count} fit, ${ai.other.count} don’t. `, me, refresh)));
  fill($("which"), { tuned });
}

/** Runs a few at a time, so the public server isn't flooded. */
async function each(list, work) {
  const found = [];
  let next = 0;
  const one = async () => {
    while (next < list.length) {
      const i = next++;
      found[i] = await work(list[i]);
    }
  };
  await Promise.all([one(), one(), one()]);
  return found;
}

$("teach").onclick = async () => {
  busy = true;
  draw();
  try {
    const name = $("name").value.trim();
    const examples = Object.keys(SIDES).flatMap((side) => shown[side].map((ad) => ({ ad, fits: side === "fits" })));
    let done = 0;
    const view = xray();
    view.node.classList.add("quick"); // A new picture comes about twice a second.
    const step = element("p", { className: "busy" }, "The contract is looking at your pictures");
    view.picture(() => picture(examples[0].ad, ""));
    view.answer("checking");
    say(view.node, step);
    $("message").scrollIntoView({ block: "center" });
    const lessons = await each(examples, async ({ ad, fits }) => {
      const seen = await me.read("see", { rule: GENERAL, picture: toBytes(ad) });
      view.picture(() => picture(ad, ""));
      view.numbers(seen);
      view.answer(fits ? "yes" : "no");
      step.textContent = `The contract looked at ${++done} of ${examples.length} pictures`;
      return { seen, fits };
    });
    step.textContent = "Sending what it saw in one transaction";
    const { value, hash } = await me.send("add_taste", { owner: me.address, name, rule: GENERAL, lessons });
    shown.fits = [];
    shown.other = [];
    $("name").value = "";
    await refresh();
    $("which").value = `Taste-${value}`;
    const link = txUrl(hash) && element("a", { href: txUrl(hash), target: "_blank", rel: "noreferrer" }, "See the transaction");
    say(element("p", {}, `“${name}” is ready. Try it below, or `, element("a", { href: `./owner.html?ai=Taste-${value}#new` }, "use it in an ad space"), ". ", link ?? ""));
  } catch (error) {
    say(failure(error));
  } finally {
    busy = false;
    draw();
  }
};

for (const side of Object.keys(SIDES)) {
  const names = Array.from({ length: 10 }, (_, i) => `./samples/flowers/${side}-${i + 1}.webp`);
  $(`example-${side}`).replaceChildren(...names.map((src) => element("img", { src, alt: "", loading: "lazy" })));
}
/** The instructions take the place of the form. What the visitor put in the form stays there. */
function help(open) {
  $("steps").hidden = !open;
  $("how").hidden = $("form").hidden = open;
}
$("how").onclick = () => help(true);
$("close").onclick = $("mine").onclick = () => {
  help(false);
  $("name").focus();
};
/** For someone without pictures of their own, puts the example's in the form. The name stays theirs to choose. */
let sample;
$("sample").onclick = async () => {
  $("sample").disabled = true;
  try {
    const read = async ({ src }) => pixels(await (await fetch(src)).blob());
    sample ??= await Promise.all(Object.keys(SIDES).map(async (side) => [side, await Promise.all([...$(`example-${side}`).children].map(read))]));
    for (const [side, ads] of sample) shown[side].push(...ads.filter((ad) => !shown[side].includes(ad)).slice(0, MOST - shown[side].length));
    help(false);
    say(soft("These are the example’s pictures. Write a name, then fine-tune."));
    draw();
    $("name").focus();
  } catch (error) {
    help(false);
    say(failure(error));
  } finally {
    $("sample").disabled = false;
  }
};
$("name").oninput = draw;
$("files").onchange = async ({ target }) => {
  const files = [...target.files];
  target.value = "";
  const room = MOST - shown[adding].length;
  const read = await Promise.allSettled(files.slice(0, room).map(pixels));
  const good = read.filter(({ status }) => status === "fulfilled").map(({ value }) => value);
  shown[adding].push(...good);
  say();
  if (files.length > room) say(soft(`You can add up to ${MOST} of each kind.`));
  else if (good.length < files.length) say(failure(new Error("Couldn’t open some of the pictures. Try JPG or PNG.")));
  draw();
};

if (contractUrl) Object.assign($("contract"), { href: contractUrl, hidden: false });
draw();
connect(
  async (party) => {
    me = party;
    await refresh();
    say();
    draw();
  },
  (error) => say(failure(error)),
  () => waitFor("Getting your account"),
);
const load = async (name, i) => ({ name, ad: await pixels(await (await fetch(`./samples/flowers/try-${i + 1}.webp`)).blob()) });
trying(await Promise.all(FLOWERS.map(load)), toBytes, () => ({ party: me, address: me.address }));
