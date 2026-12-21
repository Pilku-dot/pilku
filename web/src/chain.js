// Talks to the contract on Stellar's test network with temporary accounts.
import { Horizon, Keypair, Networks, contract, rpc, scValToNative } from "@stellar/stellar-sdk";
import { Buffer } from "buffer";
import { evidence, roots } from "./image.js";
import deployment from "./deployment.json" with { type: "json" };

export const CONTRACT = deployment.contract;
export const XLM = 10_000_000n; // One XLM in its smallest unit.
export const STATES = ["Open", "Delivered", "Paid", "Refunded", "Cancelled"];

const RPC = "https://soroban-testnet.stellar.org";
const horizon = new Horizon.Server("https://horizon-testnet.stellar.org");
const EXPLORER = "https://stellar.expert/explorer/testnet";

export const contractUrl = `${EXPLORER}/contract/${CONTRACT}`;
export const txUrl = (hash) => `${EXPLORER}/tx/${hash}`;
export const accountUrl = (address) => `${EXPLORER}/account/${address}`;

// Only disposable testnet keys. Never ask a visitor to supply a key.
export async function createAccount(slot) {
  const saved = slot && sessionStorage.getItem(slot);
  const keys = saved ? Keypair.fromSecret(saved) : Keypair.random();
  if (!saved) {
    const response = await fetch(`https://friendbot.stellar.org?addr=${keys.publicKey()}`, {
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) throw new Error("The test network's faucet is busy. Try again in a minute.");
    if (slot) sessionStorage.setItem(slot, keys.secret());
  }
  return new Party(
    keys,
    await contract.Client.from({
      contractId: CONTRACT,
      rpcUrl: RPC,
      networkPassphrase: Networks.TESTNET,
      publicKey: keys.publicKey(),
      ...contract.basicNodeSigner(keys, Networks.TESTNET),
    }),
  );
}

export async function ledgerTime() {
  const ledger = await new rpc.Server(RPC).getLatestLedger();
  return Number(ledger.closeTime);
}

// Recover the job number even if the tab reloaded while open was awaiting confirmation.
export async function opening(hash) {
  const tx = await new rpc.Server(RPC).getTransaction(hash);
  if (tx.status === "FAILED") return null;
  if (tx.status !== "SUCCESS")
    throw new Error("The network hasn’t confirmed the order yet. Check again in a few seconds.");
  return scValToNative(tx.returnValue);
}

export class Party {
  constructor(keys, client) {
    this.client = client;
    this.address = keys.publicKey();
  }

  async balance() {
    const account = await horizon.loadAccount(this.address);
    return Number(account.balances.find((b) => b.asset_type === "native").balance);
  }

  /** Sends one contract call and returns its value and transaction hash. */
  async send(method, args, beforeSend, retries = 6) {
    const call = await this.client[method](args);
    const simulated = call.result;
    if (simulated?.isErr?.()) throw new Error(simulated.unwrapErr().message);
    await call.sign();
    beforeSend?.(Buffer.from(call.signed.hash()).toString("hex"));
    const sent = await call.send();
    const { hash } = sent.sendTransactionResponse;
    const response = sent.getTransactionResponse;
    // Concurrent opens can reserve the job number used in simulation. Only
    // rebuild after a confirmed failure. Never repeat an unconfirmed payment.
    if (method === "open" && response.status === "FAILED" && retries > 0) {
      return this.send(method, args, beforeSend, retries - 1);
    }
    if (response.status !== "SUCCESS")
      throw new Error(`Stellar could not complete this request. Check transaction ${hash}.`);
    const result = sent.result;
    return { value: result?.unwrap ? result.unwrap() : result, hash, response };
  }

  open({ provider, fee, bond, input, deliverSecs, reviewSecs, answerSecs }, beforeSend) {
    return this.send(
      "open",
      {
        buyer: this.address,
        provider,
        fee,
        bond,
        input: Buffer.from(roots(input)),
        deliver_secs: BigInt(deliverSecs),
        review_secs: BigInt(reviewSecs),
        answer_secs: BigInt(answerSecs),
      },
      beforeSend,
    );
  }
  deliver(id, output, beforeSend) {
    return this.send("deliver", { id, output: Buffer.from(roots(output)) }, beforeSend);
  }
  demand(id, y, photo = 0, beforeSend) {
    return this.send("demand", { id, photo, y }, beforeSend);
  }
  async show(id, output, y) {
    const sent = await this.send("show", { id, row: Buffer.from(output.record(y)) });
    const event = sent.response.events.contractEventsXdr
      .flat()
      .find((e) => scValToNative(e.body.value.topics[0]) === "shown");
    return { ...sent, shown: scValToNative(event.body.value.data) };
  }
  default(id, beforeSend) {
    return this.send("default_", { id }, beforeSend);
  }
  dispute(id, input, output, x, y, photo = 0) {
    const { rows, delivered_row } = evidence(input, output, y);
    return this.send("dispute", {
      id,
      photo,
      x,
      y,
      rows: Buffer.from(rows),
      delivered_row: Buffer.from(delivered_row),
    });
  }
  cancel(id) {
    return this.send("cancel", { id });
  }
  settle(id) {
    return this.send("settle", { id });
  }
  async job(id) {
    const job = (await this.client.job({ id })).result.unwrap();
    return { ...job, state: STATES[job.state] };
  }
}
