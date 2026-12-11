#!/usr/bin/env bash
# Prints the latest release number (0 when there is none) and, when there is one, downloads its
# corpus-manifest.json and the Arabic files the manifest names into the folder given.
set -euo pipefail
dir="$1"
latest=$(gh release list --limit 1000 --json tagName \
  --jq '[.[].tagName | select(test("^[0-9]+$")) | tonumber] | max // 0')
if [ "$latest" -gt 0 ]; then
  mkdir -p "$dir"
  gh release download "$latest" --dir "$dir" --pattern corpus-manifest.json
  for name in $(jq -r '.files[] | select(.lang == "ar") | .name' "$dir/corpus-manifest.json"); do
    gh release download "$latest" --dir "$dir" --pattern "$name"
  done
fi
echo "$latest"
