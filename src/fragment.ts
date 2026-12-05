import type { Step, WafConfig } from './index';
import { readConfigFile } from './loader';
import { validateRetry } from './retry';
import { walkSteps } from './walk-steps';

export interface Fragment {
  steps: Step[];
  finally?: Step[];
}

// Kept off WafConfig so a bookkeeping value never shows up in the public config type.
const configDirs = new WeakMap<WafConfig, string>();

/** Records the directory that `use` file paths in `config` are relative to. */
export function setConfigDir(config: WafConfig, dir: string): void {
  configDirs.set(config, dir);
}

/** Returns the registered directory for `config`, or the working directory if there is none. */
export function getConfigDir(config: WafConfig): string {
  return configDirs.get(config) ?? process.cwd();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function containsUse(steps: unknown): boolean {
  let found = false;
  walkSteps(steps, 'steps', (step) => {
    found ||= step['action'] === 'use';
  });
  return found;
}

/**
 * Loads a fragment file: `steps` and an optional `finally`.
 * Throws if the file cannot be read or parsed, has the wrong shape, contains a `use` step or has
 * an invalid `retry`.
 */
export async function loadFragment(filePath: string): Promise<Fragment> {
  const { parsed, resolved } = await readConfigFile(filePath);

  if (!isRecord(parsed)) {
    throw new Error(`Fragment "${resolved}" must be a YAML/JSON object at the top level`);
  }
  const { steps, finally: cleanup } = parsed;
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new Error(`Fragment "${resolved}" is missing required field: steps (non-empty array)`);
  }
  if (cleanup !== undefined && !Array.isArray(cleanup)) {
    throw new Error(`Fragment "${resolved}": finally must be an array of steps`);
  }
  if (containsUse(steps) || containsUse(cleanup)) {
    throw new Error(
      `Fragment "${resolved}" contains a "use" step; nested fragments are not supported`,
    );
  }

  // the config's pre-flight check does not open fragments, and a bad `retry` could loop forever
  validateRetry(parsed, `Fragment "${resolved}": `);

  return { steps: steps as Step[], finally: cleanup as Step[] | undefined };
}
