// The text that a coding agent needs to build an inbox. See inbox-guide.md.
import { contractUrl, tastes } from "./chain.js";
import { connect } from "./connect.js";
import { $, element, failure } from "./page.js";

let me;
let tuned = [];
const say = (...nodes) => $("message").replaceChildren(...nodes);

function draw() {
  const taste = tuned[$("which").selectedIndex];
  const add = $("mine").checked;
  $("prompt").textContent = [
    `Read ${new URL("./inbox-guide.md", location.href)} and follow part ${add ? "B" : "A"}.`,
    add ? "Add Pilku's filter to the contract in this folder." : "Build me an inbox on Stellar's test network, with its web page.",
    "",
    `My account: ${me?.address ?? "(connect in step 1)"}`,
    `My fine-tuning in Pilku: ${taste ? `number ${taste.number}, "${taste.name}"` : "(choose it in step 1)"}`,
    "",
    "Ask me before you put anything on the network. Never ask me for a secret key or recovery words.",
  ].join("\n");
  $("place").textContent = add
    ? "Open Claude Code, Codex, Cursor or a similar agent in your contract’s folder, and paste the instructions. It adds the question to your contract and asks you before publishing anything."
    : "Open Claude Code, Codex, Cursor or a similar agent in an empty folder, and paste the instructions. It writes the contract and the page, and asks you before publishing anything.";
  $("docs").hash = add ? "part-b-add-the-filter-to-a-contract" : "part-a-a-new-inbox";
  $("copy").disabled = !taste;
}

$("which").onchange = $("fresh").onchange = $("mine").onchange = draw;
$("copy").onclick = async () => {
  await navigator.clipboard.writeText($("prompt").textContent);
  $("copy").textContent = "Copied";
  setTimeout(() => ($("copy").textContent = "Copy instructions for agent"), 2000);
};
if (contractUrl) Object.assign($("contract"), { href: contractUrl, hidden: false });
draw();
connect(
  async (party) => {
    me = party;
    tuned = (await tastes(me.address)).reverse();
    $("which").replaceChildren(...tuned.map(({ name, number }) => new Option(name, number)));
    $("chosen").hidden = !tuned.length;
    $("none").hidden = tuned.length > 0;
    say();
    draw();
  },
  (error) => say(failure(error)),
  () => say(element("p", { className: "busy" }, "Getting your account")),
);
