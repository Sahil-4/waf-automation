import type { Step, WafConfig } from './index';
import type { Logger } from './logger';

export class RuntimeContext {
  private store: Map<string, unknown> = new Map();
  private logger: Logger;
  private pendingFinally: Step[][] = [];
  private preResolved: WeakSet<Step> = new WeakSet();

  constructor(config: WafConfig, logger: Logger) {
    this.logger = logger;
    if (config.variables) {
      for (const [key, value] of Object.entries(config.variables)) {
        this.store.set(key, value);
      }
    }
  }

  set(key: string, value: unknown): void {
    this.store.set(key, value);
  }

  get(key: string): unknown {
    return this.store.get(key);
  }

  has(key: string): boolean {
    return this.store.has(key);
  }

  /** Queues one fragment call's cleanup steps to run at the end of the run. */
  addFinallySteps(steps: Step[]): void {
    this.pendingFinally.push([...steps]);
  }

  /** Returns a copy of the queued cleanup groups, oldest first. */
  getFinallySteps(): Step[][] {
    return this.pendingFinally.map((group) => [...group]);
  }

  /** Marks a step whose tokens are already resolved, so it is never interpolated again. */
  markPreResolved(step: Step): void {
    this.preResolved.add(step);
  }

  isPreResolved(step: Step): boolean {
    return this.preResolved.has(step);
  }

  interpolate(str: string): string {
    // One pass for both prefixes: a value pulled from ctx is never re-scanned for env tokens.
    return str.replace(/\{\{(ctx|env)\.([^}]+)\}\}/g, (_match, source: string, key: string) => {
      if (source === 'env') {
        return this.resolveEnv(key);
      }
      let found = this.store.has(key);
      let val = this.store.get(key);
      // An exact key wins, so names containing dots keep working; otherwise read it as a path.
      if (!found) {
        const [root, ...path] = key.split('.');
        found = this.store.has(root);
        val = this.store.get(root);
        for (const segment of path) {
          if (typeof val !== 'object' || val === null || !Object.hasOwn(val, segment)) {
            found = false;
            break;
          }
          val = (val as Record<string, unknown>)[segment];
        }
      }
      if (found) {
        if (val === null || val === undefined) return '';
        if (typeof val === 'string') return val;
        if (typeof val === 'number' || typeof val === 'boolean') return String(val);
        return JSON.stringify(val);
      }
      this.logger.warn(`Interpolation token {{ctx.${key}}} not found in context — leaving as-is`);
      return `{{ctx.${key}}}`;
    });
  }

  private resolveEnv(name: string): string {
    const value = Object.hasOwn(process.env, name) ? process.env[name] : undefined;
    if (value === undefined) {
      this.logger.warn(`Interpolation token {{env.${name}}} is not set — leaving as-is`);
      return `{{env.${name}}}`;
    }
    this.logger.registerSecret(value);
    return value;
  }

  all(): Record<string, unknown> {
    return Object.fromEntries(this.store.entries());
  }
}
