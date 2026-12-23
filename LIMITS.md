# Limits

What Pilku can't do, or does with conditions. It runs on Stellar's test network, with test money.

## The AI

- The AI looks only at the picture. It can't read, and a plain page that only says BEER went up in our tests. It doesn't open the ad's link.
- It confuses some drinks. Dark iced coffee in a glass is often refused.
- What an owner teaches is public, as numbers. An owner who taught something wrong can make a new fine-tuning.

## Ads and payments

- The picture depends on a server that keeps recent transactions. If none has it, the frame stays empty, and the contract still knows which picture it was.
- An ad stays up for about a week at most. The owner can guarantee up to five days of it.
- Taking an ad down does not return the payment.
- Varial 5.55 can't sign a whole transaction with a picture in it: it fails above about 63,000 bytes, and an offer has about 100,000. So the wallet signs only the permission for that picture, that space and that payment. A helper account made in the browser sends the transaction and pays the network fee. It gets its money from the test network's faucet, so on the main network someone would have to pay for it.
- One offer takes a large part of a ledger. In our test three offers fit in one ledger, so busy moments mean a wait.

## Ad spaces and accounts

- Ad spaces can't be deleted. An owner can take the ad down, remove the code from the website and hide the space from the list.
- Anyone can put a space in the list with any address. Nobody checks that the website is theirs, so advertisers should visit it and see whether the ad space is there.
- A guest account lives in the browser that made it. Clearing the browser's data loses it.

How often the AI is right is in the [README](README.md#how-often-the-ai-is-right).
