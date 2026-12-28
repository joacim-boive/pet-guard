#!/bin/zsh
set -eu
dir="$HOME/Applications/Pet Guard"
mkdir -p "$dir"
app="$dir/Open Dashboard.app"
osacompile -o "$app" <<'APPLESCRIPT'
on open location targetURL
  if targetURL is "petguard://dashboard" or targetURL is "petguard://dashboard/" then
    do shell script "\"$HOME/Applications/Pet Guard/Open Pet Guard.command\""
  else if targetURL starts with "petguard://dashboard/" then
    set visitID to text 22 thru -1 of targetURL
    do shell script "\"$HOME/Applications/Pet Guard/Open Pet Guard.command\" " & quoted form of visitID
  end if
end open location
APPLESCRIPT
python3 - "$app/Contents/Info.plist" <<'PY'
import plistlib,sys
with open(sys.argv[1],'rb') as f:
    data=plistlib.load(f)
data.update(CFBundleIdentifier='local.petguard.dashboard', LSUIElement=True,
            CFBundleURLTypes=[dict(CFBundleURLName='Pet Guard dashboard',CFBundleURLSchemes=['petguard'])])
with open(sys.argv[1],'wb') as f:
    plistlib.dump(data,f)
PY
codesign --force --sign - "$app"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$app"
