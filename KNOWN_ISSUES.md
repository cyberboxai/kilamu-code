# Known Issues and Limitations (0.1.0)

## Platform limits (not fixable in Kilamu)
- **Per-agent token usage is not exposed** by Claude Code. Kilamu reports it as UNAVAILABLE. Session usage is MEASURED only when the statusline HUD is installed.
- **Agent Teams are experimental.** They do not form in `-p` (headless) mode, and in-process teammates cannot be resumed. Kilamu falls back to SUBAGENT mode. A TEAM-mode execution has not been run end-to-end in a live session for this release; the selection logic and the TaskCompleted gate are tested in isolation.
- **A plugin cannot set the statusline.** `kilamu statusline install` writes user or project settings explicitly. The settings run a small shim (`~/.config/kilamu-code/statusline.sh`), which follows the plugin root recorded by each SessionStart, so plugin updates do not break the HUD. Until the first session after an update, the shim falls back to the install-time path.

## HUD and session telemetry
- **Counters cover what hooks can observe.** Configured but unused MCP servers, skills never invoked, native team creation and other plugins' hooks are not observable, so they are not shown (docs/STATUSLINE_DATA_SOURCES.md).
- **Each tool call starts a background Node process** in initialised projects (about 0.65 s wall, about 1 s CPU on the development machine). It runs async, so Claude Code never waits for it, and it costs no tokens.
- **Each statusline refresh costs about 0.8 s wall time, roughly 1 s CPU** (Node start-up and TypeScript loading). The default 15 s `refreshInterval` keeps counters live while subagents run, at roughly 5–7% of one core while a session is open; `hud.refreshIntervalSec` 0 turns the timer off.
- **Telemetry is expendable** (`telemetry.db`, written without fsync). An OS crash can lose or corrupt it; it is then moved aside and restarted, and execution budgets measured from statusline samples restart with it.
- **Usage windows** (`5h`/`7d`) exist only for claude.ai subscribers, and the dashboard shows Claude Code's fields as of the last statusline refresh.
- **Git details** (changed files, ahead/behind) appear only in the repository of an initialised project, and only when the session's directory is inside that project and not in a nested repository; elsewhere only the branch name is shown, because `git status` would run the repository's own filter drivers.

## Not yet verified live
- The PostToolUse compression for Bash is opt-in (`context.compressToolOutput`). It was verified live on 2026-11-29 after a fix: Claude Code accepts a replacement only in Bash's own output shape and silently ignored the plain string Kilamu sent before. It applies between `context.compressThresholdChars` and Claude Code's read-back cap (`BASH_MAX_OUTPUT_LENGTH`, default 30,000). At the cap the hook only sees the head of the output, so Kilamu leaves it to Claude Code, which saves the full output to a file.
- The SessionEnd hook fired live in 3 of 4 headless `-p` sessions. In a very short session it can be skipped, most likely because the process exits first. Recovery does not depend on it: the 2-hour orphan threshold still applies (ADR-014).
- **The chosen mode is guidance, not enforcement.** Kilamu records SINGLE/SUBAGENT/TEAM, but the model decides whether to spawn agents. In a live run the model implemented everything before planning, so the mode was never used; the skill now requires planning before edits, `plan create` notes owned files that already changed, and a second live run followed SUBAGENT mode. Verification gates completion either way.
- **Session attribution.** The SessionStart hook exports `KILAMU_SESSION_ID` through `CLAUDE_ENV_FILE`, so `kilamu task start` can record the owning session. The export was observed live on 2026-11-30 in an interactive session. Where it is unavailable, tasks are recorded **unattributed**. Kilamu never guesses ownership, so unattributed tasks are only released by `kilamu recover --force` or after 2 h without updates. The resume skill tells the model to confirm that no other session is active before forcing.
- **No heartbeat.** The 2-hour orphan rule reads the task's last state change. A legitimately long-running task (more than 2 h) with no transitions can be released by another session. Use `kilamu task show` to check before forcing.
- One transient failure (`engine.test.ts › rejects shell metacharacters`) was seen under heavy parallel load. It did not reproduce in 3 later full runs or in isolation.
- Live headless validation covered plugin load, SessionStart orientation injection, and `kilamu` on the Bash PATH. Full skill-driven orchestration by a model (the orchestrate skill end-to-end) was exercised through the CLI, not through an autonomous model run.

