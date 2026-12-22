#!/usr/bin/env bash
# Makes the AI for one rule: ./make.sh rules/only-dogs-and-cats.toml
# It leaves ai.bin and ai.json in out/<name of the rule file>.
set -euo pipefail
cd "$(dirname "$0")"
[ -f "${1:-}" ] || { echo "Usage: ./make.sh rules/<your rule>.toml" >&2; exit 1; }
python3 pick.py "$1"
[ -f "out/$(basename "$1" .toml)/ok.npy" ] || python3 get.py "$1"
[ -f data/layouts.npz ] || python3 layouts.py
python3 train.py "$1"
