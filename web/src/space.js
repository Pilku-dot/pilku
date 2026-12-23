import { XLM, contractUrl, reader, toBytes } from "./chain.js";
import { connect, describe } from "./connect.js";
import { NO_SITE } from "./find.js";
import { $, checking, chooser, current, element, failure, held, offer, price, queue, ruleOf, samples, soft, span, verdict, waitingCard, xlm } from "./page.js";

const given = new URLSearchParams(location.search);
const owner = given.get("owner") ?? "";
const number = Number(given.get("space") ?? 1);
let look, me, space;
let busy = false;

function tick() {
  if (!space) return;
  const floor = Number(space.terms.floor) / XLM;
  const high = price(space);
  const wait = held(space);
  $("price").textContent = `${high.toFixed(1)} test XLM`;
  $("falls").textContent = wait ? `That’s the price when the space is free, in ${span(wait)}.` : high > floor ? `The price goes down over time, to ${xlm(floor)} XLM, until someone buys the space.` : "This is the lowest price.";
  $("offer").disabled = busy || wait > 0;
}

function lock(on) {
  busy = on;
  for (const node of document.querySelectorAll("main button, main input")) node.disabled = on;
  tick();
}

/** The address of the advertiser's website, or none. People often leave out the https://. */
function site() {
  const text = $("link").value.trim();
  if (!text || text === NO_SITE) return NO_SITE;
  const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : NO_SITE + text;
  const { protocol, hostname, href } = URL.canParse(full) ? new URL(full) : {};
  if (protocol !== "https:" || !hostname.includes(".") || href.length > 200) throw new Error("That website’s address doesn’t work. Write one like https://example.com, or leave it empty.");
  return href;
}

async function refresh() {
  space = await look.read("space", { owner, space: number });
  const { name, hold, judge } = space.terms;
  const [{ drawn }, limits] = await Promise.all([current(look, owner, number), judge.tag === "Rule" ? look.read("rule", { rule: judge.values[0] }) : null]);
  $("title").textContent = `Advertise on ${name}`;
  $("rule").textContent = `Buy this space to show your picture on ${name}. `;
  $("rule").textContent += judge.tag === "Taste" ? "The owner taught an AI which ads fit this website. A contract looks at your picture before it takes the payment. If it isn’t sure, the owner decides." : limits ? `The rule here is “${limits.name}”. A contract looks at your picture before it takes the payment. If it isn’t sure, the owner decides.` : "The owner of this website decides on every ad. Your payment waits in the contract until then.";
  $("hold").textContent = hold ? `Your ad stays for at least ${span(Number(hold))}, unless the owner takes it down. After that, someone else can take the space. An ad stays up for about a week at most.` : "Someone else can take the space at any time by paying the price. An ad stays up for about a week at most.";
  $("ad").replaceChildren(drawn);
  $("bench").hidden = false;
  tick();
  if (!me) return;
  $("who").textContent = `You pay from ${await describe(me)} Pictures you offer become public on the test network, even refused ones.`;
  const mine = (await queue(look, owner, number, space)).filter(({ buyer }) => buyer === me.address);
  $("mine").hidden = !mine.length;
  $("waiting").replaceChildren(
    ...mine.map((one) => {
      const back = () => act(() => me.send("withdraw", { owner, space: number, number: one.number }), () => checking(null, "Getting your money back", 0), () => $("result").replaceChildren(soft(`${xlm(one.paid)} XLM came back to you.`)));
      return waitingCard(one, [element("p", {}, `${xlm(one.paid)} XLM wait for the owner’s answer.`)], element("button", { type: "button", onclick: back }, "Take my money back"));
    }),
  );
}

async function act(send, show, done) {
  if (busy) return;
  show();
  lock(true);
  try {
    done(await send());
    await refresh();
  } catch (error) {
    $("result").replaceChildren(failure(error));
  } finally {
    lock(false);
  }
}

if (contractUrl) Object.assign($("contract"), { href: contractUrl, hidden: false });
try {
  if (!/^[GC][A-Z2-7]{55}$/.test(owner)) throw new Error("This link has no ad space in it. Ask the website’s owner for the right one.");
  const ads = samples();
  look = await reader();
  await refresh();
  const chosen = chooser(await ads, () => $("result").replaceChildren());
  $("offer").onclick = () => {
    const rule = ruleOf(space);
    let link;
    try {
      if (!chosen()) throw new Error("Choose a picture first.");
      link = site();
    } catch (error) {
      return $("result").replaceChildren(failure(error));
    }
    act(
      () => offer(me, owner, number, space, toBytes(chosen().ad), link),
      () => checking(chosen().ad, rule ? "The contract is looking at the ad" : "Sending your ad to the owner", rule),
      ({ value, score }) => verdict(value, rule, score),
    );
  };
  connect(
    async (party) => {
      me = party;
      $("offer").hidden = false;
      await refresh();
      $("result").replaceChildren();
    },
    (error) => $("result").replaceChildren(failure(error)),
    () => $("result").replaceChildren(element("p", { className: "busy" }, "Getting your account")),
  );
} catch (error) {
  $("rule").replaceChildren(failure(error));
}
setInterval(tick, 1000);
