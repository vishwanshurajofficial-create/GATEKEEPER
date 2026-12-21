#!/usr/bin/env bash
# Minimal Omega live-inference probe: one turn, no tools, no project source.
#
# Proves Omega can reach a real model endpoint without the echo/scaffold fallback.
# Reads credentials only from the environment Omega documents for gatewayModel():
#   OMEGA_MODEL_BASE_URL, OMEGA_MODEL_API_KEY
# Nothing here writes, echoes or stores a credential.
#
# Usage: ./scripts/omega-probe.sh ["prompt"]
# Exit status: Omega's own, captured before any pipe can mask it.

set -uo pipefail

prompt="${1:-Reply with exactly: PROBE_OK}"

# A scratch workspace so the model sees no project source and can touch no repo file.
scratch="$(mktemp -d "${TMPDIR:-/tmp}/omega-probe.XXXXXX")"
trap 'rm -rf "$scratch"' EXIT

# Fail loudly rather than silently falling back to echo.
for v in OMEGA_MODEL_BASE_URL OMEGA_MODEL_API_KEY; do
  if [[ -z "${!v:-}" ]]; then
    echo "probe: $v is unset — Omega would fall back to the echo provider" >&2
    exit 2
  fi
done

echo "probe: base_url=${OMEGA_MODEL_BASE_URL} model=${OMEGA_MODEL:-<provider default>} key=<set, ${#OMEGA_MODEL_API_KEY} chars, not shown>"

# Capture output first, then the status: `omega ... | head` would report head's exit code.
out="$(cd "$scratch" && omega chat \
  --backend "${OMEGA_PROBE_BACKEND:-gateway}" \
  --model "${OMEGA_MODEL:-deepseek-v4.1-flash}" \
  --max-turns 1 \
  --no-forge-tools \
  --no-memory-blocks \
  --no-learning \
  --no-learned-skills \
  "$prompt" 2>&1)"
status=$?

echo "$out"
echo "probe: omega exit=$status"
exit "$status"
