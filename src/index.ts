import type { StepLogEntry } from './logger';
import { Logger } from './logger';
import { RuntimeContext } from './context';
import { loadConfig } from './loader';
import { executeSteps } from './executor';
import { validateTokens } from './env';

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
  | 'generate-value';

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
  argument?: string;
  target?: string;
  onError?: 'fail' | 'ignore';
  timeout?: number;
  condition?: Condition;
  steps?: Step[];
  elseSteps?: Step[];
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
  };
  variables?: Record<string, string>;
  steps: Step[];
}

export interface RunResult {
  status: 'success' | 'failed';
  failedStep: Step | null;
  softFailures: StepLogEntry[];
  context: Record<string, unknown>;
  log: StepLogEntry[];
  durationMs: number;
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
  } catch (err) {
    logger.error(err instanceof Error ? err.message : String(err));
    return {
      status: 'failed',
      failedStep: null,
      softFailures: [],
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
    return {
      status: 'success',
      failedStep: null,
      softFailures: [],
      context: maskedContext(),
      log: logger.getLogs(),
      durationMs: Date.now() - startMs,
    };
  }

  const nullPage = null as unknown as import('playwright').Page;
  const nullBrowser = null as unknown as import('playwright').Browser;

  let failedStep: Step | null = null;

  try {
    await executeSteps(config.steps, context, nullPage, nullBrowser, logger, config);
  } catch {
    const logs = logger.getLogs();
    const lastFailed = [...logs].reverse().find((l) => l.status === 'failed');
    if (lastFailed !== undefined) {
      failedStep = config.steps[lastFailed.stepIndex] ?? null;
    }
    return {
      status: 'failed',
      failedStep,
      softFailures: logs.filter((l) => l.status === 'soft-failed'),
      context: maskedContext(),
      log: logs,
      durationMs: Date.now() - startMs,
    };
  }

  const logs = logger.getLogs();
  const softFailures = logs.filter((l) => l.status === 'soft-failed');
  if (softFailures.length > 0) {
    // stepIndex is only correct for a top-level soft failure. One logged inside a nested
    // loop/if/if-else block indexes into the wrong array and can resolve to an unrelated
    // top-level step, not just null, because soft failures (unlike thrown errors) never
    // propagate up to get re-logged at the right index. Known limitation: see .claude/CONTEXT.md.
    failedStep = config.steps[softFailures[0].stepIndex] ?? null;
  }

  return {
    status: softFailures.length > 0 ? 'failed' : 'success',
    failedStep,
    softFailures,
    context: maskedContext(),
    log: logs,
    durationMs: Date.now() - startMs,
  };
}

export type { StepLogEntry };
