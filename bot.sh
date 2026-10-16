#!/usr/bin/env bash
# Run the bot as its own process, independent of any terminal or editor session.
#   ./bot.sh start | stop | restart | status | log
# Logs go to data/bot.log; on stop/restart the previous log is archived to data/archive/.
set -euo pipefail
cd "$(dirname "$0")"
PIDFILE=data/bot.pid
LOG=data/bot.log

running() { [[ -f $PIDFILE ]] && kill -0 "$(cat $PIDFILE)" 2>/dev/null; }

start() {
  if running; then echo "already running (pid $(cat $PIDFILE))"; return; fi
  mkdir -p data/archive
  # setsid: own session, so closing the terminal / editor does not stop it
  setsid nohup node --require ./node_modules/tsx/dist/preflight.cjs --import "file://$PWD/node_modules/tsx/dist/loader.mjs" \
    src/main.ts >> "$LOG" 2>&1 < /dev/null &
  echo $! > $PIDFILE
  sleep 3
  if running; then echo "started (pid $(cat $PIDFILE)), log: $LOG"; else echo "failed to start, see $LOG"; tail -20 "$LOG"; exit 1; fi
}

stop() {
  if ! running; then echo "not running"; rm -f $PIDFILE; return; fi
  local pid; pid=$(cat $PIDFILE)
  kill -TERM "$pid"  # graceful: closes paper positions, flushes logs, posts to Telegram
  for _ in $(seq 1 30); do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
  kill -0 "$pid" 2>/dev/null && { echo "still running after 15s, killing"; kill -KILL "$pid"; }
  rm -f $PIDFILE
  local stamp; stamp=$(date +%Y%m%d-%H%M)
  [[ -f $LOG ]] && mv "$LOG" "data/archive/bot-$stamp.log"
  for f in data/trades_*.csv; do [[ -f $f ]] && mv "$f" "data/archive/$stamp-$(basename "$f")"; done
  echo "stopped; logs archived as data/archive/*$stamp*"
}

case "${1:-status}" in
  start) start ;;
  stop) stop ;;
  restart) stop; start ;;
  status) if running; then echo "running (pid $(cat $PIDFILE))"; grep "stats\]" "$LOG" | tail -4; else echo "not running"; fi ;;
  log) tail -f "$LOG" ;;
  *) echo "usage: $0 start|stop|restart|status|log"; exit 1 ;;
esac
