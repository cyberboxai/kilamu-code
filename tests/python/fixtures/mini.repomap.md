# Repo map

16 files: python 9, typescript 3, javascript 1, json 1, other 1, toml 1.

## Commands
- build: `npm run build` (package.json)
- lint: `npm run lint` (package.json)
- lint: `ruff check .` (pyproject.toml)
- test: `npm test` (package.json)
- test: `python -m pytest` (pyproject.toml)
- typecheck: `npm run typecheck` (package.json)

## Entry points
- `app/service.py`
- `main.py`
- `web/src/index.ts`

Unparsed: `app/broken.py`

## Files (most imported first; ←N = imported by N files)
- `app/service.py` (python, ←2) tests: `tests/test_service.py`
  - async def fetch(n: int=1) -> int
  - def run() -> None
- `main.py` (python)
- `web/src/index.ts` (typescript)
  - export function start(opts: Opts): string
- `web/src/format.ts` (typescript, ←3) tests: `web/src/format.spec.ts`
  - export interface Opts
  - export const fmt
  - export class Formatter
- `app/core.py` (python, ←2) tests: `tests/test_core.py`
  - def add(a: int, b: int) -> int
  - class Engine
- `app/__init__.py` (python, ←1)
- `app/util.py` (python, ←1)
  - def helper(text: str) -> str
- `app/broken.py` (python, unparsed)
- `tests/helpers.py` (python)
  - def make() -> int
- `web/src/legacy.js` (javascript)
  - function old(s)

Query: `kilamu-map who-imports|tests-for|symbols <file>`, `kilamu-map find <symbol>`, `kilamu-map commands`.
