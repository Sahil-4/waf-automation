import fs from 'fs/promises';
import path from 'path';
import { chromium, firefox, webkit, type Browser, type Page } from 'playwright';
import type { Step, WafConfig } from '../index';
import { FAILED_LOAD_PREFIX, type RuntimeContext } from '../context';
import type { Logger } from '../logger';
import { waitForPendingRequests, watchNetwork } from '../network';

export interface BrowserHandle {
  browser: Browser;
  page: Page;
}

export async function browserOpen(
  step: Step,
  context: RuntimeContext,
  _page: Page | null,
  _browser: Browser | null,
  logger: Logger,
  config: WafConfig,
): Promise<BrowserHandle> {
  const engine = config.browser.engine ?? 'chromium';
  const launcher = engine === 'firefox' ? firefox : engine === 'webkit' ? webkit : chromium;

  const launchOptions: Parameters<typeof chromium.launch>[0] = {
    headless: config.browser.headless,
  };

  const browser = await launcher.launch(launchOptions);

  const contextOptions: Parameters<Browser['newContext']>[0] = {};
  if (config.browser.viewport) {
    contextOptions.viewport = config.browser.viewport;
  }
  if (config.browser.userAgent) {
    contextOptions.userAgent = config.browser.userAgent;
  }
  if (config.browser.baseUrl) {
    contextOptions.baseURL = config.browser.baseUrl;
  }
  if (config.browser.ignoreHTTPSErrors !== undefined) {
    contextOptions.ignoreHTTPSErrors = config.browser.ignoreHTTPSErrors;
  }

  if (config.browser.storageState) {
    const resolved = path.resolve(config.browser.storageState);
    const exists = await fs.access(resolved).then(
      () => true,
      () => false,
    );
    if (exists) {
      contextOptions.storageState = resolved;
    } else {
      logger.info(`No storage state at "${resolved}", starting a fresh session`);
    }
  }

  let browserContext: Awaited<ReturnType<Browser['newContext']>>;
  try {
    browserContext = await browser.newContext(contextOptions);
  } catch (err) {
    // The caller never gets a handle, so close here. A close failure must not mask `err`.
    await browser.close().catch(() => {});
    throw err;
  }
  const page = await browserContext.newPage();
  // before the first navigation, so its responses are watched too
  watchNetwork(page, config.network, context);
  // recorded whatever the config says; `failOnConsoleError` is applied by the executor
  page.on('console', (message) => {
    if (message.type() !== 'error') {
      return;
    }
    const text = message.text();
    const { url } = message.location();
    // Chromium's text for a failed load does not say which request it was
    context.recordConsoleError(
      text.startsWith(FAILED_LOAD_PREFIX) && url ? `${text} (${url})` : text,
    );
  });
  page.on('pageerror', (error) => context.recordConsoleError(`page error: ${error.message}`));

  if (step.argument) {
    logger.info(`Navigating to ${step.argument}`);
    await page.goto(step.argument, { waitUntil: 'networkidle' });
  }

  return { browser, page };
}

export async function browserClose(
  _step: Step,
  context: RuntimeContext,
  _page: Page,
  browser: Browser,
  _logger: Logger,
): Promise<void> {
  // responses still in flight would be lost with the browser
  await waitForPendingRequests(context);
  await browser.close();
}
