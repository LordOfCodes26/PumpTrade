#!/usr/bin/env bash
# Makes the website and its HTTPS proxy start on boot (systemd), replacing the hand-started processes.
# Run once as root:  bash deploy/install-services.sh
# Never touches the paper bot (pumpbot service).
set -euo pipefail
cd "$(dirname "$0")/.."
cp deploy/pumpweb.service deploy/pumpcaddy.service /etc/systemd/system/
systemctl daemon-reload
# stop the hand-started copies (found by the ports they listen on) so the services can take the ports
for port in 8090 443; do
  pid=$(ss -ltnpH "sport = :$port" | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2 || true)
  [ -n "$pid" ] && kill "$pid" && sleep 1
done
systemctl enable --now pumpweb pumpcaddy
sleep 5
systemctl --no-pager --lines=0 status pumpweb pumpcaddy | grep -E "●|Active"
