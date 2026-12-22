#!/usr/bin/env bash
# Builds the contract, puts it on a Stellar network with its AI, and points the page at it.
#   tools/deploy.sh local     a private network on this computer (see README)
#   tools/deploy.sh testnet   Stellar's public test network
#   tools/deploy.sh testnet C...   finishes a contract whose deployment stopped halfway
# The deployer is a throwaway test account kept in .secrets (not in the repo).
set -euo pipefail
cd "$(dirname "$0")/.."
case "${1:-local}" in
  local) RPC=http://localhost:8000/rpc PHRASE="Standalone Network ; February 2017" BOT=http://localhost:8000/friendbot EXPLORER= BACKUP= ;;
  testnet) RPC=https://soroban-testnet.stellar.org PHRASE="Test SDF Network ; September 2015" BOT=https://friendbot.stellar.org EXPLORER=https://stellar.expert/explorer/testnet BACKUP=https://soroban-rpc.testnet.stellar.gateway.fm ;;
  *) echo "Use local or testnet" >&2; exit 1 ;;
esac
CONFIG="$PWD/.secrets"
NET=(--rpc-url "$RPC" --network-passphrase "$PHRASE" --config-dir "$CONFIG")
mkdir -p "$CONFIG"
# The most we bid to go first, 0.1 XLM. The network sometimes drops the lowest bids.
export STELLAR_INCLUSION_FEE=1000000

(cd contract && stellar contract build)
stellar keys address deployer --config-dir "$CONFIG" >/dev/null 2>&1 ||
  stellar keys generate deployer --config-dir "$CONFIG"
curl -s -o /dev/null "$BOT?addr=$(stellar keys address deployer --config-dir "$CONFIG")" # harmless if it has funds
[ "$1" = testnet ] || stellar contract asset deploy --asset native --source deployer "${NET[@]}" >/dev/null 2>&1 || true
TOKEN=$(stellar contract id asset --asset native "${NET[@]}")
WASM=contract/target/wasm32v1-none/release/pilku.wasm
# Repeats a step when the connection fails. Only for steps that are safe to do twice.
again() {
  for pause in 3 6 12 0; do
    "$@" && return
    [ "$pause" = 0 ] || sleep "$pause"
  done
  return 1
}
call() { stellar contract invoke --id "$ID" --source deployer "${NET[@]}" "$@"; }
ID=${2:-}
if [ -z "$ID" ]; then
  again stellar contract upload --wasm "$WASM" --source deployer "${NET[@]}" >/dev/null
  ID=$(stellar contract deploy --wasm "$WASM" --source deployer "${NET[@]}" -- --token "$TOKEN")
  echo "Contract $ID"
fi

AUTHOR=$(stellar keys address deployer --config-dir "$CONFIG")
PARTS=$(mktemp -d)
trap 'rm -rf "$PARTS"' EXIT
# Registers a rule and stores its AI: number, name, low, high, file.
rule() {
  split -b 60000 -d -a 1 "$5" "$PARTS/$1-"
  HASHES=$(sha256sum "$PARTS/$1"-? | awk '{printf "%s\"%s\"", (NR > 1 ? "," : ""), $1}')
  known() { call --send=no -- rule --rule "$1" >/dev/null 2>&1; }
  add() { known "$1" || call -- add_rule --rule "$2" >/dev/null || known "$1"; }
  again add "$1" "{\"author\":\"$AUTHOR\",\"name\":\"$2\",\"low\":$3,\"high\":$4,\"hashes\":[$HASHES]}"
  for part in 0 1 2; do
    again call -- install --rule "$1" --part "$part" --bytes-file-path "$PARTS/$1-$part"
  done
}
# Below low the ad goes up, from high on it is refused. Chosen on 1,044 ads kept out of
# training: 5% of those with alcohol scored below low, and 5% of the others high or more.
rule 1 "No alcohol" -56669 12390 model/model.bin
# The AI that owners teach. It only describes pictures, so by itself it is never sure.
rule 2 "General" -2147483648 2147483647 model/general/ai.bin
# Made with tools/training, as an example of an AI that someone adds.
rule 3 "Only dogs and cats" -20373 30753 model/only-dogs-and-cats/ai.bin

# Any account can keep the contract's code for longer. This is 30 days.
for what in "--id $ID" "--wasm $WASM"; do
  # shellcheck disable=SC2086
  again stellar contract extend $what --source deployer "${NET[@]}" --ledgers-to-extend 518400 --durability persistent >/dev/null
done

printf '{\n  "contract": "%s",\n  "rpc": "%s",\n  "backup": "%s",\n  "passphrase": "%s",\n  "faucet": "%s",\n  "explorer": "%s"\n}\n' \
  "$ID" "$RPC" "$BACKUP" "$PHRASE" "$BOT" "$EXPLORER" > web/src/deployment.json
cat web/src/deployment.json
# The guide for coding agents names the contract.
node tools/inbox-guide.mjs
