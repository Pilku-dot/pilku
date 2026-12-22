import { XLM, contractUrl, rules, toBytes } from "./chain.js";
import { connect, describe } from "./connect.js";
import { $, AD_BYTES, GENERAL, NO_ALCOHOL, element, failure, held, price, question, queue, reply, ruleChoices, soft, span, tickQuestions, xlm } from "./page.js";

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

function choose(rule, taught) {
  if (taught) return void ($("taught").checked = true);
  const known = document.querySelector(`[name=rule][value="${rule}"]`);
  (known ?? $("other")).checked = true;
  if (known) return;
  $("number").value = rule;
  if ($("number").value !== String(rule)) $("number").append(new Option("A rule that expired", rule, true, true));
}

/** Who decides, as the contract stores it. Another rule must exist, with its AI complete. */
async function chosenRule() {
  const { value } = document.querySelector("[name=rule]:checked");
  if (value === "taught") return { rule: GENERAL, taught: true };
  if (value !== "other") return { rule: Number(value), taught: false };
  const rule = Number($("number").value);
  if (!rule) throw new Error("Choose a rule from the list.");
  await me.read("look", { rule, ad: toBytes(new Uint8Array(AD_BYTES)) }); // Fails if part of its AI is missing.
  return { rule, taught: false };
}

function fill({ terms }) {
  $("name").value = String(terms.name);
  $("top").value = Number(terms.top) / XLM;
  $("floor").value = Number(terms.floor) / XLM;
  $("fall").value = Number(terms.fall) / HOUR;
  $("hold").value = Number(terms.hold) / HOUR;
  choose(terms.rule, terms.taught);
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
  const [waiting, { fits, other }] = await Promise.all([queue(me, owner, space), me.read("taste", { owner, rule: GENERAL })]);
  const { taught } = space.terms;
  $("learned").hidden = !taught;
  $("learned").textContent = `The contract has learned from ${fits.count} that fit and ${other.count} that don’t. Each answer below teaches it one more.`;
  const embed = new URL(`./embed.html?owner=${owner}`, location.href);
  $("lead").textContent = `${space.terms.name} has an ad space. Each payment goes to your account.`;
  $("save").textContent = "Save the terms";
  $("code").textContent = `<iframe src="${embed}"\n  width="256" height="284" style="border:0" title="Advertisement"></iframe>`;
  $("page").href = `./space.html?owner=${owner}`;
  $("preview").src = embed;
  $("remove").hidden = !space.shown;
  $("opened").hidden = false;
  const answer = (one) => (yes) => act(() => reply(me, one, yes), "Sending your answer", (yes ? "The ad is up, and you were paid." : `${xlm(one.paid)} XLM went back to the advertiser.`) + (space.terms.taught ? " The contract learned from your answer." : ""));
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
  act(async () => me.send("open", { owner: me.address, terms: { ...terms, ...(await chosenRule()) } }), space ? "Saving the terms" : "Opening your ad space", space ? "Saved. The price starts from the top again." : "Your ad space is open. Copy the code below into your website.");
};
$("number").onchange = () => ($("other").checked = true);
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
    ruleChoices($("number"), await rules(), [NO_ALCOHOL, GENERAL]); // Both have their own option.
    await refresh();
    if (space) fill(space);
    const from = new URLSearchParams(location.search); // From “Use it in my ad space”.
    const wanted = Number(from.get("rule"));
    if (wanted > 0 || from.has("taught")) choose(wanted, from.has("taught"));
    say();
  },
  (error) => say(failure(error)),
  () => waitFor("Getting your account"),
);
setInterval(tick, 1000);
