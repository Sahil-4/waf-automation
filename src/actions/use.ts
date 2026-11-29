import path from 'path';
import type { Browser, Page } from 'playwright';
import type { Step, WafConfig } from '../index';
import type { RuntimeContext } from '../context';
import type { Logger } from '../logger';
import type { ExecuteStepsFn } from './index';
import { getConfigDir, loadFragment } from '../fragment';
import { interpolateStep } from '../executor';

function fragmentParams(step: Step): Record<string, unknown> {
  const params: unknown = step.with ?? {};
  const isScalar = (value: unknown): boolean =>
    ['string', 'number', 'boolean'].includes(typeof value);
  if (
    typeof params !== 'object' ||
    params === null ||
    Array.isArray(params) ||
    !Object.values(params).every(isScalar)
  ) {
    throw new Error('use "with" must map names to strings, numbers or booleans');
  }
  return params as Record<string, unknown>;
}

/**
 * Runs a fragment file's steps inline, with `step.with` bound to `ctx.param`.
 * The fragment's `finally` is queued for the end of the run, even if its steps fail, with
 * tokens resolved now so later calls cannot change what it targets.
 * Throws on a bad `file`, `with` or fragment, before any fragment step runs, and
 * rethrows whatever the fragment's steps throw.
 */
export async function useAction(
  step: Step,
  context: RuntimeContext,
  page: Page,
  browser: Browser,
  logger: Logger,
  config: WafConfig,
  executeSteps: ExecuteStepsFn,
): Promise<void> {
  if (!step.file) {
    throw new Error('use action requires a file');
  }
  const params = fragmentParams(step);
  const fragment = await loadFragment(path.resolve(getConfigDir(config), step.file));
  const cleanup = fragment.finally ?? [];

  if (cleanup.some((s) => s.steps !== undefined || s.elseSteps !== undefined)) {
    // child blocks are interpolated when they run, so they could not be resolved here
    throw new Error(
      `Fragment "${step.file}": a fragment's finally may not contain loop/if/if-else steps`,
    );
  }
  if (cleanup.length > 0 && logger.getPhase() === 'finally') {
    throw new Error(
      `Fragment "${step.file}" has its own finally, which cannot run when used inside finally`,
    );
  }

  context.set('param', params);
  try {
    await executeSteps(fragment.steps, context, page, browser, logger);
  } finally {
    // Queued on failure too: a record may have been created before the step that failed.
    if (cleanup.length > 0) {
      const resolved = cleanup.map((s) => interpolateStep(s, context));
      resolved.forEach((s) => context.markPreResolved(s));
      context.addFinallySteps(resolved);
    }
  }
}
