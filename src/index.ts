import path from 'path';
import type { StepLogEntry } from './logger';
import { Logger } from './logger';
import { RuntimeContext, type NetworkEvent } from './context';
import { loadConfig } from './loader';
import { executeSteps } from './executor';
import { validateTokens } from './env';
import { setConfigDir } from './fragment';
import { validateDefaultTimeout, validateRetry } from './retry';
import { reportNetworkEvents, validateNetwork, waitForPendingRequests } from './network';

export type ActionType =
  | 'browser-open'
  | 'browser-close'
  | 'navigate'
  | 'reload'
  | 'go-back'
  | 'click'
  | 'type'
  | 'clear'
  | 'press-key'
  | 'select-option'
  | 'hover'
  | 'set-input-files'
  | 'set-checked'
  | 'scroll-into-view'
  | 'scroll'
  | 'wait-for-selector'
  | 'wait-for-navigation'
  | 'wait-for-timeout'
  | 'scrape-text'
  | 'scrape-attribute'
  | 'scrape-all'
  | 'element-exists'
  | 'store-value'
  | 'log'
  | 'save-to-file'
  | 'screenshot'
  | 'loop'
  | 'if'
  | 'if-else'
  | 'break'
  | 'assert-text'
  | 'assert-visible'
  | 'assert-not-exists'
  | 'assert-url'
  | 'assert-value'
  | 'assert-count'
  | 'assert-equals'
  | 'save-storage-state'
  | 'add-cookies'
  | 'generate-value'
  | 'use';

export interface Condition {
  type: 'element-exists' | 'context-equals' | 'context-greater-than' | 'context-contains';
  selector?: string;
  key?: string;
  value?: string | number;
}

export interface Step {
  action: ActionType;
  label?: string;
  selector?: string;
  selectorType?: 'css' | 'xpath';
  /**
   * Skip the step unless this selector is in the DOM within `timeout` (default 2000ms).
   * `selectorType` does not apply to it.
   */
  ifExists?: string;
  argument?: string;
  target?: string;
  onError?: 'fail' | 'ignore';
  timeout?: number;
  /**
   * Which state `wait-for-selector` waits for. Defaults to `'visible'`. Other actions ignore it,
   * and `ifExists` always waits for `'attached'`. An invalid value is rejected by Playwright.
   */
  state?: 'visible' | 'hidden' | 'attached' | 'detached';
  /**
   * `click` and `wait-for-*` only, never with `waitForResponse`. `times` counts retries after
   * the first attempt. A retried click can click twice, so use it only where that is harmless.
   */
  retry?: { times: number; delayMs?: number };
  /**
   * `add-cookies` only. Mirrors Playwright's cookie shape; each needs a `url`, or a `domain` and
   * `path`. `name`, `value`, `url`, `domain` and `path` take `{{ctx.*}}`/`{{env.*}}` tokens.
   * Quote values: an unquoted YAML `true` or `123` is not a string and Playwright rejects it.
   * The cookie only reaches requests made after this step, so it cannot affect the page that
   * `browser-open`'s own `argument` loads.
   */
  cookies?: Array<{
    name: string;
    value: string;
    url?: string;
    domain?: string;
    path?: string;
    expires?: number;
    httpOnly?: boolean;
    secure?: boolean;
    sameSite?: 'Strict' | 'Lax' | 'None';
  }>;
  condition?: Condition;
  steps?: Step[];
  elseSteps?: Step[];
  /** `loop` only, instead of `condition`: literal entries, one iteration each. Not interpolated. */
  items?: unknown[];
  /** Context key each `items` entry is bound to. Defaults to `item`; no dots. */
  as?: string;
  /** `use` only: fragment file, relative to the config file's directory. Not interpolated. */
  file?: string;
  /** `use` only: values the fragment reads as `{{ctx.param.<name>}}`. */
  with?: Record<string, string | number | boolean>;
  mode?: 'equals' | 'contains' | 'regex';
  op?: 'eq' | 'gte' | 'lte';
  soft?: boolean;
  kind?: 'timestamp' | 'uuid' | 'random';
  prefix?: string;
  store?: string;
  waitForResponse?: {
    url: string;
    method?: string;
    status?: number;
    store?: string;
  };
}

