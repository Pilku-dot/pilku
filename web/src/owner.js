import { XLM, contractUrl, listings, rules, toBytes } from "./chain.js";
import { fill, idOf, judgeOf, nameOf, readAis } from "./ais.js";
import { connect, short } from "./connect.js";
import { $, AD_BYTES, current, element, failure, held, nameOfSpace, price, question, queue, readable, reply, siteLink, soft, span, tickQuestions, waiting, website, xlm } from "./page.js";

const HOUR = 3600;
const NOT_REAL = /(^|\.)example\.(com|net|org)(\/|$)/i; // Reserved for examples and tests, so nobody has a website there.
let me;
let ais = {};
let spaces = [];
let every = []; // Everyone's spaces.
let most = 12; // How many of them to show.
let busy = false;
const say = (...nodes) => $("message").replaceChildren(...nodes);
const waitFor = (text) => say(element("p", { className: "busy" }, text));

// The address says what the page shows: #new, the number of a space, or nothing for the list.
const at = () => location.hash.slice(1);
const open = () => spaces.find(({ number }) => String(number) === at());

function state(space) {
  const left = held(space);
  return left ? `The current ad has ${span(left)} left` : `${space.shown ? "Anyone can replace the ad" : "Free"}, for ${price(space).toFixed(1)} test XLM now`;
}

/** The parts that change every second. */
function tick() {
  for (const space of [...spaces, ...every]) if (space.line) space.line.textContent = state(space);
  const space = open();
  if (!space) return;
  $("lead").textContent = `${state(space)}.`;
  tickQuestions(space, busy);
}

function lock(on) {
  busy = on;
  for (const node of document.querySelectorAll("main button, main input, main select")) node.disabled = on;
  tick();
}

async function act(send, text, done) {
  if (busy) return;
  waitFor(text);
  lock(true);
  try {
    await send();
    await refresh();
    say(soft(done));
  } catch (error) {
    say(failure(error));
  } finally {
    lock(false);
  }
}

function card(space) {
  const { number, terms, drawn, asks } = space;
  const id = idOf(terms.judge);
  space.line = soft(state(space));
  return element("li", {},
    drawn ?? element("div", { className: "empty" }, space.shown ? "" : "No ad"),
    element("div", {}, element("h3", {}, nameOfSpace(terms.name)), space.line, soft(id ? `AI: ${nameOf(ais, id)}` : "You decide"), ...(asks ? [element("p", { className: "soon" }, `${asks} ${asks === 1 ? "ad waits" : "ads wait"} for you`)] : [])),
    element("a", { className: "button", href: `#${number}` }, "Open"),
  );
}

/** Everyone's spaces. Needs no account. */
function drawAll() {
  $("all").hidden = !["", "all"].includes(at());
  $("every").replaceChildren(
    ...every.slice(0, most).map((space) => {
      const { owner, number, terms: { name, judge } } = space;
      const who = { Owner: () => "The owner decides", Rule: (rule) => `AI: ${space.rule ?? `rule ${rule}`}`, Taste: () => "AI fine-tuned by the owner" }[judge.tag](...judge.values);
      space.line = soft(state(space));
      return element("li", {},
        element("div", {}, element("h3", {}, siteLink(name)), space.line, soft(`${who}. Owner: ${owner === me?.address ? "you" : short(owner)}`)),
        element("a", { className: "button", href: `./space.html?owner=${owner}&space=${number}` }, held(space) ? "See it" : "Buy it"),
      );
    }),
  );
  $("more").hidden = every.length <= most;
}

async function refreshAll() {
  try {
    const [found, names] = await Promise.all([listings(), rules()]);
    every = found.filter(({ terms }) => !NOT_REAL.test(terms.name)).map((space) => ({ ...space, rule: names.find(({ number }) => space.terms.judge.tag === "Rule" && number === space.terms.judge.values[0])?.name }));
    $("found").hidden = every.length > 0;
    $("found").textContent = "There are none yet.";
    drawAll();
  } catch (error) {
    $("found").hidden = false;
    $("found").replaceChildren(failure(error));
  }
}

function draw() {
  const space = open();
  const making = at() === "new";
  drawAll();
  $("list").hidden = !!space || making;
  $("back").hidden = !space && !making;
  $("opened").hidden = !space;
  $("settings").hidden = !space && !making;
  $("title").textContent = space ? nameOfSpace(space.terms.name) : making ? "New ad space" : "Ad spaces";
  $("lead").textContent = making ? "Choose your prices and who decides. Then you get the code for your website." : "An ad space is a place on your website that advertisers pay for. Create one, then paste its code into your page.";
  $("spaces").replaceChildren(...spaces.map(card));
  $("none").hidden = spaces.length > 0;
  tick();
}

