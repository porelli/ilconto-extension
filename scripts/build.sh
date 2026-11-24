#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Build loadable extension folders:
#   dist/firefox  -> about:debugging > Load Temporary Add-on > dist/firefox/manifest.json
#   dist/chrome   -> chrome://extensions > Developer mode > Load unpacked > dist/chrome
# OUT=<dir> builds into <dir>/firefox and <dir>/chrome instead (tests, CI).
# ILCONTO_EXTRA_ADAPTERS=<dir>:<dir> bundles more adapters (the tests' builds).
# Needs Node and the dev dependencies (npm ci): the bundled adapters are
# wrapped at build time (scripts/build-adapters.mjs, ADR-1002).
set -euo pipefail
cd "$(dirname "$0")/.."

SRC=(background content icons lib runner sidepanel vendor LICENSE)
OUT=${OUT:-dist}

build() {
  local target=$1 manifest=$2 out="$OUT/$1"
  rm -rf "$out"
  mkdir -p "$out"
  cp -R "${SRC[@]}" "$out/"
  rm -f "$out/vendor/ilconto/PIN.json"
  cp "$manifest" "$out/manifest.json"
  node scripts/build-adapters.mjs "$out"
  node scripts/build-libs.mjs "$out"
  echo "Built $out"
}

build firefox manifest.json
build chrome manifest-chrome.json
