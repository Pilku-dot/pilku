import "@fontsource-variable/instrument-sans";
import "@fontsource-variable/martian-mono";
import "./style.css";
import "./connect.js";
import deployment from "./deployment.json" with { type: "json" };
import { $, element } from "./dom.js";
import seen from "./seen.json" with { type: "json" }; // What the contract's `see` returned for these pictures.
import { xray } from "./xray.js";

const ADS = [
  { id: "lemonade", name: "Lemonade", kind: "yes", title: "Accepted", text: "The ad goes up, and the owner is paid at once." },
  { id: "beer", name: "Beer", kind: "no", title: "Refused", text: "The AI saw alcohol. The advertiser keeps the payment." },
  { id: "coffee", name: "Iced coffee", kind: "unsure", title: "Not sure", text: "The owner decides. If it’s a no, the advertiser gets the money back." },
];
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
const view = xray();
let timer;

/** Shows one ad under the X-ray. By itself it goes once through the three. */
function show(i, alone) {
  const { id, kind, title, text } = ADS[i];
  clearTimeout(timer);
  [...$("picks").children].forEach((button, at) => button.setAttribute("aria-pressed", at === i));
  view.picture(() => element("img", { src: `./samples/${id}.png`, alt: "" }));
  view.numbers();
  view.answer("checking");
  $("answer").replaceChildren(element("b", {}, "Looking"), "Is there alcohol in the picture?");
  setTimeout(() => $("picks").children[i].getAttribute("aria-pressed") === "true" && view.numbers(seen[id]), still ? 0 : 250);
  timer = setTimeout(() => {
    view.answer(kind);
    $("answer").replaceChildren(element("b", { className: kind }, title), text);
    if (alone && !still) timer = setTimeout(() => show((i + 1) % ADS.length, i + 1 < ADS.length), 3800);
  }, still ? 0 : 1800);
}

$("stage").prepend(view.node);
$("picks").replaceChildren(...ADS.map(({ id, name }, i) => element("button", { type: "button", onclick: () => show(i) }, element("img", { src: `./samples/${id}.png`, alt: "" }), name)));
show(0, true);

const { contract, explorer } = deployment;
if (explorer) Object.assign($("contract"), { href: `${explorer}/contract/${contract}?filter=interface`, hidden: false });
