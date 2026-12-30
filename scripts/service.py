"""Install per-user services, outside the checkout. Run after installing dependencies."""
import os
import pathlib
import plistlib
import subprocess
import sys
import time

home = pathlib.Path.home()
root = home / "Library/Application Support/Pet Guard"
runtime = root / "runtime"
agents = home / "Library/LaunchAgents"
domain = f"gui/{os.getuid()}"
os.umask(0o077)
agents.mkdir(parents=True, exist_ok=True)
node = runtime / "node_modules/node/bin/node"
name = sys.argv[1]
entry = {"scrypted": runtime / "node_modules/@scrypted/server/bin/scrypted-serve",
         "lan": runtime / "lan.mjs",
         "monitor": runtime / "server.mjs"}[name]
label = f"local.petguard.{name}"
path = agents / f"{label}.plist"
if not node.is_file() or not entry.is_file():
    sys.exit("Install runtime files first.")
config = dict(Label=label, RunAtLoad=True, KeepAlive=True, ThrottleInterval=15,
              ProgramArguments=[str(node), str(entry)], WorkingDirectory=str(runtime),
              StandardOutPath='/dev/null', StandardErrorPath=str(root / f"{name}.log"),
              EnvironmentVariables=dict(HOME=str(home), PATH=f"{node.parent}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
                                        SCRYPTED_VOLUME=str(root / "volume"), PLAYWRIGHT_BROWSERS_PATH=str(runtime / "browsers"), SCRYPTED_SERVER_LISTEN_HOSTNAMES="127.0.0.1,::1",
                                        NODE_OPTIONS="--dns-result-order=ipv4first"))
target = f"{domain}/{label}"

def loaded():
    return subprocess.run(["launchctl", "print", target], capture_output=True).returncode == 0

data = plistlib.dumps(config)
if loaded():
    if path.exists() and path.read_bytes() == data:
        subprocess.run(["launchctl", "kickstart", "-k", target], check=True)
        sys.exit(0)
    subprocess.run(["launchctl", "bootout", target], check=True)
    for _ in range(50):
        if not loaded():
            break
        time.sleep(0.1)
path.write_bytes(data)
subprocess.run(["launchctl", "bootstrap", domain, str(path)], check=True)