/** The code, the current ad and the questions of one space. */
async function drawOpen(space) {
  const { number, terms, shown } = space;
  const address = new URL(`./embed.html?owner=${me.address}&space=${number}`, location.href);
  $("code").textContent = `<iframe src="${address}"\n  width="256" height="284" style="border:0" title="Advertisement"></iframe>`;
  $("page").href = `./space.html?owner=${me.address}&space=${number}`;
  $("preview").src = address;
  $("remove").hidden = !shown;
  const { tag, values } = terms.judge;
  const [asks, taste] = await Promise.all([queue(me, me.address, number, space), tag === "Taste" ? me.read("taste", { owner: me.address, taste: values[0] }).catch(() => null) : null]);
  if (open() !== space) return;
  $("learned").hidden = !taste;
  if (taste) $("learned").textContent = `“${taste.name}” has learned from ${taste.fits.count} that fit and ${taste.other.count} that don’t. Each answer teaches it one more.`;
  const answer = (one) => (yes) => act(() => reply(me, number, one, yes), "Sending your answer", (yes ? "The ad is up, and you were paid." : `${xlm(one.paid)} XLM went back to the advertiser.`) + (taste ? " The AI learned from your answer." : ""));
  $("waiting").replaceChildren(...(asks.length ? asks.map((one) => question(one, answer(one))) : [soft("No ads are waiting. When the AI isn’t sure about one, it shows up here.")]));
  tick();
}

/** Pictures and waiting ads for the list. */
const details = async (space) => {
  const [up, asks] = await Promise.all([space.shown ? current(me, me.address, space.number) : null, waiting(me, me.address, space.number, space)]);
  Object.assign(space, { drawn: up?.up && up.drawn, asks: asks.length });
};

async function refresh() {
  const count = await me.read("spaces", { owner: me.address });
  const numbers = Array.from({ length: count }, (_, i) => i + 1);
  spaces = await Promise.all(numbers.map(async (number) => ({ number, ...(await me.read("space", { owner: me.address, space: number })) })));
  draw();
  if (open()) return drawOpen(open());
  refreshAll();
  await Promise.all(spaces.map(details));
  if (!open()) draw();
}

function choose(id) {
  $(id ? "ai" : "person").checked = true;
  if (id && ![...$("which").options].some(({ value }) => value === id)) $("which").append(new Option("An AI that isn’t stored any more", id));
  if (id) $("which").value = id;
  $("aiChoice").hidden = !id;
}

/** Fills the form for the space in the address. */
function fillForm() {
  const space = open();
  $("terms").reset();
  $("save").textContent = space ? "Save the changes" : "Create the ad space";
  if (!space) return choose(new URLSearchParams(location.search).get("ai") ?? $("which").options[0].value);
  const { name, top, floor, fall, hold, judge, listed } = space.terms;
  $("listed").checked = listed;
  Object.assign($("name"), { value: name });
  $("top").value = Number(top) / XLM;
  $("floor").value = Number(floor) / XLM;
  $("fall").value = Number(fall) / HOUR;
  $("hold").value = Number(hold) / HOUR;
  choose(idOf(judge));
}

/** What the form says, as the contract stores it. */
async function formTerms() {
  const n = (id) => Number($(id).value);
  const judge = judgeOf($("ai").checked && $("which").value);
  if (judge.tag === "Rule") await me.read("look", { rule: judge.values[0], ad: toBytes(new Uint8Array(AD_BYTES)) }); // Fails if part of its AI is missing.
  return {
    name: readable(website($("name").value.trim())),
    top: BigInt(Math.round(n("top") * XLM)),
    floor: BigInt(Math.round(n("floor") * XLM)),
    fall: BigInt(Math.round(n("fall") * HOUR)),
    hold: BigInt(Math.round(n("hold") * HOUR)),
    judge,
    listed: $("listed").checked,
  };
}

$("terms").onsubmit = (event) => {
  event.preventDefault();
  if (Number($("floor").value) > Number($("top").value)) return say(failure(new Error("The lowest price must not be above the starting price.")));
  const address = website($("name").value.trim());
  if (!address) return say(failure(new Error("That website’s address doesn’t work. Copy it from your browser.")));
  if (new TextEncoder().encode(readable(address)).length > 60) return say(failure(new Error("That address is too long. Use one with at most 60 characters.")));
  const owner = me.address;
  const space = open();
  if (space) return act(async () => me.send("change", { owner, space: space.number, terms: await formTerms() }), "Saving the changes", "Saved. The price starts from the top again.");
  act(
    async () => {
      const { value } = await me.send("open", { owner, terms: await formTerms() });
      history.replaceState(null, "", `./owner.html#${value}`);
      $("save").textContent = "Save the changes";
      scrollTo(0, 0);
    },
    "Creating your ad space",
    "Your ad space is ready. Copy the code below into your website.",
  );
};
$("person").onchange = $("ai").onchange = () => ($("aiChoice").hidden = !$("ai").checked);
$("remove").onclick = () => act(() => me.send("remove", { owner: me.address, space: open().number }), "Taking the ad down", "The ad is down. The payment stays with you.");
$("copy").onclick = async () => {
  await navigator.clipboard.writeText($("code").textContent);
  $("copy").textContent = "Copied";
  setTimeout(() => ($("copy").textContent = "Copy the code"), 2000);
};
$("more").onclick = () => {
  most += 12;
  drawAll();
};
window.onhashchange = async () => {
  drawAll();
  if (!me) return;
  say();
  fillForm();
  scrollTo(0, 0);
  await refresh().catch((error) => say(failure(error)));
};

if (contractUrl) Object.assign($("contract"), { href: contractUrl, hidden: false });
connect(
  async (party) => {
    me = party;
    ais = await readAis(me.address);
    fill($("which"), ais);
    await refresh();
    fillForm();
    say();
  },
  (error) => say(failure(error)),
  () => waitFor("Getting your account"),
);
drawAll();
refreshAll();
setInterval(tick, 1000);
