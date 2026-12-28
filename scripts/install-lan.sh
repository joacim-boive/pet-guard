#!/bin/zsh
set -eu
umask 077
cd "$(dirname "$0")/.."
root="$HOME/Library/Application Support/Pet Guard"
iface=$(route -n get default | awk '/interface:/{print $2}')
address=$(ipconfig getifaddr "$iface")
hostname="$(scutil --get LocalHostName | tr '[:upper:]' '[:lower:]').local"
python3 - "$address" "$hostname" "$iface" "$root" <<'PY'
import ipaddress,json,sys,re
address,hostname,iface,root=sys.argv[1:]
if not any(ipaddress.ip_address(address) in ipaddress.ip_network(net) for net in ['10.0.0.0/8','192.168.0.0/16','172.16.0.0/12']):
    sys.exit('Expected a private IPv4 address')
if not re.fullmatch('[a-z0-9-]+[.]local',hostname):
    sys.exit('Invalid hostname')
with open(root+'/lan.json','w') as f:
    json.dump(dict(address=address,hostname=hostname,iface=iface),f)
PY
[[ $(ipconfig getoption "$iface" subnet_mask) == 255.255.255.0 ]]
if ! openssl x509 -in "$root/lan.crt" -noout -checkhost "$hostname" -checkend 86400 2>/dev/null | grep -q 'does match' || [[ ! -s "$root/lan.key" ]]; then
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 180 \
    -subj "/CN=$hostname" -addext "subjectAltName=DNS:$hostname" -addext 'basicConstraints=critical,CA:FALSE' \
    -addext 'extendedKeyUsage=serverAuth' -keyout "$root/lan.key" -out "$root/lan.crt"
fi
install -m 600 lan.mjs "$root/runtime/lan.mjs"
python3 scripts/service.py lan
echo "https://$hostname:9717"
openssl x509 -in "$root/lan.crt" -noout -fingerprint -sha256
