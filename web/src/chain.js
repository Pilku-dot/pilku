// Talks to the contract, with a guest account made here or with the Varial wallet.
import { Address, Contract, Keypair, Operation, SorobanDataBuilder, TransactionBuilder, contract, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { Buffer } from "buffer";
import deployment from "./deployment.json" with { type: "json" };

export const XLM = 10_000_000; // One XLM in its smallest unit.
// The most we bid to go first, in 0.0000001 XLM. About three offers fit in one ledger, and the
// network sometimes drops one without telling. Stellar takes a replacement at ten times the bid.
const BIDS = ["100000", "1000000", "10000000"];
const { contract: contractId, rpc: rpcUrl, backup, passphrase: networkPassphrase, faucet, explorer } = deployment;
const options = { allowHttp: rpcUrl.startsWith("http://localhost") };
// Without a limit, one broken connection would leave the page waiting forever. An ad is
// 65 KB to send, which took up to 15 seconds on a connection that lost 8% of its data.
const servers = [rpcUrl, backup].filter(Boolean).map((url) => new rpc.Server(url, { ...options, timeout: 16000 }));
// The library adds its name and version to each request, and Gateway's server refuses unknown headers from a web page.
for (const { httpClient } of servers) for (const name of ["X-Client-Name", "X-Client-Version"]) delete httpClient.defaults.headers[name];
let best = servers[0]; // Where the next question goes first.
const LATE = 5000; // After this long without an answer, we also ask the other server.

export const contractUrl = explorer && `${explorer}/contract/${contractId}?filter=interface`;
export const txUrl = (hash) => explorer && `${explorer}/tx/${hash}`;

const connect = (signer) => steady((server) => contract.Client.from({ ...options, server, contractId, rpcUrl, networkPassphrase, ...signer }));

/** Only reads. Needs no account. */
export const reader = async () => new Party(null, await connect({}));

async function fund(address) {
  for (let tries = 3; tries; tries--) {
    const reply = await fetch(`${faucet}?addr=${address}`, { signal: AbortSignal.timeout(20000) }).catch(() => null);
    // A late answer may still have brought the money.
    if (reply?.ok || (await steady((server) => server.getAccountEntry(address), 2).catch(() => null))) return;
  }
  throw new Error("The test network couldn’t create an account. Try again in a minute.");
}

/** Makes a test account, or finds the one saved in this browser. Never ask a visitor for a key. */
export async function account(slot, storage = sessionStorage) {
  const name = `pilku-${contractId}-${slot}`;
  const saved = storage.getItem(name);
  const keys = saved ? Keypair.fromSecret(saved) : Keypair.random();
  if (!saved) {
    await fund(keys.publicKey());
    storage.setItem(name, keys.secret());
  }
  return new Party(keys.publicKey(), await connect({ publicKey: keys.publicKey(), ...contract.basicNodeSigner(keys, networkPassphrase) }));
}

/** Whether the Varial wallet is installed in this browser. */
export const hasWallet = async () => !!(await (await import("@stellar/varial-sdk")).isConnected()).isConnected;

/** Connects Varial, Stellar's browser wallet, called Freighter until 2026. It signs, and its key never reaches this page. */
export async function wallet() {
  const varial = await import("@stellar/varial-sdk");
  const checked = (reply) => {
    if (reply.error) throw new Error(reply.error.message ?? "The wallet didn’t answer.");
    return reply;
  };
  const { address } = checked(await varial.requestAccess());
  if (checked(await varial.getNetworkDetails()).networkPassphrase !== networkPassphrase) throw new Error("Choose Test Net in Varial, then connect again.");
  await steady((server) => server.getAccountEntry(address), 2).catch(() => fund(address));
  const signTransaction = async (xdr, given) => checked(await varial.signTransaction(xdr, { ...given, networkPassphrase, address }));
  const party = new Party(address, await connect({ publicKey: address, signTransaction }));
  party.bids = BIDS.slice(1, 2); // One bid, so the wallet asks for one signature.
  // Varial 5.55 fails to return a signed request of more than about 63,000 bytes, and one with a
  // picture has about 100,000. So the owner of the wallet signs only the permission: this picture,
  // this ad space, this payment. A helper account made here sends it and pays the network fee.
  party.helper = () => account("helper", localStorage);
  party.allow = async (entry) => checked(await varial.signAuthEntry(entry, { networkPassphrase, address }));
  return party;
}

class Party {
  constructor(address, client) {
    this.address = address;
    this.client = client;
    this.bids = BIDS;
  }

  async balance() {
    const entry = await steady((server) => server.getAccountEntry(this.address));
    return Number(entry.balance) / XLM;
  }

  /** Reads from the contract. Free, and changes nothing. */
  async read(method, args) {
    const { result } = await steady((server) => this.client[method](args, { server }));
    if (result?.isErr?.()) throw new Error(result.unwrapErr().message);
    return result?.unwrap ? result.unwrap() : result;
  }

  /** Keeps an AI and the contract itself for 30 more days. Stellar lets any account do this. */
  async renew({ tag, number }) {
    const from = await steady((server) => server.getAccount(this.address));
    const data = new SorobanDataBuilder().setReadOnly([...(tag === "Rule" ? ruleKeys(number) : [stored("Taste", this.address, number)]), ...(await steady(ownKeys))]).build();
    const plain = new TransactionBuilder(from, { fee: BIDS[1], networkPassphrase })
      .addOperation(Operation.extendFootprintTtl({ extendTo: MONTH }))
      .setSorobanData(data)
      .setTimeout(60)
      .build();
    const ready = await steady((server) => server.prepareTransaction(plain));
    const { signedTxXdr } = await this.client.options.signTransaction(ready.toXDR(), { networkPassphrase });
    const { hash } = await steady((server) => server.sendTransaction(TransactionBuilder.fromXDR(signedTxXdr, networkPassphrase)));
    const done = await arrival([hash], 60000);
    if (done?.status !== "SUCCESS") throw new Error("Stellar didn’t complete this request. Try again.");
    return { hash };
  }

  /**
   * Signs and sends one call. Returns its value and transaction hash. If someone else changed the
   * same thing at the same moment, such as the list of spaces, Stellar undoes this call. Then it's
   * safe to repeat, and the contract says what is wrong if it can't work any more.
   */
  async send(method, args, tries = 4) {
    const hashes = [];
    const large = Object.values(args).some((value) => value?.length > 40000);
    const helper = large && this.helper ? await this.helper() : null;
    const { client } = helper ?? this;
    let place; // The account's next number. Stellar uses each number once, so a resend can't pay twice.
    for (const [i, fee] of this.bids.entries()) {
      const call = await steady((server) => client[method](args, { fee, server })).catch((error) => {
        if (!hashes.length) throw error; // Otherwise keep looking for the one already sent.
      });
      if (!hashes.length && call.result?.isErr?.()) throw new Error(call.result.unwrapErr().message);
      place ??= call.built.sequence;
      if (call?.built?.sequence === place) {
        if (helper && call.needsNonInvokerSigningBy().includes(this.address)) await call.signAuthEntries({ address: this.address, signAuthEntry: this.allow });
        await call.sign();
        // If the connection drops here, the request may still have arrived, so keep looking for it.
        let sent = 0;
        const { status } = await steady((server) => (sent++, server.sendTransaction(call.signed))).catch(() => ({}));
        // Stellar refuses a second copy of something it already did, so that isn't a failure.
        if (status !== "ERROR" || sent > 1) hashes.push(Buffer.from(call.signed.hash()).toString("hex"));
        else if (!hashes.length) throw new Error("Stellar didn’t accept this request. Try again.");
      }
      const done = await arrival(hashes, i === this.bids.length - 1 ? 60000 : 12000);
      if (done?.status === "SUCCESS") {
        const value = this.client.spec.funcResToNative(method, done.returnValue);
        return { value: value?.unwrap ? value.unwrap() : value, hash: done.txHash };
      }
      if (done && tries > 1) return this.send(method, args, tries - 1);
      if (done) throw new Error(`Stellar didn’t complete this request. Check transaction ${done.txHash}.`);
    }
    throw new Error("The test network is very busy. Reload the page to see if the request arrived.");
  }
}

const MONTH = 30 * 17280; // Ledgers, one every five seconds. The same as KEEP in the contract.
const scVal = (value) => (typeof value === "string" ? new Address(value).toScVal() : xdr.ScVal.scvU32(value));
const stored = (name, ...values) =>
  xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contractId).toScAddress(),
      key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(name), ...values.map(scVal)]),
      durability: xdr.ContractDataDurability.persistent,
    }),
  );
