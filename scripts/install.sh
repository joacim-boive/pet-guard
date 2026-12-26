#!/bin/zsh
# Private per-user runtime. No changes to any other Scrypted installation.
set -eu
cd "$(dirname "$0")/.."
dest="$HOME/Library/Application Support/Pet Guard/runtime"
umask 077
if [[ -f "$dest/../local-login" ]]; then
  echo "Pet Guard already installed. Use scripts/deploy.sh to update the monitor."
  exit 1
fi
for port in 10081 10443 11080 9716; do
  if lsof -nP -iTCP:$port -sTCP:LISTEN >/dev/null; then
    echo "Port $port already occupied. Stop and review the existing service."
    exit 1
  fi
done
[[ -x /opt/homebrew/bin/ffmpeg ]] || { echo "Install FFmpeg with Homebrew first."; exit 1; }
mkdir -p "$dest"
cp package.json package-lock.json scripts/bootstrap.mjs "$dest/"
(cd "$dest" && npm ci --no-fund --no-audit)
python3 scripts/service.py scrypted
(cd "$dest" && ./node_modules/node/bin/node bootstrap.mjs)
scripts/deploy.sh
