import fs from 'fs/promises';
import path from 'path';
import type { Browser, Page } from 'playwright';
import type { Step } from '../index';
import type { RuntimeContext } from '../context';
import type { Logger } from '../logger';

/**
 * Sets the cookies in `step.cookies` on the page's context, for requests made from now on.
 * Throws if `cookies` is not a non-empty array. Each cookie is checked by Playwright.
 */
export async function addCookies(
  step: Step,
  _context: RuntimeContext,
  page: Page,
  _browser: Browser,
  logger: Logger,
): Promise<void> {
  if (!Array.isArray(step.cookies) || step.cookies.length === 0) {
    throw new Error('add-cookies requires "cookies" to be a non-empty array');
  }
  // the count only: values are often secrets
  logger.info(`Adding ${step.cookies.length} cookie(s)`);
  await page.context().addCookies(step.cookies);
}

/**
 * Writes the page context's cookies and local storage to the file named by `step.argument`,
 * creating parent directories. The file holds live session secrets.
 * Throws if the path cannot be written.
 */
export async function saveStorageState(
  step: Step,
  _context: RuntimeContext,
  page: Page,
  _browser: Browser,
  logger: Logger,
): Promise<void> {
  const filePath = step.argument ?? '';
  const resolved = path.resolve(filePath);
  await fs.mkdir(path.dirname(resolved), { recursive: true });
  logger.info(`Saving storage state → "${resolved}"`);
  await page.context().storageState({ path: resolved });
}
