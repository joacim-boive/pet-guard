#!/bin/zsh
set -eu
cd "$(dirname "$0")/.."
dest="$HOME/Library/Application Support/Pet Guard/runtime"
launchers="$HOME/Applications/Pet Guard"
umask 077
mkdir -p .build "$dest/web" "$dest/sounds" "$dest/push" "$launchers"
if [[ ! -d "$dest/push/node_modules/web-push" ]] || ! cmp -s push/package-lock.json "$dest/push/package-lock.json"; then
  cp push/package*.json "$dest/push/"
  npm ci --prefix "$dest/push" --omit=dev --ignore-scripts --no-audit --no-fund
fi
cp push/index.mjs push/sample.jpg "$dest/push/"
cp sounds/*.wav "$dest/sounds/"
swiftc -O -warnings-as-errors Detector.swift -o .build/detect
cp web/* "$dest/web/"
cp health.mjs clips.mjs activity.mjs guard.mjs motion.mjs bridge.mjs server.mjs stream.mjs camera-call.mjs scripts/bootstrap.mjs "$dest/"
cp .build/detect "$dest/detect-new"
mv "$dest/detect-new" "$dest/detect"
# The camera call's own headless browser. A no-op once this version is present.
PLAYWRIGHT_BROWSERS_PATH="$dest/browsers" "$dest/node_modules/node/bin/node" \
  "$dest/node_modules/playwright-core/cli.js" install --only-shell chromium
python3 scripts/service.py monitor
for attempt in {1..35}; do
  if curl --silent --fail http://127.0.0.1:9716/ > /dev/null; then
    for launcher in "Connect Arlo.command" "Open Pet Guard.command"; do
      install -m 700 "$launcher" "$launchers/$launcher"
    done
    /bin/zsh scripts/dashboard-link.sh
    echo "Pet Guard is running. Open the launchers in $launchers."
    exit 0
  fi
  sleep 1
done
echo "Monitor unavailable. Check $dest/../monitor.log"
exit 1
