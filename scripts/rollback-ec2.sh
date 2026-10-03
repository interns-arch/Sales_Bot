#!/usr/bin/env bash
# ROLL THE BOT BACK TO n-1 on EC2 (see scripts/deploy-ec2.sh).
#
#   bash scripts/rollback-ec2.sh
#
# Swaps n and n-1: the version before goes live, and the one that was live
# becomes the rollback — so running this twice goes forward again. Nothing is
# rebuilt: the image is already on the server, so it takes seconds.
#
# The server's source files stay at the newer version; the next deploy builds
# from what it ships, so they never matter for what runs.
set -euo pipefail

HOST="${EC2_HOST:-ubuntu@52.66.83.8}"
KEY="${EC2_KEY:-$HOME/.ssh/CT_EC2_key.pem}"
DIR="${EC2_DIR:-cartrends-autoflow}"

ssh -o BatchMode=yes -i "$KEY" "$HOST" "DIR=$DIR bash -s" <<'REMOTE'
set -euo pipefail
cd ~/"$DIR"
D="sudo docker"
if ! $D image inspect cartrends-autoflow:rollback >/dev/null 2>&1; then
  echo "There is no n-1 image (cartrends-autoflow:rollback) to go back to." >&2
  exit 1
fi
NOW_ID="$($D image inspect -f '{{.Id}}' cartrends-autoflow:kb)"
echo "live now:     $(cat .deploy/current 2>/dev/null || echo unknown)"
echo "rolling to:   $(cat .deploy/previous 2>/dev/null || echo unknown)"

$D tag cartrends-autoflow:rollback cartrends-autoflow:kb
$D tag "$NOW_ID" cartrends-autoflow:rollback
$D compose up -d --no-deps --force-recreate autoflow

ok=""
for _ in $(seq 1 40); do
  sleep 3
  if $D logs --since 3m cartrends-autoflow 2>&1 | grep -q '\[boot\] ready'; then ok=1; break; fi
done
[ -n "$ok" ] || { echo "!! the rolled-back version did not report [boot] ready — check: sudo docker logs cartrends-autoflow" >&2; exit 1; }

if [ -f .deploy/current ] && [ -f .deploy/previous ]; then
  cp .deploy/current .deploy/swap && cp .deploy/previous .deploy/current && mv .deploy/swap .deploy/previous
fi
echo "LIVE:     n   = $(cat .deploy/current 2>/dev/null || echo unknown)"
echo "ROLLBACK: n-1 = $(cat .deploy/previous 2>/dev/null || echo unknown)"
REMOTE
