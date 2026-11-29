import type { Browser, Page } from 'playwright';
import type { Step, WafConfig } from './index';
import type { RuntimeContext } from './context';
import type { Logger } from './logger';
import { dispatch } from './actions/index';
import { BreakSignal } from './actions/control';

/**
 * Returns a copy of `step` with the tokens in its own fields resolved. Child `steps` are left
 * alone. A step already marked pre-resolved is returned as-is.
 */
export function interpolateStep(step: Step, context: RuntimeContext): Step {
  // a second pass would expand tokens found inside resolved values, including env ones
  if (context.isPreResolved(step)) {
    return step;
  }

  const interpolate = (v: string | undefined): string | undefined =>
    v !== undefined ? context.interpolate(v) : undefined;

  const interpolated: Step = {
    ...step,
    selector: interpolate(step.selector),
    argument: interpolate(step.argument),
    target: interpolate(step.target),
  };

  if (step.condition) {
    interpolated.condition = {
      ...step.condition,
      selector: interpolate(step.condition.selector),
      key: interpolate(step.condition.key),
      value:
        typeof step.condition.value === 'string'
          ? interpolate(step.condition.value)
          : step.condition.value,
    };
  }

  const params: unknown = step.with;
  // anything that is not a map is left for useAction to reject
  if (typeof params === 'object' && params !== null && !Array.isArray(params)) {
    interpolated.with = Object.fromEntries(
      Object.entries(params as NonNullable<Step['with']>).map(([key, value]) => [
        key,
        typeof value === 'string' ? context.interpolate(value) : value,
      ]),
    );
  }

  return interpolated;
}

/**
 * Runs `steps` in order and returns the final page/browser handle. Throws on the first step
 * that fails without `onError: ignore`. `onHandleChange` reports each new handle as it is
 * opened, so the caller still has it after a throw. Nested blocks do not report theirs.
 */
export async function executeSteps(
  steps: Step[],
  context: RuntimeContext,
  page: Page,
  browser: Browser,
  logger: Logger,
  config: WafConfig,
  onHandleChange?: (page: Page, browser: Browser) => void,
): Promise<{ page: Page; browser: Browser }> {
  let currentPage = page;
  let currentBrowser = browser;

  for (let i = 0; i < steps.length; i++) {
    const raw = steps[i];
    const startMs = Date.now();

    logger.stepStart(i, raw);

    let step: Step = raw;
    try {
      step = interpolateStep(raw, context);

      const result = await dispatch(
        step,
        context,
        currentPage,
        currentBrowser,
        logger,
        config,
        (childSteps, ctx, pg, br, log) =>
          executeSteps(childSteps, ctx, pg, br, log, config).then(() => undefined),
      );

      if (result.browserHandle) {
        currentBrowser = result.browserHandle.browser;
        currentPage = result.browserHandle.page;
        onHandleChange?.(currentPage, currentBrowser);
      }

      const durationMs = Date.now() - startMs;
      if (result.softFailure !== undefined) {
        logger.stepEnd(i, step, 'soft-failed', durationMs, result.softFailure);
      } else {
        logger.stepEnd(i, step, 'success', durationMs);
      }
    } catch (err) {
      const durationMs = Date.now() - startMs;

      if (err instanceof BreakSignal) {
        throw err;
      }

      const message = err instanceof Error ? err.message : String(err);

      if (raw.onError === 'ignore') {
        logger.stepEnd(i, step, 'ignored', durationMs, message);
      } else {
        logger.stepEnd(i, step, 'failed', durationMs, message);
        throw err;
      }
    }
  }

  return { page: currentPage, browser: currentBrowser };
}
