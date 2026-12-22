import { contractUrl, reader, toBytes } from "./chain.js";
import { connect, describe } from "./connect.js";
import { $, chooser, element, failure, samples, soft, verdict } from "./page.js";

const SIZE = 149_604; // Every AI has the same structure. See contract/src/model.rs.
const PART = 60_000; // The contract stores it in parts of this many bytes.
let me;
const say = (...nodes) => $("message").replaceChildren(...nodes);
const waitFor = (text) => say(element("p", { className: "busy" }, text));

function lock(on) {
  for (const node of document.querySelectorAll("main button, main input")) node.disabled = on;
}

/** Reads and checks the two files that training leaves. */
async function opened(files) {
  const find = (end) => [...files].find(({ name }) => name.endsWith(end));
  const [bin, json] = [find(".bin"), find(".json")];
  if (!bin || !json) throw new Error("Choose both files, ai.bin and ai.json.");
  const ai = new Uint8Array(await bin.arrayBuffer());
  if (ai.length !== SIZE) throw new Error(`This AI has ${ai.length.toLocaleString("en")} bytes. The contract needs exactly ${SIZE.toLocaleString("en")}.`);
  const about = await json.text().then(JSON.parse).catch(() => ({}));
  const { name, low, high } = about;
  if (typeof name !== "string" || !name || !Number.isInteger(low) || !Number.isInteger(high)) throw new Error("ai.json needs a name, and low and high as whole numbers.");
  const parts = Array.from({ length: Math.ceil(SIZE / PART) }, (_, i) => ai.slice(i * PART, (i + 1) * PART));
  const hashes = await Promise.all(parts.map(async (part) => toBytes(new Uint8Array(await crypto.subtle.digest("SHA-256", part)))));
  return { parts, rule: { name, low, high, hashes } };
}

let unfinished; // A rule whose parts didn't all arrive, so trying again doesn't register another.

async function act(work) {
  lock(true);
  try {
    await work();
  } catch (error) {
    say(failure(error));
  } finally {
    lock(false);
  }
}

$("add").onsubmit = (event) => {
  event.preventDefault();
  act(async () => {
    const { parts, rule } = await opened($("files").files);
    const same = JSON.stringify(rule);
    if (unfinished?.same !== same) {
      waitFor("Registering the rule");
      unfinished = { same, number: (await me.send("add_rule", { rule })).value, done: 0 };
    }
    const { number } = unfinished;
    while (unfinished.done < parts.length) {
      waitFor(`Storing part ${unfinished.done + 1} of ${parts.length} of rule ${number}`);
      await me.send("install", { rule: number, part: unfinished.done, bytes: toBytes(parts[unfinished.done]) });
      unfinished.done++;
    }
    $("number").value = $("old").value = number;
    say(element("h3", {}, `Your rule is number ${number}.`), soft("Try it below before you use it."), element("a", { className: "button", href: `./owner.html?rule=${number}` }, "Use it in my ad space"));
  });
};

$("again").onsubmit = (event) => {
  event.preventDefault();
  act(async () => {
    const rule = Number($("old").value);
    const { name } = await me.read("rule", { rule });
    waitFor("Renewing the rule");
    await me.renew(rule);
    say(element("p", {}, `Rule ${rule}, ${name}, is stored for 30 more days.`));
  });
};

if (contractUrl) Object.assign($("contract"), { href: contractUrl, hidden: false });
connect(
  async (party) => {
    me = party;
    $("who").textContent = `You pay from ${await describe(me)}`;
    $("add").hidden = $("again").hidden = false;
    say();
  },
  (error) => say(failure(error)),
  () => waitFor("Getting your account"),
);

try {
  const [look, ads] = await Promise.all([reader(), samples()]);
  const chosen = chooser(ads, () => $("result").replaceChildren());
  $("number").oninput = () => $("result").replaceChildren();
  $("try").onsubmit = async (event) => {
    event.preventDefault();
    const rule = Number($("number").value);
    $("result").replaceChildren(element("p", { className: "busy" }, "The AI is looking at the ad"));
    $("ask").disabled = true;
    try {
      const [limits, [answer, value]] = await Promise.all([look.read("rule", { rule }), look.read("look", { rule, ad: toBytes(chosen().ad) })]);
      verdict(answer, rule, { value: Number(value), ...limits }, `Rule ${rule}, ${limits.name}.`);
    } catch (error) {
      $("result").replaceChildren(failure(error));
    } finally {
      $("ask").disabled = false;
    }
  };
  $("ask").disabled = false;
} catch (error) {
  $("result").replaceChildren(failure(error));
}
