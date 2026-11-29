import type { Browser, Page } from 'playwright';
import type { Step, Condition } from '../index';
import type { RuntimeContext } from '../context';
import type { Logger } from '../logger';

export class BreakSignal extends Error {
  constructor() {
    super('BreakSignal');
    this.name = 'BreakSignal';
  }
}

function requireContextValue(condition: Condition, context: RuntimeContext): unknown {
  const key = condition.key ?? '';
  if (!context.has(key)) {
    throw new Error(
      `Condition "${condition.type}" references context key "${key}" which has not been set`,
    );
  }
  return context.get(key);
}

export async function evaluateCondition(
  condition: Condition,
  context: RuntimeContext,
  page: Page,
): Promise<boolean> {
  switch (condition.type) {
    case 'element-exists': {
      const el = await page.$(condition.selector ?? '');
      return el !== null;
    }
    case 'context-equals': {
      const val = requireContextValue(condition, context);
      return String(val) === String(condition.value ?? '');
    }
    case 'context-greater-than': {
      const val = requireContextValue(condition, context);
      return Number(val) > Number(condition.value ?? 0);
    }
    case 'context-contains': {
      const val = requireContextValue(condition, context);
      return String(val).includes(String(condition.value ?? ''));
    }
    default: {
      const exhaustive: never = condition.type;
      throw new Error(`Unknown condition type: ${String(exhaustive)}`);
    }
  }
}

function itemKey(step: Step): string {
  const key: unknown = step.as === undefined ? 'item' : step.as;
  // a dotted name could never be read back: {{ctx.a.b}} means field "b" of "a"
  if (typeof key !== 'string' || key === '' || key.includes('.')) {
    throw new Error('loop "as" must be a non-empty string without dots');
  }
  return key;
}

/**
 * Runs `steps` once per `items` entry, or while `condition` is true. A `break` ends the loop.
 * Each entry is stored in `ctx[as]`, which keeps the last one after the loop.
 * Throws if the step has neither or both of `condition` and `items`, or `items`/`as` is invalid.
 */
export async function loopAction(
  step: Step,
  context: RuntimeContext,
  page: Page,
  browser: Browser,
  logger: Logger,
  executeSteps: (
    steps: Step[],
    context: RuntimeContext,
    page: Page,
    browser: Browser,
    logger: Logger,
  ) => Promise<void>,
): Promise<void> {
  const { condition, items } = step;
  if (condition && items !== undefined) {
    throw new Error('loop action requires exactly one of condition or items, got both');
  }
  const childSteps = step.steps ?? [];

  /** Runs the body once. Returns false if it hit `break`. */
  const runBody = async (): Promise<boolean> => {
    try {
      await executeSteps(childSteps, context, page, browser, logger);
      return true;
    } catch (err) {
      if (err instanceof BreakSignal) {
        logger.info('Loop exited via break');
        return false;
      }
      throw err;
    }
  };

  if (items !== undefined) {
    if (!Array.isArray(items)) {
      throw new Error('loop "items" must be an array');
    }
    const key = itemKey(step);
    for (const entry of items) {
      context.set(key, entry);
      if (!(await runBody())) {
        break;
      }
    }
    return;
  }

  if (!condition) {
    throw new Error('loop action requires a condition, or items');
  }
  while (await evaluateCondition(condition, context, page)) {
    if (!(await runBody())) {
      break;
    }
  }
}

export async function ifAction(
  step: Step,
  context: RuntimeContext,
  page: Page,
  browser: Browser,
  logger: Logger,
  executeSteps: (
    steps: Step[],
    context: RuntimeContext,
    page: Page,
    browser: Browser,
    logger: Logger,
  ) => Promise<void>,
): Promise<void> {
  if (!step.condition) {
    throw new Error('if action requires a condition');
  }
  const result = await evaluateCondition(step.condition, context, page);
  logger.info(`if condition evaluated to: ${result}`);
  if (result) {
    await executeSteps(step.steps ?? [], context, page, browser, logger);
  }
}

export async function ifElseAction(
  step: Step,
  context: RuntimeContext,
  page: Page,
  browser: Browser,
  logger: Logger,
  executeSteps: (
    steps: Step[],
    context: RuntimeContext,
    page: Page,
    browser: Browser,
    logger: Logger,
  ) => Promise<void>,
): Promise<void> {
  if (!step.condition) {
    throw new Error('if-else action requires a condition');
  }
  const result = await evaluateCondition(step.condition, context, page);
  logger.info(`if-else condition evaluated to: ${result}`);
  if (result) {
    await executeSteps(step.steps ?? [], context, page, browser, logger);
  } else {
    await executeSteps(step.elseSteps ?? [], context, page, browser, logger);
  }
}

export function breakAction(
  _step: Step,
  _context: RuntimeContext,
  _page: Page,
  _browser: Browser,
  _logger: Logger,
): Promise<void> {
  throw new BreakSignal();
}