export interface WafConfig {
  name: string;
  description?: string;
  browser: {
    headless: boolean;
    engine?: 'chromium' | 'firefox' | 'webkit';
    viewport?: { width: number; height: number };
    userAgent?: string;
    storageState?: string;
    /**
     * Relative URLs in `browser-open` and `navigate` resolve against this, by standard URL
     * rules: a leading `/` drops any path here. Used literally, with no `{{env.*}}` tokens.
     */
    baseUrl?: string;
    /** Load pages whose HTTPS certificate is invalid, such as a self-signed one. */
    ignoreHTTPSErrors?: boolean;
    /**
     * Fail a step on a `console.error` or uncaught page error, including a connection failure.
     * A resource answered with an HTTP error status is recorded but never fails; use `network`.
     */
    failOnConsoleError?: boolean;
    /**
     * Milliseconds used where a step has no `timeout` of its own. It does not apply to
     * `ifExists`, `navigate`, `reload`, `go-back` or the first load of `browser-open`.
     */
    defaultTimeout?: number;
  };
  variables?: Record<string, string>;
  /**
   * Watches every HTTP response. `failOn`/`warnOn` are thresholds such as `>=500` or `404`;
   * `ignore` is a list of URL globs or `regex:` patterns that are never recorded.
   */
  network?: { failOn?: string; warnOn?: string; ignore?: string[] };
  /**
   * Where to save a screenshot, the HTML and the URL when a step fails, relative to the working
   * directory. The screenshot is not masked.
   */
  failureDir?: string;
  steps: Step[];
  /**
   * Cleanup steps that run after `steps`, whether or not they succeeded. They run after any
   * cleanup queued by fragments.
   */
  finally?: Step[];
}

export interface RunResult {
  status: 'success' | 'failed';
  /** The step in `config.steps` that failed. Never a cleanup step. */
  failedStep: Step | null;
  /** Soft failures from `steps` only. */
  softFailures: StepLogEntry[];
  /**
   * Every failed or soft-failed entry from fragment and top-level cleanup, for visibility.
   * It can include failures swallowed by `onError: ignore`, so it can be non-empty on a
   * successful run.
   */
  finallyFailures: StepLogEntry[];
  /** Out-of-range responses seen by the `network` watch. */
  networkEvents: NetworkEvent[];
  context: Record<string, unknown>;
  log: StepLogEntry[];
  durationMs: number;
}

/**
 * Picks up responses that arrived after the last step check of a group of steps, attributing them
 * to the last step that ran (`logs` holds that group's entries). Returns true if one is a failure.
 */
async function checkLateResponses(
  context: RuntimeContext,
  logger: Logger,
  logs: () => StepLogEntry[],
): Promise<boolean> {
  await waitForPendingRequests(context);
  const last = [...logs()].reverse().find((l) => l.status !== 'skipped');
  const label = last?.label ?? 'unknown';
  const failure = reportNetworkEvents(context, logger, last?.stepIndex ?? -1, label);
  if (failure !== undefined) {
    logger.error(`${failure} (after step "${label}")`);
  }
  return failure !== undefined;
}

