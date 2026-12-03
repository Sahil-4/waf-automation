import path from 'path';
import type { Browser, Page } from 'playwright';
import type { Step } from '../index';
import type { RuntimeContext } from '../context';
import type { Logger } from '../logger';

function resolveSelector(step: Step): string {
  const sel = step.selector ?? '';
  if (step.selectorType === 'xpath') {
    return sel.startsWith('xpath=') ? sel : `xpath=${sel}`;
  }
  return sel;
}

export async function click(
  step: Step,
  _context: RuntimeContext,
  page: Page,
  _browser: Browser,
  logger: Logger,
): Promise<void> {
  const selector = resolveSelector(step);
  logger.info(`Clicking "${selector}"`);
  await page.waitForSelector(selector, { timeout: step.timeout ?? 10000 });
  // unset leaves Playwright's own limit for the action
  await page.click(selector, { timeout: step.timeout });
}

export async function typeText(
  step: Step,
  _context: RuntimeContext,
  page: Page,
  _browser: Browser,
  logger: Logger,
): Promise<void> {
  const selector = resolveSelector(step);
  const text = step.argument ?? '';
  logger.info(`Typing into "${selector}"`);
  await page.waitForSelector(selector, { timeout: step.timeout ?? 10000 });
  await page.fill(selector, text, { timeout: step.timeout });
}

export async function clear(
  step: Step,
  _context: RuntimeContext,
  page: Page,
  _browser: Browser,
  logger: Logger,
): Promise<void> {
  const selector = resolveSelector(step);
  logger.info(`Clearing "${selector}"`);
  await page.waitForSelector(selector, { timeout: step.timeout ?? 10000 });
  await page.fill(selector, '', { timeout: step.timeout });
}

export async function pressKey(
  step: Step,
  _context: RuntimeContext,
  page: Page,
  _browser: Browser,
  logger: Logger,
): Promise<void> {
  const key = step.argument ?? '';
  logger.info(`Pressing key "${key}"`);
  await page.keyboard.press(key);
}

export async function selectOption(
  step: Step,
  _context: RuntimeContext,
  page: Page,
  _browser: Browser,
  logger: Logger,
): Promise<void> {
  const selector = resolveSelector(step);
  const value = step.argument ?? '';
  logger.info(`Selecting option "${value}" in "${selector}"`);
  await page.waitForSelector(selector, { timeout: step.timeout ?? 10000 });
  await page.selectOption(selector, value, { timeout: step.timeout });
}

export async function hover(
  step: Step,
  _context: RuntimeContext,
  page: Page,
  _browser: Browser,
  logger: Logger,
): Promise<void> {
  const selector = resolveSelector(step);
  logger.info(`Hovering over "${selector}"`);
  await page.waitForSelector(selector, { timeout: step.timeout ?? 10000 });
  await page.hover(selector, { timeout: step.timeout });
}

/** Sets one file on a plain `<input type="file">`. The path resolves from the working directory. */
export async function setInputFiles(
  step: Step,
  _context: RuntimeContext,
  page: Page,
  _browser: Browser,
  logger: Logger,
): Promise<void> {
  const selector = resolveSelector(step);
  const filePath = path.resolve(step.argument ?? '');
  logger.info(`Setting input files for "${selector}" → "${filePath}"`);
  // `attached`, not visible: the real file input is usually hidden behind a styled button
  await page.waitForSelector(selector, { state: 'attached', timeout: step.timeout ?? 10000 });
  await page.setInputFiles(selector, filePath, { timeout: step.timeout });
}

/** Checks or unchecks a checkbox or radio. `argument` must be the string "true" or "false". */
export async function setChecked(
  step: Step,
  _context: RuntimeContext,
  page: Page,
  _browser: Browser,
  logger: Logger,
): Promise<void> {
  const selector = resolveSelector(step);
  // before the wait, so a bad value never costs a timeout
  if (step.argument !== 'true' && step.argument !== 'false') {
    throw new Error('set-checked requires argument to be "true" or "false"');
  }
  const checked = step.argument === 'true';
  logger.info(`Setting "${selector}" checked: ${checked}`);
  await page.waitForSelector(selector, { timeout: step.timeout ?? 10000 });
  await page.setChecked(selector, checked, { timeout: step.timeout });
}

/** Scrolls the first element matching the selector into the viewport, if it is not already. */
export async function scrollIntoView(
  step: Step,
  _context: RuntimeContext,
  page: Page,
  _browser: Browser,
  logger: Logger,
): Promise<void> {
  const selector = resolveSelector(step);
  logger.info(`Scrolling "${selector}" into view`);
  // a handle rather than a locator: locators are strict and reject a selector with two matches
  const element = await page.waitForSelector(selector, {
    state: 'attached',
    timeout: step.timeout ?? 10000,
  });
  await element.scrollIntoViewIfNeeded({ timeout: step.timeout });
}

export async function scroll(
  step: Step,
  _context: RuntimeContext,
  page: Page,
  _browser: Browser,
  logger: Logger,
): Promise<void> {
  const arg = step.argument ?? '0';
  if (arg === 'bottom') {
    logger.info('Scrolling to bottom of page');
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  } else {
    const pixels = parseInt(arg, 10);
    logger.info(`Scrolling by ${pixels}px`);
    await page.evaluate((px: number) => window.scrollBy(0, px), pixels);
  }
}
