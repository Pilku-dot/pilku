import { contractUrl, reader, toBytes, txUrl } from "./chain.js";
import { connect, describe } from "./connect.js";
import { $, GENERAL, chooser, element, failure, judged, picture, pixels, soft, verdict } from "./page.js";

const ENOUGH = 5; // Of each kind. The same as in contract/src/taste.rs.
const MOST = 40; // Of each kind at a time, so one transaction holds them all.
const FLOWERS = ["Gerberas", "Orange dahlia", "Red dahlia", "Hamburger", "Chair", "Watch"];
const SIDES = { fits: "These fit", other: "These don’t" };
const shown = { fits: [], other: [] };
let me, look, adding;
let known = [0, 0];
let busy = false;
const say = (...nodes) => $("message").replaceChildren(...nodes);
const waitFor = (text) => say(element("p", { className: "busy" }, text));
const load = async (name) => pixels(await (await fetch(`./samples/flowers/${name}.webp`)).blob());

function draw() {
  for (const side of Object.keys(SIDES)) {
    const cards = shown[side].map((ad, i) => {
      const card = element("button", { type: "button", disabled: busy, title: "Remove", onclick: () => (shown[side].splice(i, 1), draw()) }, picture(ad, ""));
      card.setAttribute("aria-label", `Remove example ${i + 1}, ${SIDES[side].toLowerCase()}`);
      return card;
    });
    const more = element("button", { type: "button", className: "own", disabled: busy, onclick: () => ((adding = side), $("files").click()) }, "+");
    more.setAttribute("aria-label", `Add pictures: ${SIDES[side].toLowerCase()}`);
    $(side).replaceChildren(...cards, more);
    $(`${side}-count`).textContent = shown[side].length || "";
  }
  const [fits, other] = [shown.fits.length, shown.other.length];
  $("teach").disabled = busy || !me || !(fits + other) || known[0] + fits < ENOUGH || known[1] + other < ENOUGH;
  $("sample").disabled = $("ask").disabled = $("again").disabled = busy;
}

async function act(work) {
  if (busy) return;
  busy = true;
  draw();
  try {
    await work();
  } catch (error) {
    say(failure(error));
  } finally {
    busy = false;
    draw();
  }
}

async function refresh() {
  const { fits, other } = await me.read("taste", { owner: me.address, rule: GENERAL });
  known = [fits.count, other.count];
  $("learned").hidden = !(fits.count + other.count);
  $("lessons").textContent = `The contract has learned from ${fits.count} that fit and ${other.count} that don’t.`;
  $("who").textContent = `You are ${await describe(me)} Asking is free.`;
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

$("teach").onclick = () =>
  act(async () => {
    const examples = Object.keys(SIDES).flatMap((side) => shown[side].map((ad) => ({ ad, fits: side === "fits" })));
    let done = 0;
    waitFor("The contract is looking at your pictures");
    const lessons = await each(examples, async ({ ad, fits }) => {
      const seen = await me.read("see", { rule: GENERAL, picture: toBytes(ad) });
      waitFor(`The contract looked at ${++done} of ${examples.length} pictures`);
      return { seen, fits };
    });
    waitFor("Sending the lessons in one transaction");
    const { hash } = await me.send("teach", { owner: me.address, rule: GENERAL, lessons });
    shown.fits = [];
    shown.other = [];
    await refresh();
    const link = txUrl(hash) && element("a", { href: txUrl(hash), target: "_blank", rel: "noreferrer" }, "See the transaction");
    say(element("p", {}, `The contract learned from ${examples.length} pictures. Try it below. `, link ?? ""));
    $("result").replaceChildren();
  });

$("again").onclick = () =>
  act(async () => {
    waitFor("Forgetting");
    await me.send("unteach", { owner: me.address, rule: GENERAL });
    await refresh();
    say(soft("The contract forgot what you taught it."));
  });

$("sample").onclick = () =>
  act(async () => {
    const ten = (side) => Promise.all(Array.from({ length: 10 }, (_, i) => load(`${side}-${i + 1}`)));
    [shown.fits, shown.other] = await Promise.all([ten("fits"), ten("other")]);
    say(me ? soft("These are 20 sample pictures. Add your own or remove some.") : soft("These are 20 sample pictures. Choose an account above to teach with them."));
  });

$("files").onchange = ({ target }) => {
  const files = [...target.files];
  const side = adding;
  target.value = "";
  act(async () => {
    say();
    const room = MOST - shown[side].length;
    const read = await Promise.allSettled(files.slice(0, room).map(pixels));
    const good = read.filter(({ status }) => status === "fulfilled").map(({ value }) => value);
    shown[side].push(...good);
    if (files.length > room) say(soft(`You can add up to ${MOST} of each kind at a time. Teach these first, then add more.`));
    else if (good.length < files.length) say(failure(new Error("Couldn’t open some of the pictures. Try JPG or PNG.")));
  });
};

$("ask").onclick = () =>
  act(async () => {
    $("result").replaceChildren(element("p", { className: "busy" }, "The contract is looking at the picture"));
    try {
      const { answer, score } = await judged(look, me.address, toBytes(chosen().ad));
      verdict(answer, GENERAL, score, ["It fits. This ad would go up by itself.", "It doesn’t fit. This ad would be refused, and nobody would pay.", "The contract would ask you, and learn from your answer."][answer]);
    } catch (error) {
      $("result").replaceChildren(failure(error));
    }
  });

if (contractUrl) Object.assign($("contract"), { href: contractUrl, hidden: false });
let chosen;
draw();
try {
  const tries = FLOWERS.map(async (name, i) => ({ name, ad: await load(`try-${i + 1}`) }));
  const [party, ...ads] = await Promise.all([reader(), ...tries]);
  look = party;
  chosen = chooser(ads, () => $("result").replaceChildren());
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
} catch (error) {
  say(failure(error));
}
