import { errors, type Browser, type Page } from 'playwright';
import type { Step } from '../index';
import type { RuntimeContext } from '../context';
import type { Logger } from '../logger';
import { resolveSelector } from './wait';

const DEFAULT_TIMEOUT_MS = 10000;
const NOT_FOUND = '<element not found>';

/** A mistake in the step config, not an assertion result. `soft: true` must not soften it. */
export class AssertionConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AssertionConfigError';
  }
}

function assertionError(step: Step, detail: string): Error {
  return new Error(`Assertion failed [${step.label ?? step.action}] (${step.action}): ${detail}`);
}

// Replaces only Playwright's timeout; other errors (bad selector, closed page) pass through.
async function failOnTimeout(wait: Promise<unknown>, failure: Error): Promise<void> {
  try {
    await wait;
  } catch (err) {
    throw err instanceof errors.TimeoutError ? failure : err;
  }
}

function matches(actual: string, expected: string, mode: NonNullable<Step['mode']>): boolean {
  switch (mode) {
    case 'equals':
      return actual === expected;
    case 'contains':
      return actual.includes(expected);
    case 'regex':
      return new RegExp(expected).test(actual);
  }
}

function mismatch(step: Step, actual: string): Error {
  const mode = step.mode ?? 'contains';
  return assertionError(step, `expected ${mode} "${step.argument ?? ''}", got "${actual}"`);
}

function compare(step: Step, actual: string): void {
  if (!matches(actual, step.argument ?? '', step.mode ?? 'contains')) {
    throw mismatch(step, actual);
  }
}

async function waitForElement(step: Step, page: Page, selector: string): Promise<void> {
  await failOnTimeout(
    page.waitForSelector(selector, { timeout: step.timeout ?? DEFAULT_TIMEOUT_MS }),
    mismatch(step, NOT_FOUND),
  );
}

/**
 * Checks an element's trimmed text against `argument`, using `mode` (default `contains`).
 * Throws if the element does not appear in time or the text does not match.
 */
export async function assertText(
  step: Step,
  _context: RuntimeContext,
  page: Page,
  _browser: Browser,
  logger: Logger,
): Promise<void> {
  const selector = resolveSelector(step);
  logger.info(`Asserting text of "${selector}"`);
  await waitForElement(step, page, selector);
  compare(step, ((await page.textContent(selector)) ?? '').trim());
}

/** Throws if no element matching `selector` becomes visible within the timeout. */
export async function assertVisible(
  step: Step,
  _context: RuntimeContext,
  page: Page,
  _browser: Browser,
  logger: Logger,
): Promise<void> {
  const selector = resolveSelector(step);
  logger.info(`Asserting "${selector}" is visible`);
  await failOnTimeout(
    page.waitForSelector(selector, {
      state: 'visible',
      timeout: step.timeout ?? DEFAULT_TIMEOUT_MS,
    }),
    assertionError(step, `expected element "${selector}" to be visible`),
  );
}

/** Throws if an element matching `selector` is still attached after the timeout. */
export async function assertNotExists(
  step: Step,
  _context: RuntimeContext,
  page: Page,
  _browser: Browser,
  logger: Logger,
): Promise<void> {
  const selector = resolveSelector(step);
  logger.info(`Asserting "${selector}" does not exist`);
  if ((await page.$(selector)) === null) {
    return;
  }
  await failOnTimeout(
    page.waitForSelector(selector, {
      state: 'detached',
      timeout: step.timeout ?? DEFAULT_TIMEOUT_MS,
    }),
    assertionError(step, `expected element "${selector}" to not exist`),
  );
}

/** Checks the current page URL against `argument`, using `mode` (default `contains`). */
export function assertUrl(
  step: Step,
  _context: RuntimeContext,
  page: Page,
  _browser: Browser,
  logger: Logger,
): Promise<void> {
  logger.info('Asserting page URL');
  // Not `async` (nothing to await), so wrap to turn a synchronous throw into a rejection.
  return new Promise((resolve) => {
    compare(step, page.url());
    resolve();
  });
}

/**
 * Checks an input's value against `argument`, using `mode` (default `contains`).
 * Throws if the element does not appear in time or the value does not match.
 */
export async function assertValue(
  step: Step,
  _context: RuntimeContext,
  page: Page,
  _browser: Browser,
  logger: Logger,
): Promise<void> {
  const selector = resolveSelector(step);
  logger.info(`Asserting value of "${selector}"`);
  await waitForElement(step, page, selector);
  compare(step, await page.inputValue(selector));
}

/**
 * Compares the number of elements matching `selector` with `argument`, using `op`.
 * Does not wait. Throws `AssertionConfigError` if `op` is missing or unknown.
 */
export async function assertCount(
  step: Step,
  _context: RuntimeContext,
  page: Page,
  _browser: Browser,
  logger: Logger,
): Promise<void> {
  const comparisons = {
    eq: (a: number, b: number) => a === b,
    gte: (a: number, b: number) => a >= b,
    lte: (a: number, b: number) => a <= b,
  };
  const op = step.op;
  if (op === undefined || !Object.hasOwn(comparisons, op)) {
    throw new AssertionConfigError('assert-count requires "op" to be one of: eq, gte, lte');
  }

  const selector = resolveSelector(step);
  const expected = Number(step.argument ?? '');
  logger.info(`Asserting count of "${selector}"`);
  const count = (await page.$$(selector)).length;
  if (!comparisons[op](count, expected)) {
    throw assertionError(step, `expected count ${op} ${expected}, got ${count}`);
  }
}

/** Compares `argument` (expected) with `target` (actual). Both arrive already interpolated. */
export function assertEquals(
  step: Step,
  _context: RuntimeContext,
  _page: Page,
  _browser: Browser,
  logger: Logger,
): Promise<void> {
  const expected = step.argument ?? '';
  const actual = step.target ?? '';
  logger.info('Asserting values are equal');
  return expected === actual
    ? Promise.resolve()
    : Promise.reject(assertionError(step, `expected equals "${expected}", got "${actual}"`));
}
