// Talks to the contract on Stellar's test network with temporary accounts.
import { Horizon, Keypair, Networks, contract, scValToNative } from "@stellar/stellar-sdk";
import { Buffer } from "buffer";
import { evidence } from "./image.js";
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

/** A new funded test account that lives only in this page. */
export async function createAccount() {
  const keys = Keypair.random();
  const response = await fetch(`https://friendbot.stellar.org?addr=${keys.publicKey()}`);
  if (!response.ok) throw new Error("The test network's faucet is busy. Try again in a minute.");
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
  async send(method, args) {
    const call = await this.client[method](args);
    const simulated = call.result;
    if (simulated?.isErr?.()) throw new Error(simulated.unwrapErr().message);
    const sent = await call.signAndSend();
    const value = sent.result?.unwrap ? sent.result.unwrap() : sent.result;
    return { value, hash: sent.sendTransactionResponse.hash, response: sent.getTransactionResponse };
  }

  open({ provider, fee, bond, input, deliverSecs, reviewSecs }) {
    return this.send("open", {
      buyer: this.address,
      provider,
      fee,
      bond,
      input: Buffer.from(input.root),
      deliver_secs: BigInt(deliverSecs),
      review_secs: BigInt(reviewSecs),
    });
  }
  deliver(id, output) {
    return this.send("deliver", { id, output: Buffer.from(output.root) });
  }
  demand(id, y) {
    return this.send("demand", { id, y });
  }
  async show(id, output, y) {
    const sent = await this.send("show", { id, row: Buffer.from(output.record(y)) });
    const event = sent.response.events.contractEventsXdr.flat().find(
      (e) => scValToNative(e.body.value.topics[0]) === "shown",
    );
    return { ...sent, shown: scValToNative(event.body.value.data) };
  }
  default(id) {
    return this.send("default_", { id });
  }
  dispute(id, input, output, x, y) {
    const { rows, delivered_row } = evidence(input, output, y);
    return this.send("dispute", {
      id,
      x,
      y,
      rows: Buffer.from(rows),
      delivered_row: Buffer.from(delivered_row),
    });
  }
  settle(id) {
    return this.send("settle", { id });
  }
  async job(id) {
    const job = (await this.client.job({ id })).result.unwrap();
    return { ...job, state: STATES[job.state] };
  }
}
