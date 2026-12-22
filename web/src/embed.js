// The ad on someone's website. It reads the picture and its link straight from the ledger, and
// uses no library, so the page it sits on stays fast.
import deployment from "./deployment.json" with { type: "json" };

const SIDE = 128;
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const utf8 = new TextEncoder();
const number = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const toBase64 = (bytes) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/** The 32 bytes inside a Stellar address such as G… or C…. */
function inside(address) {
  let bits = "";
  for (const letter of address) bits += LETTERS.indexOf(letter).toString(2).padStart(5, "0");
  return bits.match(/.{8}/g).slice(1, 33).map((byte) => parseInt(byte, 2));
}

/** The ledger's name for one stored item, `Ad(owner)` or `Link(owner)`, written as XDR. */
function ledgerKey(item, owner) {
  const word = [...utf8.encode(item)];
  while (word.length % 4) word.push(0);
  const account = owner[0] === "C" ? number(1) : [...number(0), ...number(0)];
  return [
    ...number(6), // contract data
    ...number(1), ...inside(deployment.contract),
    ...number(16), ...number(1), ...number(2), // a list of two values
    ...number(15), ...number(item.length), ...word, // a symbol
    ...number(18), ...account, ...inside(owner), // an address
    ...number(0), // temporary storage
  ];
}

async function read(owner) {
  const keys = ["Ad", "Link"].map((item) => ledgerKey(item, owner));
  const names = keys.map(toBase64);
  const reply = await fetch(deployment.rpc, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getLedgerEntries", params: { keys: names } }),
    signal: AbortSignal.timeout(10000),
  });
  const { result } = await reply.json();
  return names.map((name, i) => {
    const found = result.entries?.find(({ key }) => key === name);
    if (!found || found.liveUntilLedgerSeq < result.latestLedger) return null;
    // The entry repeats the key after 4 extra bytes. Then come the value's type, length and bytes.
    const bytes = fromBase64(found.xdr);
    const at = keys[i].length + 8;
    return bytes.subarray(at + 4, at + 4 + new DataView(bytes.buffer).getUint32(at));
  });
}

async function show(owner) {
  const [ad, link] = await read(owner);
  const place = document.getElementById("ad");
  if (ad?.length !== SIDE * SIDE * 3 || !link) {
    place.textContent = "This ad space is free";
    place.href = document.getElementById("space").href;
    return;
  }
  const canvas = Object.assign(document.createElement("canvas"), { width: SIDE, height: SIDE });
  const image = new ImageData(SIDE, SIDE);
  for (let i = 0; i < SIDE * SIDE; i++) image.data.set([ad[i * 3], ad[i * 3 + 1], ad[i * 3 + 2], 255], i * 4);
  canvas.getContext("2d").putImageData(image, 0, 0);
  const url = new TextDecoder().decode(link);
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", `Advertisement that leads to ${url}`);
  place.replaceChildren(canvas);
  if (url.startsWith("https://")) place.href = url;
}

const owner = new URLSearchParams(location.search).get("owner") ?? "";
if (/^[GC][A-Z2-7]{55}$/.test(owner)) {
  document.getElementById("space").href = `./space.html?owner=${owner}`;
  show(owner).catch(() => show(owner)).catch(() => {});
}
