#!/bin/zsh
set -eu
cd "$HOME/Library/Application Support/Pet Guard"
echo "Local Scrypted username: petguard"
echo "Press Return to copy its generated password to your clipboard and open Scrypted."
read -r
pbcopy < local-login
open 'http://127.0.0.1:11080/endpoint/@scrypted/core/public/'
echo "Log in as petguard and paste the password. Open Arlo Camera Plugin."
echo "Enter Arlo credentials in the plugin and complete Two Factor Code with SMS or email."
echo "Copy another item to replace the clipboard password after signing in."
