// The ad on someone's website. It asks the ledger which ad is up and reads its picture from the
// transaction that brought it. Uses no library, so the page it sits on stays fast.
import deployment from "./deployment.json" with { type: "json" };
import { NO_SITE, addressValue, ask, findPicture, fromBase64, inside, number, numberValue, toBase64 } from "./find.js";

const SIDE = 128;

/** The ledger's name for the stored item `Ad(owner, space)`, written as XDR. */
const ledgerKey = (owner, space) => [
  ...number(6), // contract data
  ...number(1), ...inside(deployment.contract),
  ...number(16), ...number(1), ...number(3), // a list of three values
  ...number(15), ...number(2), 65, 100, 0, 0, // the symbol "Ad"
  ...addressValue(owner),
  ...numberValue(space),
  ...number(0), // temporary storage
];

/** Reads the kinds of values that an ad has: a number, bytes, a text, or named values. */
function decode(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  let at = 0;
  const next = () => view.getUint32((at += 4) - 4);
  const value = () => {
    const kind = next();
    if (kind === 3) return next();
    if (kind === 17) {
      next(); // it has values
      const named = {};
      for (let left = next(); left > 0; left--) named[value()] = value();
      return named;
    }
    const size = next();
    const found = bytes.slice(at, at + size);
    at += Math.ceil(size / 4) * 4;
    return kind === 13 ? found : new TextDecoder().decode(found);
  };
  return value();
}

async function current(owner, space) {
  const key = ledgerKey(owner, space);
  const { entries, latestLedger } = await ask("getLedgerEntries", { keys: [toBase64(key)] });
  if (!entries?.length || entries[0].liveUntilLedgerSeq < latestLedger) return null;
  return decode(fromBase64(entries[0].xdr).subarray(key.length + 4)); // The entry repeats the key after 4 extra bytes.
}

async function show(owner, space) {
  const ad = await current(owner, space);
  const pixels = ad && (await findPicture(owner, space, ad));
  const place = document.getElementById("ad");
  if (!pixels) {
    place.textContent = ad ? "" : "This ad space is free";
    place.href = document.getElementById("space").href;
    return;
  }
  const canvas = Object.assign(document.createElement("canvas"), { width: SIDE, height: SIDE });
  const image = new ImageData(SIDE, SIDE);
  for (let i = 0; i < SIDE * SIDE; i++) image.data.set([pixels[i * 3], pixels[i * 3 + 1], pixels[i * 3 + 2], 255], i * 4);
  canvas.getContext("2d").putImageData(image, 0, 0);
  canvas.setAttribute("role", "img");
  const site = ad.link.startsWith(NO_SITE) && ad.link !== NO_SITE;
  canvas.setAttribute("aria-label", site ? `Advertisement for ${ad.link}` : "Advertisement");
  place.replaceChildren(canvas);
  if (site) place.href = ad.link;
  else place.removeAttribute("href");
}

const given = new URLSearchParams(location.search);
const owner = given.get("owner") ?? "";
const space = Number(given.get("space") ?? 1);
if (/^[GC][A-Z2-7]{55}$/.test(owner)) {
  document.getElementById("space").href = `./space.html?owner=${owner}&space=${space}`;
  show(owner, space).catch(() => show(owner, space)).catch(() => {});
}
