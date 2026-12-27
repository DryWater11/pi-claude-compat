#!/bin/sh
# Resolve SDK imports from a Pi installation without installing project dependencies.
set -eu
probe=$(realpath "$(dirname "$0")/phase0.mjs")
cd "${PI_RELEASE:-$HOME/.pi/agent/install/releases/1.10.0}"
sandbox=$(mktemp -d /tmp/pi-claude-compat.XXXXXXXX)
trap 'rm -rf "$sandbox"' EXIT
for trust in false true; do
  echo "Project trusted: $trust"
  home="$sandbox/$trust"
  mkdir "$home"
  env -i CF_PROBE_HOME="$home" HOME="$home" PATH="$PATH" PI_CODING_AGENT_DIR="$home/agent" \
    node --input-type=module - "$trust" < "$probe"
done
