#!/bin/zsh
set -eu
cd "$HOME/Library/Application Support/Pet Guard"
open "http://127.0.0.1:9716/#$(cat ui-key)"
