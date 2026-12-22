#!/usr/bin/env bash
# Builds the contract, puts it on a Stellar network with its AI, and points the page at it.
#   tools/deploy.sh local     a private network on this computer (see README)
#   tools/deploy.sh testnet   Stellar's public test network
# The deployer is a throwaway test account kept in .secrets (not in the repo).
set -euo pipefail
cd "$(dirname "$0")/.."
case "${1:-local}" in
  local) RPC=http://localhost:8000/rpc PHRASE="Standalone Network ; February 2017" BOT=http://localhost:8000/friendbot EXPLORER= ;;
  testnet) RPC=https://soroban-testnet.stellar.org PHRASE="Test SDF Network ; September 2015" BOT=https://friendbot.stellar.org EXPLORER=https://stellar.expert/explorer/testnet ;;
  *) echo "Use local or testnet" >&2; exit 1 ;;
esac
CONFIG="$PWD/.secrets"
NET=(--rpc-url "$RPC" --network-passphrase "$PHRASE" --config-dir "$CONFIG")
mkdir -p "$CONFIG"

(cd contract && stellar contract build)
stellar keys address deployer --config-dir "$CONFIG" >/dev/null 2>&1 ||
  stellar keys generate deployer --config-dir "$CONFIG"
curl -s -o /dev/null "$BOT?addr=$(stellar keys address deployer --config-dir "$CONFIG")" # harmless if it has funds
[ "$1" = testnet ] || stellar contract asset deploy --asset native --source deployer "${NET[@]}" >/dev/null 2>&1 || true
TOKEN=$(stellar contract id asset --asset native "${NET[@]}")
ID=$(stellar contract deploy --wasm contract/target/wasm32v1-none/release/pilku.wasm --source deployer "${NET[@]}" -- --token "$TOKEN")

PARTS=$(mktemp -d)
trap 'rm -rf "$PARTS"' EXIT
split -b 60000 -d -a 1 model/model.bin "$PARTS/part"
HASHES=$(sha256sum "$PARTS"/part? | awk '{printf "%s\"%s\"", (NR > 1 ? "," : ""), $1}')
# Below low the ad goes up, from high on it is refused. Chosen on 1,044 ads kept out of
# training: 5% of those with alcohol scored below low, and 5% of the others high or more.
RULE=$(stellar contract invoke --id "$ID" --source deployer "${NET[@]}" -- add_rule \
  --rule "{\"name\":\"No alcohol\",\"low\":-56669,\"high\":12390,\"hashes\":[$HASHES]}")
[ "$RULE" = 1 ]
for part in 0 1 2; do
  stellar contract invoke --id "$ID" --source deployer "${NET[@]}" -- install --rule 1 --part "$part" --bytes-file-path "$PARTS/part$part"
done

printf '{\n  "contract": "%s",\n  "rpc": "%s",\n  "passphrase": "%s",\n  "faucet": "%s",\n  "explorer": "%s"\n}\n' \
  "$ID" "$RPC" "$PHRASE" "$BOT" "$EXPLORER" > web/src/deployment.json
cat web/src/deployment.json