const ruleKeys = (rule) => [stored("Rule", rule), ...[0, 1, 2].map((part) => stored("Model", rule, part))];

/** The stored items `name(...first, 1)`, `name(...first, 2)` and so on, with the day until which their storage is paid. */
async function numbered(name, ...first) {
  const all = [];
  for (let from = 1; ; from += 100) {
    const keys = Array.from({ length: 100 }, (_, i) => stored(name, ...first, from + i));
    const { entries, latestLedger } = await steady((server) => server.getLedgerEntries(...keys));
    for (const { key, val, liveUntilLedgerSeq } of entries) {
      const left = liveUntilLedgerSeq - latestLedger;
      const number = scValToNative(key.contractData.key).at(-1);
      if (left > 0) all.push({ number, ...scValToNative(val.contractData.val), until: new Date(Date.now() + left * 5000) });
    }
    if (!entries.length) return all.sort((a, b) => a.number - b.number);
  }
}

/** Every rule in the contract. */
export const rules = () => numbered("Rule");
/** What an account taught. */
export const tastes = (owner) => numbered("Taste", owner);

/** Every ad space whose owner wants it in the list, the newest first. */
export async function listings() {
  const lines = (await numbered("Listing")).reverse();
  const all = [];
  for (let from = 0; from < lines.length; from += 100) {
    const some = lines.slice(from, from + 100);
    const { entries, latestLedger } = await steady((server) => server.getLedgerEntries(...some.map(({ owner, space }) => stored("Space", owner, space))));
    const found = new Map(entries.filter((one) => one.liveUntilLedgerSeq > latestLedger).map(({ key, val }) => [scValToNative(key.contractData.key).slice(1).join(), scValToNative(val.contractData.val)]));
    for (const { owner, space: number } of some) {
      const space = found.get([owner, number].join());
      if (!space?.terms.listed) continue;
      const [tag, ...values] = space.terms.judge;
      all.push({ ...space, owner, number, terms: { ...space.terms, judge: { tag, values } } });
    }
  }
  return all;
}