export async function run(options: {
  config: string | WafConfig;
  headed?: boolean;
  dryRun?: boolean;
}): Promise<RunResult> {
  const startMs = Date.now();
  const logger = new Logger();

  let config: WafConfig;
  try {
    config = typeof options.config === 'string' ? await loadConfig(options.config) : options.config;
    // Before dry-run and execution, so a bad token never reaches a browser.
    validateTokens(config);
    validateNetwork(config.network);
    validateRetry(config);
    validateDefaultTimeout(config.browser.defaultTimeout);
  } catch (err) {
    logger.error(err instanceof Error ? err.message : String(err));
    return {
      status: 'failed',
      failedStep: null,
      softFailures: [],
      finallyFailures: [],
      networkEvents: [],
      context: {},
      log: logger.getLogs(),
      durationMs: Date.now() - startMs,
    };
  }

  if (options.headed) {
    config = { ...config, browser: { ...config.browser, headless: false } };
  }

  const context = new RuntimeContext(config, logger);
  const maskedContext = (): Record<string, unknown> =>
    logger.redactValue(context.all()) as Record<string, unknown>;

  if (options.dryRun) {
    logger.info(`[dry-run] Config: ${config.name}`);
    logger.info(`[dry-run] Steps (${config.steps.length}):`);
    for (let i = 0; i < config.steps.length; i++) {
      const s = config.steps[i];
      logger.info(`  [${i}] ${s.label ?? s.action} (${s.action})`);
    }
    if (config.finally?.length) {
      logger.info(`[dry-run] finally (${config.finally.length}):`);
      for (let i = 0; i < config.finally.length; i++) {
        const s = config.finally[i];
        logger.info(`  [${i}] ${s.label ?? s.action} (${s.action})`);
      }
    }
    return {
      status: 'success',
      failedStep: null,
      softFailures: [],
      finallyFailures: [],
      networkEvents: [],
      context: maskedContext(),
      log: logger.getLogs(),
      durationMs: Date.now() - startMs,
    };
  }

  let page = null as unknown as import('playwright').Page;
  let browser = null as unknown as import('playwright').Browser;

  // Set only now: the `headed` override above replaces the config object.
  setConfigDir(
    config,
    typeof options.config === 'string' ? path.dirname(path.resolve(options.config)) : process.cwd(),
  );

  let mainThrew = false;
  try {
    await executeSteps(
      config.steps,
      context,
      page,
      browser,
      logger,
      config,
      // Captured as it changes: a throw would otherwise lose the handle `finally` needs.
      (newPage, newBrowser) => {
        page = newPage;
        browser = newBrowser;
      },
    );
  } catch {
    mainThrew = true;
  }
  // before cleanup, so a late response from the main steps cannot fail a cleanup step
  let lateNetworkFailure = await checkLateResponses(context, logger, () => logger.getLogs());
  // recorded only: late console errors never change the status, and must not fail cleanup
  logger.appendConsoleErrors(context.drainConsoleErrors());

  // Newest fragment first, so what was set up first (a login) is torn down after what used it.
  // Top-level `finally` is last, where it can close the browser.
  const cleanups = context.getFinallySteps().reverse();
  if (config.finally?.length) {
    cleanups.push(config.finally);
  }

  let finallyThrew = false;
  if (cleanups.length > 0) {
    logger.setPhase('finally');
  }
  // One call per group, so a failed cleanup does not skip the others.
  for (const cleanup of cleanups) {
    const logStart = logger.getLogs().length;
    try {
      await executeSteps(cleanup, context, page, browser, logger, config);
    } catch (err) {
      finallyThrew = true;
      // A stray `break` throws without logging a step, so report every throw here.
      logger.error(`finally failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (await checkLateResponses(context, logger, () => logger.getLogs().slice(logStart))) {
      lateNetworkFailure = true;
    }
    logger.appendConsoleErrors(context.drainConsoleErrors(), logStart);
  }

  const logs = logger.getLogs();
  const mainLogs = logs.filter((l) => l.phase === 'main');
  const finallyLogs = logs.filter((l) => l.phase === 'finally');
  const softFailures = mainLogs.filter((l) => l.status === 'soft-failed');

  let failedStep: Step | null = null;
  if (mainThrew) {
    const lastFailed = [...mainLogs].reverse().find((l) => l.status === 'failed');
    if (lastFailed !== undefined) {
      failedStep = config.steps[lastFailed.stepIndex] ?? null;
    }
  } else if (softFailures.length > 0) {
    // stepIndex is only correct for a top-level soft failure. One logged inside a nested
    // loop/if/if-else block indexes into the wrong array and can resolve to an unrelated
    // top-level step, not just null, because soft failures (unlike thrown errors) never
    // propagate up to get re-logged at the right index. Known limitation: see .claude/CONTEXT.md.
    failedStep = config.steps[softFailures[0].stepIndex] ?? null;
  }

  // Same rule for both phases: a failure swallowed by `onError: ignore` does not count.
  const failed =
    mainThrew ||
    finallyThrew ||
    lateNetworkFailure ||
    softFailures.length > 0 ||
    finallyLogs.some((l) => l.status === 'soft-failed');

  return {
    status: failed ? 'failed' : 'success',
    failedStep,
    softFailures,
    finallyFailures: finallyLogs.filter((l) => l.status === 'failed' || l.status === 'soft-failed'),
    networkEvents: logger.redactValue(context.getNetworkEvents()) as NetworkEvent[],
    context: maskedContext(),
    log: logs,
    durationMs: Date.now() - startMs,
  };
}

export type { StepLogEntry, NetworkEvent };
