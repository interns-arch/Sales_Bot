#!/usr/bin/env bash
# THE MODULES' LIVE SWITCH (founder, 4 Nov).
#
#   bash scripts/conv-live.sh status         what is live now
#   bash scripts/conv-live.sh on quiet       these names go live (replaces the list)
#   bash scripts/conv-live.sh off            rollback: everything back to shadow
#
# Changes the server's .env, with a backup, and restarts only the bot. The modules keep recording either way.
# It cannot undo a message already sent or an order already punched.
set -euo pipefail
HOST="${EC2_HOST:-ubuntu@52.66.83.8}"
KEY="${EC2_KEY:-$HOME/.ssh/CT_EC2_key.pem}"
DIR="${EC2_DIR:-cartrends-autoflow}"
SSH=(ssh -o BatchMode=yes -i "$KEY" "$HOST")
case "${1:-status}" in
  status) "${SSH[@]}" "grep -E '^CONVERSATION_LIVE=' ~/$DIR/.env || echo 'nothing is live: all in shadow'"; exit 0 ;;
  off) LIST="" ;;
  on) shift; LIST="$(echo "$*" | tr ' ' ',')"; [ -n "$LIST" ] || { echo "name what goes live, e.g. on quiet" >&2; exit 1; } ;;
  *) echo "status | on <names> | off" >&2; exit 1 ;;
esac
"${SSH[@]}" "LIST='$LIST' DIR='$DIR' bash -s" <<'REMOTE'
set -euo pipefail
cd ~/"$DIR"
cp -p .env ".env.bak-live-$(date -u +%Y%m%d%H%M%S)"
grep -v '^CONVERSATION_LIVE=' .env > .env.tmp || true
[ -z "$LIST" ] || echo "CONVERSATION_LIVE=$LIST" >> .env.tmp
cat .env.tmp > .env && rm -f .env.tmp
sudo docker compose up -d --no-deps --force-recreate autoflow >/dev/null 2>&1
for i in $(seq 1 40); do
  if sudo docker logs --since 2m cartrends-autoflow 2>&1 | grep -q '\[boot\] ready'; then echo "bot ready. live: ${LIST:-nothing, all in shadow}"; exit 0; fi
  sleep 3
done
echo "THE BOT DID NOT REPORT READY" >&2
exit 1
REMOTE
