#!/usr/bin/env bash
set -euo pipefail

PROJECT="airdropaggregator"
ARCHIVE="${PROJECT}.zip"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

cd "$ROOT"
rm -f "$ARCHIVE"
zip -rq "$ARCHIVE" \
  README.md \
  package.json pnpm-workspace.yaml tsconfig.json vitest.config.ts \
  apps packages migrations docs make-zip.sh \
  -x '*/node_modules/*' '*/.wrangler/*' '*/.env' '*/.dev.vars' '*.zip' '.git/*'

printf 'Created: %s\n' "$ARCHIVE"
find apps packages migrations docs -type f -print | sort
