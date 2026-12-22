import { XLM, account, contractUrl, toBytes, txUrl } from "./chain.js";
import { $, NO_ALCOHOL, chooser, element, failure, offer, picture, price, question, queue, samples, soft, tickQuestions, verdict, verdictName, xlm } from "./page.js";

// Ten minutes from 50 to 5 XLM, and no guaranteed time, so a visitor can try every ad.
const TERMS = { name: "Craft Corner", top: BigInt(50 * XLM), floor: BigInt(5 * XLM), fall: 600n, hold: 0n, rule: NO_ALCOHOL };
let buyer, owner, space;
let busy = false;

function tick() {
  if (!space) return;
  const high = price(space);
  const floor = Number(space.terms.floor) / XLM;
  $("price").textContent = `${high.toFixed(1)} XLM`;
  $("falls").textContent = high > floor ? `falling to ${xlm(floor)} until someone takes it` : "the lowest price";
  tickQuestions(space, busy);
}

async function refresh() {
  space = await owner.read("space", { owner: owner.address });
  const [ad, mine, theirs, waiting] = await Promise.all([owner.read("ad", { owner: owner.address }), buyer.balance(), owner.balance(), queue(owner, owner.address, space)]);
  $("ad").replaceChildren(ad ? picture(ad, "The current ad") : element("span", {}, "This ad space is free"));
  $("money-buyer").textContent = xlm(mine);
  $("money-owner").textContent = xlm(theirs);
  $("money-held").textContent = xlm(waiting.reduce((sum, one) => sum + one.paid, 0));
  $("ai").checked = space.terms.rule !== 0;
  $("remove").hidden = !ad;
  const answer = (one) => (yes) => act(() => owner.send("answer", { owner: owner.address, number: one.number, yes }), yes ? "The owner said yes" : "The owner said no", () => $("result").replaceChildren());
  $("waiting").replaceChildren(...(waiting.length ? waiting.map((one) => question(one, answer(one))) : [soft("No ads are waiting for an answer.")]));
  tick();
}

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
    $("result").replaceChildren(failure(error));
    $("ai").checked = space ? space.terms.rule !== 0 : true;
  } finally {
    lock(false);
    tick();
  }
}

$("offer").onclick = () => {
  const { ad, name } = chosen();
  let rule;
  $("result").replaceChildren(element("p", { className: "busy" }, "The contract is looking at the ad"));
  act(
    () => {
      ({ rule } = space.terms);
      return offer(buyer, owner.address, space, toBytes(ad), "https://example.com");
    },
    ({ value }) => `${name}: ${verdictName(value, rule).toLowerCase()}`,
    ({ value, score }) => verdict(value, rule, score),
  );
};
$("ai").onchange = ({ target }) => act(() => owner.send("set_rule", { owner: owner.address, rule: target.checked ? NO_ALCOHOL : 0 }), target.checked ? "The owner turned the AI on" : "The owner turned the AI off");
$("remove").onclick = () => act(() => owner.send("remove", { owner: owner.address }), "The owner took the ad down", () => $("result").replaceChildren());

async function prepare() {
  [buyer, owner] = await Promise.all([account("buyer"), account("owner")]);
  const open = await owner.read("space", { owner: owner.address }).catch(() => null);
  if (!open) await owner.send("open", { owner: owner.address, terms: TERMS });
  await refresh();
  $("ai").disabled = false;
}

const chosen = chooser(await samples(), ({ own }) => $("result").replaceChildren(...(own ? [soft("If you offer this picture, it becomes public on the test network.")] : [])));
$("offer").disabled = false;
if (contractUrl) Object.assign($("contract"), { href: contractUrl, hidden: false });
const ready = prepare();
ready.catch((error) => {
  $("falls").textContent = "";
  $("result").replaceChildren(failure(error), element("button", { type: "button", onclick: () => location.reload() }, "Try again"));
});
setInterval(tick, 200);
