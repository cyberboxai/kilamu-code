#!/usr/bin/env sh
# Kilamu Code: single zero cost check entry point. No model calls, no network:
# typecheck, the full vitest suite (unit, integration, e2e, practice checks), the Python
# capability tests (stdlib unittest), then the practice conformance report. Pass --final to also require a final status for every practice.
set -eu
cd "$(dirname "$0")/.."

# The Tree-sitter syntax tests download pinned grammars once into a shared cache. Without that cache,
# skip them here so this entry point never touches the network.
TS_CACHE="${KILAMU_TEST_TREESITTER_DIR:-${TMPDIR:-/tmp}/kilamu-tree-sitter-test-cache-$(id -u)}"
EXCLUDE=""
if [ ! -d "$TS_CACHE" ]; then
  echo "check_all: no Tree-sitter test cache at $TS_CACHE, skipping syntax tests (offline)"
  EXCLUDE="--exclude tests/unit/knowledge/syntax.test.ts"
fi

npm run --silent typecheck
# shellcheck disable=SC2086
npx vitest run $EXCLUDE
python3 -m unittest discover -s tests/python -t .
python3 -I scripts/check_practices.py --check ${1:-}
python3 -I scripts/check_notices.py
echo "check_all: OK"
