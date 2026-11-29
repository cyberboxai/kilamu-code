# Knowledge Graph

## Data model
- **Nodes** are typed string refs:

  | Ref | Meaning |
  |---|---|
  | `file:<path>` | A file |
  | `symbol:<path>#<name>` | A symbol defined in a file |
  | `table:<name>` | A database table |
  | `column:<table>.<col>` | A table column |
  | `module:<specifier>` | An imported module |
  | `endpoint:<METHOD> <path>` | An HTTP endpoint |
  | `doc:<path>` | A document |
  | `config:<path>#<key>` | A config key |

- **Edges** are `(src, rel, dst, path, line, confidence)`. The relations are IMPORTS, CALLS, EXTENDS, IMPLEMENTS, READS, WRITES, DEPENDS_ON, REFERENCES, DEFINES, CONNECTS_TO, MIGRATES_TO and DOCUMENTS.
- **Symbols** are `(path, name, kind, line range, signature, exported)`.
- **Full-text** search uses FTS5 over ~40-line chunks with a 5-line overlap. The path is indexed. All text is redacted before insert.

## Parsers (0.1.0: heuristic; see `kilamu coverage`)
| Family | Extracts | Confidence class |
|---|---|---|
| TS/JS/TSX/JSX | functions, classes, interfaces, types, exported consts, methods, imports/require (resolved to files), extends/implements, Express/Koa routes, TypeORM `@Entity` tables, columns and owning-side join columns (DefaultNamingStrategy), CALLS edges. With Tree-sitter: declarations and calls from the syntax tree | structural-syntax with Tree-sitter, else structural-heuristic |
| Python | def/class, bases, imports (resolved), FastAPI/Flask/Django routes, Django/SQLAlchemy columns, CALLS edges. With Tree-sitter: declarations and calls from the syntax tree | structural-syntax with Tree-sitter, else structural-heuristic |
| Go, Rust, Java/Kotlin, C/C++, C# | top-level types, functions, imports. Java/Kotlin also map JPA/Hibernate `@Entity` classes at ORM confidence. Names come from top-level `@Table`, `@Entity`, `@Column` and `@JoinColumn` arguments, or from the declaration, through Spring Boot's physical snake_case naming. Covered: fields declared directly in the class body (not in methods, nested classes or companion objects); Kotlin primary-constructor properties; owning `@ManyToOne`/`@OneToOne` join columns (`<field>_<target @Id>`); SINGLE_TABLE inheritance within a file. Skipped: `@Transient`, `@OneToMany`, `@ManyToMany`, `@Embedded`, static fields and computed Kotlin properties | structural-heuristic |
| SQL | CREATE TABLE/columns, FOREIGN KEY/REFERENCES, ALTER TABLE ADD COLUMN (MIGRATES_TO), CREATE INDEX/VIEW | structural-heuristic |
| Prisma (`*.prisma`) | models → tables (`@@map`), scalar fields → columns (`@map`, scalar lists included), `@relation(fields, references)` → foreign keys, enums; schema confidence (the Prisma schema *is* the DB schema) | structural-heuristic |
| Ruby | classes, modules, methods (incl. `class << self`, one-line and endless forms; heredocs ignored). ActiveRecord: `db/[<name>_]schema.rb` and `db/[<name>_]migrate/*.rb` (`create_table`, `t.<type>`, `t.references`, `t.timestamps`, implicit/composite keys, `add_column`, `add_reference`, `add_foreign_key`; migrations MIGRATES_TO, incl. `remove_column`/`rename_column`/`change_column`). Models (`< ApplicationRecord`, abstract classes skipped): table from `self.table_name` or ActiveSupport's default inflection, `belongs_to` foreign keys (none for polymorphic) at ORM confidence | structural-heuristic |
| Markdown/rst/txt | headings, links to repo files (DOCUMENTS) | structural-heuristic |
| JSON/YAML/TOML/Dockerfile/compose | top-level keys, dependencies (DEPENDS_ON), compose services (CONNECTS_TO) | structural-heuristic |
| PDF | text per page via `pdftotext`, page numbers kept | text-only |
| PHP | namespaced classes/interfaces/traits/enums (EXTENDS/IMPLEMENTS), methods, functions, `use` imports (module refs; PSR-4 paths not resolved), Laravel `Route::` endpoints (with group prefixes). Laravel migrations (`database/migrations/*.php`): `Schema::create`/`table`, column-type `$table->…` calls, `foreignId()->constrained()`, `foreign()->references()->on()`, drop/rename/change (MIGRATES_TO). Eloquent models (non-abstract, Illuminate bases): `$table` or the default pluralised snake_case, `$fillable`, returned `belongsTo` foreign keys. Doctrine PHP 8 attributes: `#[ORM\Table]`, `#[ORM\Column]`, owning `#[ORM\ManyToOne]`/`#[ORM\OneToOne]` + `#[ORM\JoinColumn]` (Doctrine number-aware underscore naming). ORM edges at ORM confidence | structural-heuristic |
| Others | full-text only | text-only |

