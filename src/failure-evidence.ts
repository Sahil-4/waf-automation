import { randomBytes } from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import type { Page } from 'playwright';
import type { Logger } from './logger';

const CAPTURE_TIMEOUT_MS = 10000;
const MAX_LABEL_LENGTH = 80;

// `page.content()` takes no timeout of its own
async function withTimeout<T>(work: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${what} timed out after ${CAPTURE_TIMEOUT_MS}ms`)),
      CAPTURE_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Saves `<label>-<time>-<id>.url.txt`, `.png` (full page) and `.html` under `failureDir`.
 * The URL and HTML have secrets masked; the screenshot cannot be masked.
 * Does nothing without `failureDir`. Never throws: each file that cannot be saved is warned about.
 */
export async function captureFailureEvidence(
  failureDir: string | undefined,
  page: Page | null,
  label: string,
  logger: Logger,
): Promise<void> {
  if (!failureDir) {
    return;
  }
  if (!page) {
    logger.warn(`No browser page, so no failure evidence for "${label}"`);
    return;
  }

  const attempt = async (what: string, save: () => Promise<unknown>): Promise<void> => {
    try {
      await save();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.warn(`Could not save failure ${what} for "${label}": ${message}`);
    }
  };

  await attempt('evidence', async () => {
    const dir = path.resolve(failureDir);
    await fs.mkdir(dir, { recursive: true });
    const name = label.replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, MAX_LABEL_LENGTH);
    const time = new Date().toISOString().replace(/[:.]/g, '-');
    // the suffix keeps loop passes with one label in one millisecond apart
    const base = path.join(dir, `${name}-${time}-${randomBytes(3).toString('hex')}`);

    await attempt('URL', () =>
      fs.writeFile(`${base}.url.txt`, logger.redactValue(page.url()) as string, 'utf-8'),
    );
    await attempt('screenshot', () =>
      page.screenshot({ path: `${base}.png`, fullPage: true, timeout: CAPTURE_TIMEOUT_MS }),
    );
    await attempt('HTML', async () => {
      const html = await withTimeout(page.content(), 'page.content()');
      await fs.writeFile(`${base}.html`, logger.redactValue(html) as string, 'utf-8');
    });
    logger.info(`Failure evidence for "${label}" → ${base}.*`);
  });
}
