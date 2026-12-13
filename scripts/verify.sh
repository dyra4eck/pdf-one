#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

npm run build
node_modules/.bin/tsc src/editor/tableRules.ts src/editor/export.ts --esModuleInterop --target ES2022 --module ESNext \
  --moduleResolution bundler --strict --skipLibCheck --outDir artifacts/tests
node --test tests/*.test.mjs
node scripts/check-dist.mjs
