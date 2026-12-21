#!/usr/bin/env bash
# Live-inference launcher for Omega against the existing FreePi account.
#
# The key is read at a hidden prompt into a shell variable, exported only for the child
# process, and unset when the run ends. It never touches argv, history, a file or a log.
#
# Usage: scripts/omega-live-probe.sh            # one harmless probe
#        scripts/omega-live-probe.sh -- <cmd...>  # run <cmd> with the credential set

set -uo pipefail

# Lockfile-pinned local CLI. Never `npx`: it would download an undeclared package and run its
# lifecycle scripts with the credential below in the environment.
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TSX="$repo_root/node_modules/.bin/tsx"

OMEGA_MODEL_BASE_URL="${OMEGA_MODEL_BASE_URL:-https://inference.freepi.ai/v1}"
OMEGA_MODEL="${OMEGA_MODEL:-deepseek-v4.1-flash}"

if [[ ! -t 0 ]]; then
  echo "fatal: needs an interactive terminal for the hidden key prompt" >&2
  exit 2
fi

# Shell history must not capture anything typed here.
set +o history 2>/dev/null || true

printf 'FreePi API key (input hidden): '
IFS= read -r -s OMEGA_MODEL_API_KEY
printf '\n'

if [[ -z "${OMEGA_MODEL_API_KEY:-}" ]]; then
  echo "fatal: empty key" >&2
  exit 2
fi

export OMEGA_MODEL_BASE_URL OMEGA_MODEL OMEGA_MODEL_API_KEY

status=0
if [[ "$#" -gt 0 && "$1" == "--" ]]; then
  shift
  "$@"
  status=$?
else
  if [[ ! -x "$TSX" ]]; then
    echo "fatal: $TSX is missing — run npm ci (no npx fallback: it would fetch packages)" >&2
    unset OMEGA_MODEL_API_KEY
    exit 127
  fi
  "$TSX" "$repo_root/scripts/omega-probe.ts"
  status=$?
fi

# Drop the credential from this shell whether or not the run succeeded.
unset OMEGA_MODEL_API_KEY
echo "launcher: credential unset (exit=$status)"
exit "$status"
