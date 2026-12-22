// Talks to the contract with temporary accounts that hold test money.
import { Keypair, contract, rpc } from "@stellar/stellar-sdk";
import { Buffer } from "buffer";
import deployment from "./deployment.json" with { type: "json" };

export const XLM = 10_000_000; // One XLM in its smallest unit.
// The most we bid to go first, in 0.0000001 XLM. About three offers fit in one ledger, and the
// network sometimes drops one without telling. Stellar takes a replacement at ten times the bid.
const BIDS = ["100000", "1000000", "10000000"];
const PATIENCE = [12000, 12000, 60000];
export const ANSWERS = ["yes", "no", "unsure"];
const { contract: contractId, rpc: rpcUrl, passphrase: networkPassphrase, faucet, explorer } = deployment;
const options = { allowHttp: rpcUrl.startsWith("http://localhost") };
// Without a limit, one broken connection would leave the page waiting forever.
const server = new rpc.Server(rpcUrl, { ...options, timeout: 10000 });

export const contractUrl = explorer && `${explorer}/contract/${contractId}`;
export const txUrl = (hash) => explorer && `${explorer}/tx/${hash}`;

/** Makes a throwaway account, or finds this tab's earlier one. Never ask a visitor for a key. */
export async function account(slot) {
  const name = `pilku-${contractId}-${slot}`;
  const saved = sessionStorage.getItem(name);
  const keys = saved ? Keypair.fromSecret(saved) : Keypair.random();
  if (!saved) {
    const reply = await fetch(`${faucet}?addr=${keys.publicKey()}`, { signal: AbortSignal.timeout(20000) });
    if (!reply.ok) throw new Error("The test network couldn’t create an account. Try again in a minute.");
    sessionStorage.setItem(name, keys.secret());
  }
  const client = await steady(() => contract.Client.from({
    ...options,
    server,
    contractId,
    rpcUrl,
    networkPassphrase,
    publicKey: keys.publicKey(),
    ...contract.basicNodeSigner(keys, networkPassphrase),
  }));
  return new Party(keys.publicKey(), client);
}

class Party {
  constructor(address, client) {
    this.address = address;
    this.client = client;
  }

  async balance() {
    const entry = await steady(() => server.getAccountEntry(this.address));
    return Number(entry.balance) / XLM;
  }

  /** Reads from the contract. Free, and changes nothing. */
  async read(method, args) {
    const { result } = await steady(() => this.client[method](args));
    if (result?.isErr?.()) throw new Error(result.unwrapErr().message);
    return result?.unwrap ? result.unwrap() : result;
  }

  /** Signs and sends one call. Returns its value and transaction hash. */
  async send(method, args) {
    const hashes = [];
    let place; // The account's next number. Stellar uses each number once, so a resend can't pay twice.
    for (const [i, fee] of BIDS.entries()) {
      const call = await steady(() => this.client[method](args, { fee })).catch((error) => {
        if (!hashes.length) throw error; // Otherwise keep looking for the one already sent.
      });
      if (!hashes.length && call.result?.isErr?.()) throw new Error(call.result.unwrapErr().message);
      place ??= call.built.sequence;
      if (call?.built?.sequence === place) {
        await call.sign();
        // If the connection drops here, the request may still have arrived, so keep looking for it.
        const { status } = await server.sendTransaction(call.signed).catch(() => ({}));
        if (status !== "ERROR") hashes.push(Buffer.from(call.signed.hash()).toString("hex"));
        else if (!hashes.length) throw new Error("Stellar didn’t accept this request. Try again.");
      }
      const done = await arrival(hashes, PATIENCE[i]);
      if (done?.status === "SUCCESS") {
        const value = this.client.spec.funcResToNative(method, done.returnValue);
        return { value: value?.unwrap ? value.unwrap() : value, hash: done.txHash };
      }
      if (done) throw new Error(`Stellar didn’t complete this request. Check transaction ${done.txHash}.`);
    }
    throw new Error("The test network is very busy. Reload the page to see if the request arrived.");
  }
}

/**
 * Asks again if the connection fails. Only for requests that change nothing. The library also says
 * “Account not found” when a request for the account fails.
 */
async function steady(ask, tries = 3) {
  try {
    return await ask();
  } catch (error) {
    if (tries === 1 || !/fetch|timeout|network|account not found/i.test(error.message)) throw error;
    return steady(ask, tries - 1);
  }
}

/** Waits until one of these transactions is in a ledger. */
async function arrival(hashes, patience) {
  for (const end = Date.now() + patience; Date.now() < end; ) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const found = await Promise.all(hashes.map((hash) => server.getTransaction(hash).catch(() => ({ status: "NOT_FOUND" }))));
    const done = found.find(({ status }) => status !== "NOT_FOUND");
    if (done) return done;
  }
}

export const toBytes = (pixels) => Buffer.from(pixels);
