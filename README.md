# Pixel Court

**Pay for AI photo work. One wrong pixel gets your money back.**

You pay someone to run a specific AI on your photo. They could run something cheaper and keep the difference, and you would have a hard time proving it. Pixel Court is a Stellar contract that can check.

1. **Lock.** The buyer locks the payment. The provider delivers and locks a deposit.
2. **Check.** The buyer recalculates a few random pixels on their own device.
3. **Dispute.** If a pixel is wrong, the buyer sends that one pixel to the contract. The contract runs the AI itself, for that pixel only.
4. **Payout.** Wrong pixel: the buyer gets the payment and the deposit. No wrong pixel proven in time: the provider gets both.

Missing a photo? During review the buyer can request up to three output rows per job. Each request blocks payout. The provider has 60 seconds to publish the row and its proof. The buyer then has at least 60 seconds to check it. Anyone can trigger a refund of both amounts if an answer is late. The requester pays the request fee and the provider pays to answer. These requests test availability of selected rows. They cannot guarantee receipt of an entire file.

## See it on Stellar

Original single-photo testnet contract before row requests: [`CABCCOXN…ZRSQ`](https://stellar.expert/explorer/testnet/contract/CABCCOXN2EB5VNUQNVGBLQWJBQBHJCWQR4EZD5LMH5C5EJNTFYW7ZRSQ)

| What happened | Transaction | Network fee |
|---|---|---|
| Buyer locked 10 XLM | [54d976f3](https://stellar.expert/explorer/testnet/tx/54d976f3fb189ce9349bab36b79e404250167cb47a5b4a42f7f9623040fe9e26) | 0.2227 XLM |
| Provider delivered a fake, locked 20 XLM | [984bd9e6](https://stellar.expert/explorer/testnet/tx/984bd9e66afbbf180475e193f25efa055e6e7a2d23f05fee6168969c8cbacc80) | 0.0009 XLM |
| Contract found 166 where the AI makes 255, buyer got 30 XLM | [25ae1ade](https://stellar.expert/explorer/testnet/tx/25ae1ade0dd9db23b6d7843d713a9545293f2fbbc8fb36598f512326fd393876) | 0.0072 XLM |
| In another job, an honest provider was paid | [9a26649a](https://stellar.expert/explorer/testnet/tx/9a26649a939954990170f33184e366543675195927e635b04bd9fb44107c0799) | 0.0008 XLM |

## Run it

The page needs no wallet. It creates two test accounts with test money.

```bash
cd web && npm ci && npm run dev
```

Contract tests (Rust 1.95):

```bash
cd contract && cargo test
```

The full story on the test network, from the command line:

```bash
cd web && npm run e2e
```

To install your own copy of the contract, with Stellar CLI 30.1.0 on your path:

```bash
./tools/deploy.sh
```

## How one pixel can settle it

- **Same answer everywhere.** The AI's weights are whole numbers, not decimals, so a browser, a server and the contract all get exactly the same result.
- **One pixel is cheap.** Each output pixel depends on an 11 × 11 patch of the small photo. The contract recalculates that patch through all four layers of the AI, 119,652 bytes of weights.
- **Nobody can change the evidence.** Both photos are fixed in advance by a hash of their rows. The contract accepts only rows that belong to the photos in that job.
- **Nothing to steal.** Anyone can submit a dispute, but the money always goes to the buyer.

| Path | What it holds |
|---|---|
| [contract/src/lib.rs](contract/src/lib.rs) | Jobs, money, deadlines, evidence checks |
| [contract/src/model.rs](contract/src/model.rs) | The AI, one pixel at a time |
| [web/src](web/src) | The page, and the same checks in the browser |
| [tools](tools) | Deploy, end-to-end runs, and the script that rebuilds the model files |

## What it doesn't do yet

- It judges one AI model, on brightness, for photos up to 224 × 224.
- Random checks catch a provider who fakes most of a photo. They will often miss a handful of changed pixels.
- The demo's two deliveries were made beforehand by [tools/make_fixtures.py](tools/make_fixtures.py).

## Credits

The AI is the [sub-pixel super-resolution network](https://github.com/onnx/models/tree/main/validated/vision/super_resolution/sub_pixel_cnn_2016) from the ONNX Model Zoo (Apache-2.0), converted to whole numbers. The coffee photo is by Rachel Michetti (CC0), from scikit-image. The idea of settling disputed AI work by recalculating a small part comes from [opML](https://arxiv.org/abs/2401.17555) and [Verde](https://arxiv.org/abs/2502.19405).
