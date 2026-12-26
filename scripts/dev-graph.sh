#!/usr/bin/env bash
# Run the real Home screen against a private graph snapshot, without importing credentials.
set -euo pipefail
cd "$(dirname "$0")/.."
if lsof -nP -iTCP:48379 -sTCP:LISTEN >/dev/null; then
  echo "Port 48379 ist bereits belegt." >&2
  exit 1
fi
npm run plugins:build-core
npm run plugins:build-authoring
umask 077
source_dir="$HOME/Library/Application Support/Hliddal Lernprogramm/data"
profile="$HOME/Library/Application Support/Hliddal Lernprogramm-dev/graph-preview"
mkdir -p "$profile"
export LH_DATA_DIR="$profile/data" LH_AUTH_FILE="$profile/auth.json" LH_IGNORE_ENV_KEYS=1
export NEXT_PUBLIC_LH_GRAPH_PREVIEW=1 LH_DEV_URL=http://127.0.0.1:48379
if [[ ! -d "$LH_DATA_DIR" ]]; then
  snapshot=$(mktemp -d "$profile/snapshot.XXXXXX")
  mkdir "$snapshot/graph"
  cp "$source_dir"/graph/*.{json,jsonl} "$snapshot/graph/"
  cp "$source_dir/subjects.json" "$snapshot/"
  if [[ -f "$source_dir/settings.json" ]]; then
    node -e '
      const fs = require("node:fs");
      const { version, appearance, models } = JSON.parse(fs.readFileSync(process.argv[1]));
      fs.writeFileSync(process.argv[2], JSON.stringify({ version, appearance, models }));
    ' "$source_dir/settings.json" "$snapshot/settings.json"
  fi
  mv "$snapshot" "$LH_DATA_DIR"
fi
echo "Wissenskarte · $LH_DEV_URL · $LH_DATA_DIR"
exec node_modules/.bin/concurrently -k --success first \
  "node_modules/.bin/next dev -H 127.0.0.1 -p 48379" "node_modules/.bin/electron ."
