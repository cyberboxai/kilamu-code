import { UsageStore } from './cost/usage.ts';
import { ExecutionStore } from './execution/store.ts';
import { EventLog } from './observability/events.ts';
import { getMeta, setMeta } from './persistence/db.ts';
import { openRuntime, type Runtime } from './runtime.ts';

const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Composition root, in two layers so short-lived processes only load what they use:
 *  - `CoreApp`: runtime, execution state, events, usage and session identity. This is what hooks and
 *    the statusline need; it imports only those modules.
 *  - `App`: adds the knowledge graph, memory, artifacts and verification for CLI commands.
 * Every `kilamu` process pays Node type stripping per loaded file, so keeping hooks on `CoreApp`
 * is what keeps them fast (see `cli.ts`, which loads command modules on demand).
 * Services are created lazily on first use.
 */
export class CoreApp {
  readonly rt: Runtime;
  private cache = new Map<string, unknown>();

  constructor(rt: Runtime) {
    this.rt = rt;
  }

  static open(root?: string, opts: { create?: boolean } = {}): CoreApp {
    return new CoreApp(openRuntime({ ...(root ? { root } : {}), ...(opts.create ? { create: true } : {}) }));
  }

  protected once<T>(key: string, make: () => T): T {
    if (!this.cache.has(key)) this.cache.set(key, make());
    return this.cache.get(key) as T;
  }

  get executions(): ExecutionStore {
    return this.once('exec', () => new ExecutionStore(this.rt.db, (type, data, executionId) => this.events.emit(type, data, { executionId })));
  }
  get usage(): UsageStore { return this.once('usage', () => new UsageStore(this.rt.db)); }
  get events(): EventLog { return this.once('events', () => new EventLog(this.rt.db)); }

  /**
   * The Claude Code session THIS process runs in, exported by the SessionStart
   * hook through CLAUDE_ENV_FILE as KILAMU_SESSION_ID. Null when unknown — task
   * ownership is then left unattributed (never guessed from shared state).
   */
  get sessionId(): string | null {
    const v = process.env.KILAMU_SESSION_ID;
    return v && SESSION_ID.test(v) ? v : null;
  }

  /** Session last seen by a hook or the statusline; for HUD/usage attribution only. */
  get lastSeenSessionId(): string | null {
    return getMeta(this.rt.db, 'last_session_id');
  }

  setSessionId(id: string): void {
    if (!SESSION_ID.test(id)) return;
    setMeta(this.rt.db, 'last_session_id', id);
  }

  close(): void {
    this.rt.close();
  }
}
