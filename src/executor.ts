import { errors, type Browser, type Page } from 'playwright';
import type { Step, WafConfig } from './index';
import { HTTP_STATUS_LOAD_PREFIX, type RuntimeContext } from './context';
import type { Logger } from './logger';
import { dispatch } from './actions/index';
import { BreakSignal } from './actions/control';
import { reportNetworkEvents } from './network';
import { captureFailureEvidence } from './failure-evidence';

// Must match the cookie fields env.ts collects tokens from.
const COOKIE_TEXT_FIELDS = new Set(['name', 'value', 'url', 'domain', 'path']);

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
    ifExists: interpolate(step.ifExists),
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

  const cookies: unknown = step.cookies;
  // anything that is not an array of maps is left for addCookies and Playwright to reject
  if (Array.isArray(cookies)) {
    interpolated.cookies = cookies.map((cookie: unknown) =>
      typeof cookie === 'object' && cookie !== null && !Array.isArray(cookie)
        ? Object.fromEntries(
            Object.entries(cookie).map(([key, value]) => [
              key,
              COOKIE_TEXT_FIELDS.has(key) && typeof value === 'string'
                ? context.interpolate(value)
                : value,
            ]),
          )
        : cookie,
    ) as Step['cookies'];
  }

  return interpolated;
}

const IF_EXISTS_TIMEOUT_MS = 2000;

// Waits rather than looking once, so content still rendering is not taken as absent.
async function isPresent(page: Page, selector: string, timeout: number): Promise<boolean> {
  // it would match nothing and pass for "absent", silently skipping the step
  if (/\{\{(?:ctx|env)\./.test(selector)) {
    throw new Error(`ifExists has an unresolved token: "${selector}"`);
  }
  try {
    await page.waitForSelector(selector, { state: 'attached', timeout });
    return true;
  } catch (err) {
    // a bad selector or closed page is a real failure, not an absent element
    if (err instanceof errors.TimeoutError) {
      return false;
    }
    throw err;
  }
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
    let consoleErrors: string[] = [];
    try {
      step = interpolateStep(raw, context);

      if (
        step.ifExists !== undefined &&
        !(await isPresent(currentPage, step.ifExists, step.timeout ?? IF_EXISTS_TIMEOUT_MS))
      ) {
        logger.stepEnd(i, step, 'skipped', Date.now() - startMs);
        continue;
      }

      // filled only now, so the `ifExists` check above keeps its own short default
      const { defaultTimeout } = config.browser;
      if (step.timeout === undefined && defaultTimeout !== undefined) {
        step = { ...step, timeout: defaultTimeout };
      }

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

      // after the handle is saved: a throw here must not lose a browser that did open
      consoleErrors = context.drainConsoleErrors();
      const networkFailure = reportNetworkEvents(context, logger, i, step.label ?? step.action);
      if (networkFailure !== undefined) {
        throw new Error(networkFailure);
      }
      // HTTP statuses are left to `network`, which has thresholds and an ignore list. Connection
      // failures stay in: with no response, `network` never sees them.
      const failing = consoleErrors.filter((e) => !e.startsWith(HTTP_STATUS_LOAD_PREFIX));
      if (config.browser.failOnConsoleError === true && failing.length > 0) {
        throw new Error(`console error(s): ${failing.join('; ')}`);
      }

      const durationMs = Date.now() - startMs;
      if (result.softFailure !== undefined) {
        const label = step.label ?? step.action;
        await captureFailureEvidence(config.failureDir, currentPage, label, logger);
        logger.stepEnd(i, step, 'soft-failed', durationMs, result.softFailure, consoleErrors);
      } else {
        logger.stepEnd(i, step, 'success', durationMs, undefined, consoleErrors);
      }
    } catch (err) {
      const durationMs = Date.now() - startMs;

      // not tagged on break: the enclosing loop picks the events up and can fail for them
      if (err instanceof BreakSignal) {
        throw err;
      }
      // recorded for visibility only, since the step is already failing
      reportNetworkEvents(context, logger, i, step.label ?? step.action);
      consoleErrors.push(...context.drainConsoleErrors());

      const message = err instanceof Error ? err.message : String(err);

      // the same error reaches every enclosing step; only the innermost one captures
      if (!context.isCaptured(err)) {
        context.markCaptured(err);
        const label = step.label ?? step.action;
        await captureFailureEvidence(config.failureDir, currentPage, label, logger);
      }

      if (raw.onError === 'ignore') {
        logger.stepEnd(i, step, 'ignored', durationMs, message, consoleErrors);
      } else {
        logger.stepEnd(i, step, 'failed', durationMs, message, consoleErrors);
        throw err;
      }
    }
  }

  return { page: currentPage, browser: currentBrowser };
}
