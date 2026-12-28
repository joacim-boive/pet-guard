#!/bin/zsh
set -eu
cd "$HOME/Library/Application Support/Pet Guard"
suffix=''
if [[ -n ${1:-} ]]; then
  [[ $1 =~ '^[a-f0-9-]{36}\.[0-9]{13}$' ]] || exit 1
  suffix="&visit=$1"
fi
open "http://127.0.0.1:9716/#$(cat ui-key)$suffix"
