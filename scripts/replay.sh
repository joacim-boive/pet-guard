#!/bin/zsh
set -eu
cd "$(dirname "$0")/.."
mkdir -p .build
swiftc -O -warnings-as-errors Detector.swift -o .build/detect
npm install --prefix .build --no-audit --no-fund playwright-core@1.66.1
node .build/node_modules/playwright-core/cli.js install --only-shell chromium
for asset in 1/15/Cat_August_2010-4.jpg 2/26/YellowLabradorLooking_new.jpg; do
  file=".build/${asset:t}"
  [[ -f "$file" ]] || curl -fsSL "https://upload.wikimedia.org/wikipedia/commons/$asset" -o "$file"
done
node test/call.mjs
node test/incoming-audio.mjs
node test/replay.mjs
node test/hand-replay.mjs
