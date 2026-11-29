import { ArtifactStore } from './context/artifacts.ts';
import { CoreApp } from './core-app.ts';
import { KnowledgeGraph } from './knowledge/query.ts';
import { MemoryStore } from './memory/store.ts';
import { VerificationEngine } from './verification/engine.ts';
import { openRuntime } from './runtime.ts';
import { ReadTracker } from './context/dedup.ts';

export { CoreApp } from './core-app.ts';

/** Full composition root for CLI commands: `CoreApp` plus knowledge, memory, artifacts and verification. */
export class App extends CoreApp {
  static override open(root?: string, opts: { create?: boolean } = {}): App {
    return new App(openRuntime({ ...(root ? { root } : {}), ...(opts.create ? { create: true } : {}) }));
  }

  get artifacts(): ArtifactStore { return this.once('art', () => new ArtifactStore(this.rt)); }
  get memory(): MemoryStore { return this.once('mem', () => new MemoryStore(this.rt)); }
  get knowledge(): KnowledgeGraph { return this.once('kg', () => new KnowledgeGraph(this.rt.db)); }
  get reads(): ReadTracker { return this.once('reads', () => new ReadTracker(this.rt.db)); }
  get verifier(): VerificationEngine { return this.once('verif', () => new VerificationEngine(this.rt, this.artifacts)); }
}
