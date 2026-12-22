// Finds an ad's picture. The contract keeps only its SHA-256 and the ledger it came in, so the
// picture is read from that transaction and compared. Uses no library, to keep the frame small.
import deployment from "./deployment.json" with { type: "json" };

/** What the contract stores for an ad without a website: it wants every address to start like this. */
export const NO_SITE = "https://";

const AD_BYTES = 128 * 128 * 3;
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const toBase64 = (bytes) => btoa(String.fromCharCode(...bytes));
export const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
export const number = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

const servers = [deployment.rpc, deployment.backup].filter(Boolean);

/** Asks a public server, and the next one if it fails or is late. */
export async function ask(method, params, left = servers.length) {
  try {
    return await askOne(servers[0], method, params, left > 1 ? 8000 : 16000);
  } catch (error) {
    if (left === 1) throw error;
    servers.push(servers.shift());
    return ask(method, params, left - 1);
  }
}

async function askOne(server, method, params, patience) {
  const reply = await fetch(server, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(patience),
  });
  const { result, error } = await reply.json();
  if (!result) throw new Error(error?.message ?? "The test network didn’t answer.");
  return result;
}

/** The 32 bytes inside a Stellar address such as G… or C…. */
export function inside(address) {
  let bits = "";
  for (const letter of address) bits += LETTERS.indexOf(letter).toString(2).padStart(5, "0");
  return bits.match(/.{8}/g).slice(1, 33).map((byte) => parseInt(byte, 2));
}

/** An address as the ledger writes it. */
export const addressValue = (address) => [...number(18), ...(address[0] === "C" ? number(1) : [...number(0), ...number(0)]), ...inside(address)];

/** A u32 as the ledger writes it. */
export const numberValue = (n) => [...number(3), ...number(n)];

/** The picture inside a transaction, if its SHA-256 is the right one. */
async function matching(transaction, sha256) {
  const view = new DataView(transaction.buffer);
  for (let at = 0; at + 4 + AD_BYTES <= transaction.length; at += 4) {
    if (view.getUint32(at) !== AD_BYTES) continue;
    const found = transaction.slice(at + 4, at + 4 + AD_BYTES);
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", found));
    if (hash.every((byte, i) => byte === sha256[i])) return found;
  }
}

/** The picture of an ad, or null if public servers no longer keep its transaction. */
export async function findPicture(owner, space, { picture, ledger }) {
  const { oldestLedger } = await ask("getHealth");
  if (ledger < oldestLedger) return null;
  const filters = [{ type: "contract", contractIds: [deployment.contract], topics: [["*", toBase64(addressValue(owner)), toBase64(numberValue(space))]] }];
  const { events } = await ask("getEvents", { startLedger: ledger, endLedger: ledger + 1, filters });
  for (const hash of new Set(events.map(({ txHash }) => txHash))) {
    const { envelopeXdr } = await ask("getTransaction", { hash });
    const found = envelopeXdr && (await matching(fromBase64(envelopeXdr), picture));
    if (found) return found;
  }
  return null;
}