/** The contract and its code. */
async function ownKeys(server) {
  const contract = new Contract(contractId).getFootprint();
  const { entries } = await server.getLedgerEntries(contract);
  const hash = entries[0].val.contractData.val.instance.executable.wasmHash;
  return [contract, xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash }))];
}

/**
 * Asks the other server if the connection fails, the first one is too busy or its answer is late,
 * and takes the first answer. Only for requests that are safe to repeat. A no from the contract is an answer, not
 * a failure, so it doesn't come through here.
 */
function steady(ask, tries = 4) {
  return new Promise((resolve, reject) => {
    let turn = servers.indexOf(best);
    let left = tries;
    let open = 0;
    let timer;
    const again = (pause) => {
      clearTimeout(timer);
      if (left) timer = setTimeout(next, pause);
    };
    const next = async () => {
      const server = servers[turn++ % servers.length];
      left -= 1;
      open += 1;
      again(LATE);
      try {
        resolve(await ask(server));
        best = server;
        left = 0;
        clearTimeout(timer);
      } catch (error) {
        open -= 1;
        again(1000 * (tries - left));
        if (!left && !open) reject(error);
      }
    };
    next();
  });
}

/** Waits until one of these transactions is in a ledger, asking every server. */
function arrival(hashes, patience) {
  return new Promise((resolve) => {
    const stop = (found) => {
      clearInterval(asking);
      clearTimeout(end);
      resolve(found);
    };
    const look = async (server, hash) => {
      const found = await server.getTransaction(hash).catch(() => null);
      if (!found || found.status === "NOT_FOUND") return;
      best = server; // It knows the newest ledger, so the next questions go there.
      stop(found);
    };
    const asking = setInterval(() => servers.forEach((server) => hashes.forEach((hash) => look(server, hash))), 1000);
    const end = setTimeout(stop, patience);
  });
}

export const toBytes = (pixels) => Buffer.from(pixels);
