// The AIs an ad space can use: what the visitor fine-tuned, what they trained, and the public ones.
import { rules, tastes } from "./chain.js";
import { $, GENERAL, checking, chooser, element, failure, judged, looked, trace, verdict } from "./page.js";
import { learned } from "./xray.js";

const OURS = 3; // The first rules are ours. See tools/deploy.sh.
const DAY = 86_400_000;
const idOf = ({ tag, values }) => (tag === "Owner" ? "" : `${tag}-${values[0]}`);
export { idOf };

/** The contract's `Judge` for the id of an AI. Without one, the owner decides. */
export function judgeOf(id) {
  const [tag, number] = id ? id.split("-") : ["Owner"];
  return number ? { tag, values: [Number(number)] } : { tag };
}

/** Reads every AI from the contract. `address` may be missing if nobody is connected. */
export async function readAis(address) {
  const [all, taught] = await Promise.all([rules(), address ? tastes(address) : []]);
  // Anyone can add a rule, even with a name already taken, so a repeated name shows its number.
  const names = all.map(({ name }) => name);
  const trained = all.map((rule, i) => ({ ...rule, tag: "Rule", id: `Rule-${rule.number}`, name: names.indexOf(rule.name) < i ? `${rule.name} (${rule.number})` : rule.name }));
  const mine = ({ author, number }) => author === address && number > OURS;
  return {
    tuned: taught.map((taste) => ({ ...taste, tag: "Taste", id: `Taste-${taste.number}` })).reverse(),
    trained: trained.filter(mine).reverse(),
    ours: trained.filter(({ number }) => number <= OURS),
    others: trained.filter((rule) => rule.number > OURS && !mine(rule)),
  };
}

export const nameOf = (ais, id) => Object.values(ais).flat().find((ai) => ai.id === id)?.name ?? "one that isn’t stored any more";

/** Fills a list with the AIs that can decide. Keeps what was chosen. */
export function fill(select, { tuned = [], trained = [], ours = [], others = [] }) {
  const group = (label, some) => (some.length ? [Object.assign(element("optgroup", {}, ...some.map(({ id, name }) => new Option(name, id))), { label })] : []);
  const before = select.value;
  select.replaceChildren(...group("Fine-tuned by you", tuned), ...group("Trained by you", trained), ...group("Public", ours.filter(({ number }) => number !== GENERAL)), ...group("Added by others", others));
  if ([...select.options].some(({ value }) => value === before)) select.value = before;
}

/** One AI in a list, with the days its storage is paid for. */
export function row(ai, detail, party, changed) {
  const left = Math.max(0, Math.round((ai.until - Date.now()) / DAY));
  const days = element("small", { className: left <= 5 ? "soon" : "soft" }, `${detail}${left} ${left === 1 ? "day" : "days"} left`);
  const renew = element("button", { type: "button", onclick: async () => {
    renew.disabled = true;
    renew.textContent = "Renewing";
    try {
      await party.renew(ai);
      await changed();
    } catch (error) {
      days.replaceWith(failure(error));
      renew.disabled = false;
      renew.textContent = "Renew";
    }
  } }, "Renew");
  renew.setAttribute("aria-label", `Renew ${ai.name}`);
  const use = element("a", { className: "button", href: `./owner.html?ai=${ai.id}#new` }, "Use it");
  const buttons = [...(party ? [renew] : []), ...(ai.id === `Rule-${GENERAL}` ? [] : [use])];
  return element("li", {}, ...(ai.tag === "Taste" ? [learned(ai)] : []), element("span", {}, element("b", {}, ai.name), days), element("div", { className: "row" }, ...buttons));
}

/** The form that asks an AI about a picture. `who` gives the reader and the visitor's address. */
export function trying(pictures, toBytes, who) {
  const chosen = chooser(pictures, () => $("result").replaceChildren());
  $("which").onchange = () => $("result").replaceChildren();
  $("ask").disabled = false;
  $("try").onsubmit = async (event) => {
    event.preventDefault();
    const { tag, values } = judgeOf($("which").value);
    const ad = toBytes(chosen().ad);
    const { party, address } = who();
    checking(chosen().ad, "The contract is looking at the picture");
    $("ask").disabled = true;
    try {
      trace(party, tag === "Taste" ? GENERAL : values[0], ad);
      const { answer, score } = await (tag === "Taste" ? judged(party, address, values[0], ad) : looked(party, values[0], ad));
      verdict(answer, tag === "Taste" ? GENERAL : values[0], score, ["This ad would go up by itself.", "This ad would be refused, and nobody would pay.", "The contract would ask the website’s owner."][answer]);
    } catch (error) {
      $("result").replaceChildren(failure(error));
    } finally {
      $("ask").disabled = false;
    }
  };
}