## Functional limitations
- **Process start-up** is still about 0.55 s for a hook in a project without Kilamu, and about 0.86 s with it (MEASURED, ADR-018). That is Node start-up (about 170 ms) plus type-stripping initialisation (about 200 ms) plus the modules a hook needs. Only a build step could remove the type-stripping cost, which ADR-001 rules out.
- **Tree-sitter covers TS/JS and Python only** (ADR-019). It needs one download of about 5.7 MB on the first indexing run; offline, indexing uses the heuristic parsers, and the download is retried after 10 minutes. On Windows the cache's privacy check cannot use POSIX owner and mode bits, so it relies on the folder's ACLs. A full index is about 2.5× slower with Tree-sitter (6.5–7.7 s against 2.4–3.3 s for this repository, MEASURED); it only matters on the first index and for changed files. Imports, ORM mapping and routes still come from the heuristic extractors.
- **Heuristic parsing** for the other languages, and for TS/JS and Python without Tree-sitter: regex and line scanners, and every edge has confidence < 1. Call edges cover TS/JS and Python only. They resolve only local, `this`/`self`, named-import and namespace-import calls, and a local variable that shadows a function name is not detected. The JS lexer recognises a regex literal from the token before it (an operator, bracket or keyword such as `return`). A regex after `)`, `]` or an identifier (`if (x) /re/.test(s)`) is read as division; if it holds a quote or backtick, the rest of the line (`'`, `"`) or of the file (a backtick) is still taken for a string. A regex that starts with `>` (`/>'/`) or is longer than 512 characters is not recognised either, with the same effect. A `/` in JSX text after `}` (`{a} / {f(b)}`) can be taken for a regex, hiding the calls up to the next `/` on that line. Python decorator factories (`@retry(3)`) count as calls from the decorated function. `this` inside a non-arrow `function` within a method resolves to the method's class. Kotlin bases are always EXTENDS, and C# interfaces are recognised only by the `I` prefix convention. YAML, TOML and JSON extraction covers top-level keys and dependency lists only.
- **ORM and schema mapping limits.**
  - **Customised naming.** TypeORM naming strategies, Rails custom inflections and Prisma `@@map` set at runtime are invisible.
  - **JPA naming** assumes Spring Boot's default *physical* naming, snake_case for implicit and explicit names alike (`@Table(name = "ShopOrders")` → `shop_orders`). Plain Hibernate keeps names as written, so CamelCase names can differ there.
  - **JPA coverage gaps.**
    - Not read: `orm.xml`; `@MappedSuperclass` fields; `@Access(PROPERTY)` getter mappings; a second and further `@JoinColumns` entries.
    - Same-file only: inheritance (SINGLE_TABLE maps a subclass to its root entity's table) and a target's `@Table` or `@Id`.
    - Assumed for targets in other files: a table named after the class and a primary key `id`.
  - **PHP.**
    - Doctrine docblock annotations (`@ORM\Entity`) and XML/YAML mappings are not read; only PHP 8 attributes are.
    - Eloquent columns come only from `$fillable` and `belongsTo`. Laravel migrations are the real schema source.
    - PSR-4 imports are module references, not resolved files.
    - Eloquent is recognised only for a base that resolves to `Illuminate\…` (or a bare `Model`/`Authenticatable`/`Pivot` with no import). A model extending another app model (`class Admin extends User`) is not mapped; abstract bases are skipped.
    - Doctrine: `#[ORM\MappedSuperclass]` columns are not inherited; a one-line entity body yields its first member only.
    - Route prefixes are read from `Route::prefix()->group()` and `Route::group(['prefix' => …])` closures only, not from route files registered with a prefix in a service provider.
  - **TypeORM embedded entities.** `@Column(() => Address)` produces no columns; TypeORM creates prefixed ones.
  - **Dropped columns persist.** A column dropped by a Rails migration stays in the column set used for linking: migrations are read additively, and only `db/schema.rb` reflects the current schema.
  - **Prisma multi-file schemas.**
    - A field typed with an enum from another file is treated as a relation and not recorded as a column.
    - A relation to a model in another file assumes that model's default table name. Its `@@map` is not visible, so the edge is kept at ORM confidence.
- **Impact tracing** depends on those heuristics. SQL embedded in strings (for example in TypeScript template literals) is found only through full-text evidence at confidence 0.2.
- **Directory ownership** requires a trailing `/` (`src/auth/`). `src/auth` without the slash does not overlap `src/auth/x.ts`.
- **Duplicate-read tracking** is measurement only (opt-in, `context.trackReads`). It costs about 0.8 s per Read while enabled (MEASURED; slim entry point), so enable it for measurement sessions only. Nothing tells the model a file is unchanged yet (ADR-017). A repeat after compaction counts like any other repeat. The live hook payload was not observed: `offset` and `limit` are assumed from the Read tool's input schema, because the hook docs do not list them.
- **Memory status reason.** There is no dedicated `statusReason` field. Why an item became STALE or INVALIDATED is appended to `invalidationConditions`.
- **Context packs** rank candidates heuristically. Pack sufficiency is not measured automatically (see COST_ENGINE.md).
- **Compression format detection** is first-match. A combined log, such as npm wrapping tsc, reports only the first format.
- **`file_contains` regexes** are author-supplied and capped at 5 MB, but they are not protected against ReDoS.
- **Attester identity** (`--as`) is self-declared. See SECURITY.md.
- **Two sessions in one project** share `meta.last_session_id`, but it is used only for HUD and usage display, never for task ownership. Execution budgets sum all linked sessions, which are linked at plan creation and at session start or resume.
- **Ambiguity.** With more than one ACTIVE execution, commands without `--exec` are refused. Briefs always include `--exec`.
- **`kilamu --json <cmd>`.** A global flag placed before the command is not supported. Put `--json` after the command.
- **Artifact evidence.** The `artifact` criterion passes once the task has submitted any artifact. It proves an output was recorded, not that the output is correct. Memory validation requires a VERIFIED verification run.

## Environment
- Node ≥ 22.18 is required. CI runs on Linux, macOS and Windows. No live Claude Code session has been tried on Windows.
- **Windows.** Hooks and the launcher need Git Bash, which Claude Code uses on Windows. Verification commands must be `.exe` programs or `npm`/`npx`: other `.cmd`/`.bat` tools (pnpm, yarn, `node_modules/.bin` shims) cannot run without a shell, and Kilamu never uses one. The owner-only modes (0600/0700) on the database, artifacts and memory files are not applied, so those files get the folder's ACLs. Keep projects under your user profile (`%USERPROFILE%`), whose ACLs are owner-only. Elsewhere (for example `C:\work`, where Authenticated Users can modify by default), restrict the data folder: `icacls .kilamu /inheritance:r /grant:r %USERNAME%:(OI)(CI)F`. Commands are resolved to an `.exe`/`.com` on PATH, never from the project folder. The A/B benchmark harness (`scripts/ab-bench.ts`) is POSIX-only, and its tests are excluded on Windows.
- On rotational disks under load, first-time indexing of thousands of files is dominated by fsync (about 17 s for 2,000 files in one measurement).