Every edge has confidence < 1, Tree-sitter ones included: a syntax tree gives exact structure, but callees are still resolved by name, without types. **Kilamu does not claim semantic understanding.**

### Tree-sitter (TS/JS and Python)
With Tree-sitter available (ADR-019; downloaded on first `kilamu index`, pinned and integrity-checked), the TS/JS and Python extractors take declarations and call sites from the syntax tree:
- **Declarations** keep the heuristic names (`fn`, `Class`, `Class.method`) with exact ranges. Constructors and typed top-level arrows are included.
- **Call sites** come from the tree, so strings, comments, regex literals, nested templates and JSX text never produce one. Each site carries its exact caller, so one-line classes and functions attribute correctly.
- **Everything else** (imports, ORM mapping, routes, heritage) still comes from the heuristic extractor.
- Files are recorded with parser `ts-js-tree-sitter` or `python-tree-sitter` and coverage `structural-syntax`. Turning Tree-sitter off (`indexing.treeSitter: "off"` or `KILAMU_TREESITTER=off`) or running offline falls back to the heuristic parser, and the changed parser identity re-indexes the affected files.

### Call graph (TS/JS and Python)
`symbol CALLS symbol` edges run from a function or method to each callee that resolves. Only resolved calls are emitted, so the graph under-reports rather than invents edges.
- `foo()` resolves to a file-level function or class, or to a named import. Confidence is 0.85, the same as resolved inheritance. A function or class nested inside another function is not file-level: calls to it resolve nowhere, and inside its parent it shadows an import of the same name.
- `this.foo()`, `self.foo()` and `cls.foo()` resolve to a method of the caller's own class.
- `ns.foo()` resolves through a namespace or module import (`import * as ns`, `import a.b as ns`), or to a local `ns.foo` method.
- `new Foo()` and `Foo()` link to the class.
- Not resolved: chained calls (`a.b.c()`), calls on other receivers, default imports, generic calls written `foo<T>()`, and calls inside constructors.
- Not read as calls: text in strings (including nested template literals), comments and JSX text. Object-literal, class-expression and type-literal members (`sum(x) {`, `sum(): T`) and re-exports are not read as calls either.
- Imported targets are not checked against the other file. A call through a barrel (`index.ts` re-exporting) points at the barrel's name, not at the definition.
- A call inside a nested function is attributed to the innermost function. Recursion and repeated calls to the same callee add nothing.

Impact analysis follows CALLS in reverse, from a callee to its callers. At 0.85, a direct caller in another file (1 × 0.85) outranks a file that only imports the callee's file (0.8 × 0.9 = 0.72). Context packs do not use CALLS yet: they follow file-level IMPORTS and REFERENCES only.

### Cross-layer linking
Schema sources are indexed first: SQL, Prisma schemas, Rails schema snapshots and migrations, Laravel migrations. Then identifiers in code files are matched against known column names. Rails migrations are linked too, but only after all schema sources are in, so they never freeze an incomplete column set. Schema snapshots are not linked. Matching is snake-case-normalised, so `customerId` matches `customer_id`. Only names of at least 4 characters are considered, and a stoplist excludes generic names such as `name` and `status`. Each match yields `file REFERENCES column` at confidence 0.35.

## Incremental indexing
- Files come from `git ls-files -co --exclude-standard`. Without git, a walker applies IGNORED_DIRS and the root `.gitignore`.
- Sensitive files, symlinks, binaries, and files over 1 MB are always excluded.
- A file is reprocessed only when its sha256 or parser version changes. Rows for deleted files are removed.
- Writes are batched at 200 files per transaction.
- `kilamu index --rebuild` forces a full reindex. `--path <p>` limits indexing to the given paths.

## Impact tracing
`kilamu impact <term>` works in four steps:
1. Resolve seeds: columns named `*.term`, tables, symbols, and paths.
2. Run a bounded BFS over reverse edges, plus foreign-key targets. Each traversed edge's observing file is included.
3. Add FTS hits as evidence at confidence 0.2.
4. Group results by layer: database → model → repository → service → api → frontend → test → docs → config. Each entry carries its via-chain and its confidence.

A unit test runs this on `tests/fixtures/kg-customer-app`. It traces SQL column → ORM model → repository → service → FastAPI route → TSX component, in that order.

## Performance (measured by the module author on this machine)
2,000 synthetic files took 6.3 s to index the first time and 0.7 s incrementally (in-memory DB). With a file DB on a rotational disk under load, the first run took about 17 s, dominated by fsync during COMMIT. This repository (~136 files) indexes in about 1.1–2.9 s on a cold run.
