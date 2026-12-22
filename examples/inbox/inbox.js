// Speaks to the inbox contract from a web page. Needs @stellar/stellar-sdk and
// @stellar/varial-sdk. All amounts are in stroops: 1 XLM is 10,000,000.
import { contract, nativeToScVal, rpc } from "@stellar/stellar-sdk";

export const TESTNET = { rpcUrl: "https://soroban-testnet.stellar.org", networkPassphrase: "Test SDF Network ; September 2015" };
export const ANSWERS = ["yes", "no", "not sure"];

/** Asks the Varial wallet for the account. The wallet signs, so the page never sees a key. */
export async function connectWallet(network = TESTNET) {
  const varial = await import("@stellar/varial-sdk");
  const { address, error } = await varial.requestAccess();
  if (error) throw new Error(error.message);
  const signTransaction = async (text, options) => {
    const signed = await varial.signTransaction(text, { ...options, networkPassphrase: network.networkPassphrase, address });
    if (signed.error) throw new Error(signed.error.message);
    return signed;
  };
  return { address, signTransaction };
}

/** What Pilku expects: the middle of the picture, 128 x 128, three bytes per pixel. */
export async function toPicture(file) {
  const image = await createImageBitmap(file);
  const canvas = Object.assign(document.createElement("canvas"), { width: 128, height: 128 });
  const context = canvas.getContext("2d");
  const side = Math.min(image.width, image.height);
  context.fillStyle = "#fff";
  context.fillRect(0, 0, 128, 128);
  context.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, 128, 128);
  const { data } = context.getImageData(0, 0, 128, 128);
  return Uint8Array.from({ length: 128 * 128 * 3 }, (_, i) => data[Math.floor(i / 3) * 4 + (i % 3)]);
}

/** The inbox contract, used by one account. */
export async function inboxes(contractId, { address, signTransaction }, network = TESTNET) {
  const allowHttp = network.rpcUrl.startsWith("http://");
  const client = await contract.Client.from({ contractId, publicKey: address, signTransaction, allowHttp, ...network });
  const server = new rpc.Server(network.rpcUrl, { allowHttp });
  const send = async (name, values) => {
    const ready = await client[name](values, { fee: "1000000" });
    return (await ready.signAndSend()).result.unwrap();
  };
  const read = async (name, values) => (await client[name](values)).result.unwrap();
  return {
    /** `taste` is the number of the fine-tuning in Pilku. `days` is at most 5. Returns the inbox's number. */
    open: (taste, reward, days) => send("open", { owner: address, taste, reward: BigInt(reward), until: BigInt(Math.floor(Date.now() / 1000 + days * 86_400)) }),
    /** Returns "yes", "no" or "not sure". After a "no" nothing was stored. */
    send: async (inbox, picture, link) => ANSWERS[await send("send", { inbox, sender: address, picture: Buffer.from(picture), link })],
    pick: (inbox, number) => send("pick", { inbox, number }),
    close: (inbox) => send("close", { inbox }),
    inbox: (inbox) => read("inbox", { inbox }),
    /** One picture that arrived, with its 49,152 bytes, or null if servers no longer have it. */
    async sent(inbox, number) {
      const item = await read("sent", { inbox, number });
      const topics = [["arrived", "symbol"], [inbox, "u32"]].map(([value, type]) => nativeToScVal(value, { type }).toXDR("base64"));
      const { events } = await server.getEvents({ startLedger: item.ledger, endLedger: item.ledger + 1, filters: [{ type: "contract", contractIds: [contractId], topics: [topics] }] });
      for (const { txHash } of events) {
        const { envelopeXdr } = await server.getTransaction(txHash);
        const picture = pictureIn(envelopeXdr);
        const hash = Buffer.from(await crypto.subtle.digest("SHA-256", picture));
        if (hash.equals(Buffer.from(item.picture))) return { ...item, picture };
      }
      return null;
    },
  };
}

/** A transaction holds the picture as one value: its kind (13, bytes), its size, and the bytes. */
function pictureIn(envelope) {
  const bytes = Buffer.from(envelope.toXDR());
  const start = bytes.indexOf(Buffer.from([0, 0, 0, 13, 0, 0, 0xc0, 0]));
  return start < 0 ? Buffer.alloc(0) : bytes.subarray(start + 8, start + 8 + 49_152);
}
