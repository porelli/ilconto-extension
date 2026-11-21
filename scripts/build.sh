#!/usr/bin/env bash
# Build loadable extension folders:
#   dist/firefox  -> about:debugging > Load Temporary Add-on > dist/firefox/manifest.json
#   dist/chrome   -> chrome://extensions > Developer mode > Load unpacked > dist/chrome
set -euo pipefail
cd "$(dirname "$0")/.."

SRC=(background content icons lib sidepanel)

build() {
  local target=$1 manifest=$2 out="dist/$1"
  rm -rf "$out"
  mkdir -p "$out"
  cp -R "${SRC[@]}" "$out/"
  cp "$manifest" "$out/manifest.json"
  echo "Built $out"
}

build firefox manifest.json
build chrome manifest-chrome.json
