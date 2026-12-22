// Talks to the contract with temporary accounts that hold test money.
import { Keypair, contract, rpc } from "@stellar/stellar-sdk";
import { Buffer } from "buffer";
import deployment from "./deployment.json" with { type: "json" };

export const XLM = 10_000_000; // One XLM in its smallest unit.
// The most we pay to go first, 0.1 XLM. About three offers fit in one ledger, and offers
// with the lowest fee waited up to 40 seconds in our tests.
const PRIORITY = "1000000";
export const ANSWERS = ["yes", "no", "unsure"];
const { contract: contractId, rpc: rpcUrl, passphrase: networkPassphrase, faucet, explorer } = deployment;
const options = { allowHttp: rpcUrl.startsWith("http://localhost") };
const server = new rpc.Server(rpcUrl, options);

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
  const client = await contract.Client.from({
    ...options,
    contractId,
    rpcUrl,
    networkPassphrase,
    publicKey: keys.publicKey(),
    ...contract.basicNodeSigner(keys, networkPassphrase),
  });
  return new Party(keys.publicKey(), client);
}

class Party {
  constructor(address, client) {
    this.address = address;
    this.client = client;
  }

  async balance() {
    const entry = await server.getAccountEntry(this.address);
    return Number(entry.balance) / XLM;
  }

  /** Reads from the contract. Free, and changes nothing. */
  async read(method, args) {
    const { result } = await this.client[method](args);
    if (result?.isErr?.()) throw new Error(result.unwrapErr().message);
    return result?.unwrap ? result.unwrap() : result;
  }

  /** Signs and sends one call. Returns its value and transaction hash. */
  async send(method, args) {
    const call = await this.client[method](args, { fee: PRIORITY });
    if (call.result?.isErr?.()) throw new Error(call.result.unwrapErr().message);
    const sent = await call.signAndSend();
    const { hash } = sent.sendTransactionResponse;
    if (sent.getTransactionResponse?.status !== "SUCCESS")
      throw new Error(`Stellar didn’t complete this request. Check transaction ${hash}.`);
    return { value: sent.result?.unwrap ? sent.result.unwrap() : sent.result, hash };
  }
}

export const toBytes = (pixels) => Buffer.from(pixels);
