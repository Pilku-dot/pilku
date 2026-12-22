import { XLM, contractUrl, toBytes } from "./chain.js";
import { connect, describe } from "./connect.js";
import { $, AD_BYTES, element, failure, held, price, question, queue, soft, span, tickQuestions, xlm } from "./page.js";

const HOUR = 3600;
let me, space;
let busy = false;
const say = (...nodes) => $("message").replaceChildren(...nodes);
const waitFor = (text) => say(element("p", { className: "busy" }, text));

function lock(on) {
  busy = on;
  for (const node of document.querySelectorAll("main button, main input")) node.disabled = on;
  tick();
}

function tick() {
  if (!space) return;
  const wait = held(space);
  $("state").textContent = wait ? `The current ad has ${span(wait)} left.` : `The price now is ${price(space).toFixed(1)} test XLM.`;
  tickQuestions(space, busy);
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

function choose(rule) {
  const known = document.querySelector(`[name=rule][value="${rule}"]`);
  (known ?? $("other")).checked = true;
  if (!known) $("number").value = rule;
}

/** The chosen rule's number. Another rule must exist, with its AI complete. */
async function chosenRule() {
  const { value } = document.querySelector("[name=rule]:checked");
  if (value !== "other") return Number(value);
  const rule = Number($("number").value);
  if (!Number.isInteger(rule) || rule < 1) throw new Error("Write the number of the rule.");
  const [{ name }] = await Promise.all([me.read("rule", { rule }), me.read("look", { rule, ad: toBytes(new Uint8Array(AD_BYTES)) })]);
  $("named").textContent = `Rule ${rule} is ${name}.`;
  return rule;
}

function fill({ terms }) {
  $("name").value = String(terms.name);
  $("top").value = Number(terms.top) / XLM;
  $("floor").value = Number(terms.floor) / XLM;
  $("fall").value = Number(terms.fall) / HOUR;
  $("hold").value = Number(terms.hold) / HOUR;
  choose(terms.rule);
}

async function refresh() {
  const who = describe(me);
  const owner = me.address;
  try {
    space = await me.read("space", { owner });
  } catch (error) {
    if (!/no ad space/.test(error.message)) throw error;
  }
  $("who").textContent = await who;
  $("space").hidden = false;
  if (!space) return;
  const waiting = await queue(me, owner, space);
  const embed = new URL(`./embed.html?owner=${owner}`, location.href);
  $("lead").textContent = `${space.terms.name} has an ad space. Each payment goes to your account.`;
  $("save").textContent = "Save the terms";
  $("code").textContent = `<iframe src="${embed}"\n  width="256" height="284" style="border:0" title="Advertisement"></iframe>`;
  $("page").href = `./space.html?owner=${owner}`;
  $("preview").src = embed;
  $("remove").hidden = !space.shown;
  $("opened").hidden = false;
  const answer = (one) => (yes) => act(() => me.send("answer", { owner, number: one.number, yes }), "Sending your answer", yes ? "The ad is up, and you were paid." : `${xlm(one.paid)} XLM went back to the advertiser.`);
  $("waiting").replaceChildren(...(waiting.length ? waiting.map((one) => question(one, answer(one))) : [soft("No ads are waiting. When the AI isn’t sure about one, it shows up here.")]));
  tick();
}

$("terms").onsubmit = (event) => {
  event.preventDefault();
  const n = (id) => Number($(id).value);
  if (n("floor") > n("top")) return say(failure(new Error("The lowest price must not be above the starting price.")));
  const terms = {
    name: $("name").value.trim(),
    top: BigInt(Math.round(n("top") * XLM)),
    floor: BigInt(Math.round(n("floor") * XLM)),
    fall: BigInt(Math.round(n("fall") * HOUR)),
    hold: BigInt(Math.round(n("hold") * HOUR)),
  };
  act(async () => me.send("open", { owner: me.address, terms: { ...terms, rule: await chosenRule() } }), space ? "Saving the terms" : "Opening your ad space", space ? "Saved. The price starts from the top again." : "Your ad space is open. Copy the code below into your website.");
};
$("number").oninput = () => {
  $("other").checked = true;
  $("named").textContent = "";
};
$("remove").onclick = () => act(() => me.send("remove", { owner: me.address }), "Taking the ad down", "The ad is down. The payment stays with you.");
$("copy").onclick = async () => {
  await navigator.clipboard.writeText($("code").textContent);
  $("copy").textContent = "Copied";
  setTimeout(() => ($("copy").textContent = "Copy the code"), 2000);
};

if (contractUrl) Object.assign($("contract"), { href: contractUrl, hidden: false });
connect(
  async (party) => {
    me = party;
    await refresh();
    if (space) fill(space);
    const wanted = Number(new URLSearchParams(location.search).get("rule")); // From “Use it in my ad space”.
    if (wanted > 0) choose(wanted);
    if ($("other").checked) chosenRule().catch(() => {});
    say();
  },
  (error) => say(failure(error)),
  () => waitFor("Getting your account"),
);
setInterval(tick, 1000);
