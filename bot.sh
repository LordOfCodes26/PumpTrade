#!/usr/bin/env bash
# Run and manage the bot.
#   ./bot.sh start | stop | restart | status | log
# If the systemd service is installed (deploy/pumpbot.service), it is used: the bot then starts at
# boot and restarts after a crash. Otherwise the bot runs detached with setsid/nohup.
# Logs go to data/bot.log; stop/restart archive the log and trade CSVs to data/archive/.
set -euo pipefail
cd "$(dirname "$0")"
PIDFILE=data/bot.pid
LOG=data/bot.log
SERVICE=pumpbot

have_service() { systemctl list-unit-files "$SERVICE.service" 2>/dev/null | grep -q "^$SERVICE.service"; }
running() {
  if have_service; then systemctl is-active --quiet "$SERVICE"; else [[ -f $PIDFILE ]] && kill -0 "$(cat $PIDFILE)" 2>/dev/null; fi
}

archive() {
  local stamp; stamp=$(date +%Y%m%d-%H%M)
  mkdir -p data/archive
  [[ -f $LOG ]] && mv "$LOG" "data/archive/bot-$stamp.log"
  for f in data/trades_*.csv; do [[ -f $f ]] && mv "$f" "data/archive/$stamp-$(basename "$f")"; done
  echo "logs archived as data/archive/*$stamp*"
}

start() {
  if running; then echo "already running"; return; fi
  mkdir -p data/archive
  if have_service; then
    systemctl start "$SERVICE"
  else
    # setsid: own session, so closing the terminal / editor does not stop it
    setsid nohup node --require ./node_modules/tsx/dist/preflight.cjs --import "file://$PWD/node_modules/tsx/dist/loader.mjs" \
      src/main.ts >> "$LOG" 2>&1 < /dev/null &
    echo $! > $PIDFILE
  fi
  sleep 3
  if running; then echo "started ($(have_service && echo "systemd service $SERVICE" || echo "pid $(cat $PIDFILE)")), log: $LOG"
  else echo "failed to start, see $LOG"; tail -20 "$LOG"; exit 1; fi
}

stop() {
  if have_service; then
    if running; then systemctl stop "$SERVICE"; else echo "not running"; fi  # graceful: SIGTERM, 30 s
  else
    if ! running; then echo "not running"; rm -f $PIDFILE
    else
      local pid; pid=$(cat $PIDFILE)
      kill -TERM "$pid"  # graceful: closes paper positions, flushes logs, posts to Telegram
      for _ in $(seq 1 30); do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
      kill -0 "$pid" 2>/dev/null && { echo "still running after 15s, killing"; kill -KILL "$pid"; }
      rm -f $PIDFILE
    fi
  fi
  archive
}

case "${1:-status}" in
  start) start ;;
  stop) stop ;;
  restart) stop; start ;;
  status)
    if running; then echo "running ($(have_service && echo "systemd service $SERVICE" || echo "pid $(cat $PIDFILE)"))"; grep "stats\]" "$LOG" | tail -6
    else echo "not running"; fi ;;
  log) tail -f "$LOG" ;;
  *) echo "usage: $0 start|stop|restart|status|log"; exit 1 ;;
esac
