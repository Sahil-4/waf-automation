import fs from 'fs/promises';
import path from 'path';
import type { Browser, Page } from 'playwright';
import type { Step } from '../index';
import type { RuntimeContext } from '../context';
import type { Logger } from '../logger';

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
