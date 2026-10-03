#!/usr/bin/env bash
# DEPLOY THE BOT TO EC2 — versioned Docker images, n and n-1 (founder, 3 Oct:
# "maintain the docker image of the version control ... keep the two version
# n(current) and n-1(rollback)").
#
#   bash scripts/deploy-ec2.sh          # deploy the committed HEAD
#   bash scripts/rollback-ec2.sh        # back to n-1 (run again to go forward)
#
# On the server, under the bot's OWN repository name (dataentry runs
# cartrends-autoflow:latest — never touched here):
#   cartrends-autoflow:kb          n    what compose runs
#   cartrends-autoflow:rollback    n-1  the version before it
#   cartrends-autoflow:v-<commit>  each kept version by its git commit; only
#                                   n's and n-1's survive a deploy
#   ~/cartrends-autoflow/.deploy/current, previous   "<commit> <when>"
#
# What it does:
#   1. refuses a dirty tree — what is deployed is always a commit;
#   2. ships the tracked files (never docker-compose.yml: the server's is its
#      own; never .env*);
#   3. tags the running image as n-1, builds n, tags it v-<commit>;
#   4. starts n and waits for "[boot] ready"; if it does not come, or the
#      container restarts, n-1 is put back and the deploy fails;
#   5. drops every older v-* tag.
set -euo pipefail

HOST="${EC2_HOST:-ubuntu@52.66.83.8}"
KEY="${EC2_KEY:-$HOME/.ssh/CT_EC2_key.pem}"
DIR="${EC2_DIR:-cartrends-autoflow}"
SSH=(ssh -o BatchMode=yes -i "$KEY" "$HOST")

cd "$(git rev-parse --show-toplevel)"
if ! git diff --quiet || ! git diff --cached --quiet; then
  echo "Uncommitted changes — commit first; a deploy is always a commit." >&2
  exit 1
fi
SHA="$(git rev-parse --short=7 HEAD)"
CUR="$("${SSH[@]}" "cut -d' ' -f1 ~/$DIR/.deploy/current 2>/dev/null || true")"
echo "server is at: ${CUR:-unversioned}   deploying: $SHA"
if [ "$CUR" = "$SHA" ] && [ -z "${FORCE:-}" ]; then
  echo "$SHA is already live. FORCE=1 to rebuild it anyway." >&2
  exit 1
fi

echo "shipping tracked files…"
LIST="$(mktemp ship.list.XXXXXX)"
trap 'rm -f "$LIST"' EXIT
git ls-files | grep -v -e '^docker-compose\.yml$' -e '^\.env' -e '^docs/' -e '\.docx$' > "$LIST"
tar -czf - -T "$LIST" | "${SSH[@]}" "cd ~/$DIR && tar -xzf -"

echo "building and starting $SHA…"
"${SSH[@]}" "SHA=$SHA DIR=$DIR bash -s" <<'REMOTE'
set -euo pipefail
cd ~/"$DIR"
mkdir -p .deploy
D="sudo docker"
CUR="$(cut -d' ' -f1 .deploy/current 2>/dev/null || echo unversioned)"
CUR_LINE="$(cat .deploy/current 2>/dev/null || echo "unversioned unknown")"

# n-1: the image running now.
if $D image inspect cartrends-autoflow:kb >/dev/null 2>&1 && [ "$CUR" != "$SHA" ]; then
  $D tag cartrends-autoflow:kb cartrends-autoflow:rollback
  $D tag cartrends-autoflow:kb "cartrends-autoflow:v-$CUR"
fi

# n
$D compose build autoflow
$D tag cartrends-autoflow:kb "cartrends-autoflow:v-$SHA"
$D compose up -d --no-deps --force-recreate autoflow

# Healthy = "[boot] ready" within two minutes and no restart on the way.
ok=""
for _ in $(seq 1 40); do
  sleep 3
  if [ "$($D inspect -f '{{.RestartCount}}' cartrends-autoflow)" != "0" ]; then break; fi
  if $D logs --since 3m cartrends-autoflow 2>&1 | grep -q '\[boot\] ready'; then ok=1; break; fi
done
if [ -z "$ok" ]; then
  echo "!! $SHA did not come up healthy — putting n-1 ($CUR) back"
  $D logs --tail 30 cartrends-autoflow 2>&1 | sed 's/^/   /'
  if $D image inspect cartrends-autoflow:rollback >/dev/null 2>&1; then
    $D tag cartrends-autoflow:rollback cartrends-autoflow:kb
    $D compose up -d --no-deps --force-recreate autoflow
  fi
  exit 1
fi

if [ "$CUR" != "$SHA" ]; then echo "$CUR_LINE" > .deploy/previous; fi
echo "$SHA $(date -u +%Y-%m-%dT%H:%M:%SZ)" > .deploy/current

# Only n and n-1 are kept.
PREV="$(cut -d' ' -f1 .deploy/previous 2>/dev/null || echo none)"
for tag in $($D images cartrends-autoflow --format '{{.Tag}}' | grep '^v-' || true); do
  case "$tag" in "v-$SHA" | "v-$PREV") ;; *) $D rmi "cartrends-autoflow:$tag" >/dev/null && echo "dropped old version $tag" ;; esac
done

echo "LIVE:     n   = $(cat .deploy/current)"
echo "ROLLBACK: n-1 = $(cat .deploy/previous 2>/dev/null || echo none)"
$D images cartrends-autoflow --format '  {{.Repository}}:{{.Tag}}  {{.ID}}  {{.CreatedSince}}' | grep -E ':(kb|rollback|v-)'
REMOTE
