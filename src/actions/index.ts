import type { Browser, Page } from 'playwright';
import type { Step, WafConfig } from '../index';
import type { RuntimeContext } from '../context';
import type { Logger } from '../logger';
import type { BrowserHandle } from './browser';
import { browserOpen, browserClose } from './browser';
import { navigate, reload, goBack } from './navigation';
import {
  click,
  typeText,
  clear,
  pressKey,
  selectOption,
  hover,
  setInputFiles,
  setChecked,
  scrollIntoView,
  scroll,
} from './interaction';
import { waitForSelector, waitForNavigation, waitForTimeout } from './wait';
import { scrapeText, scrapeAttribute, scrapeAll, elementExists } from './read';
import { storeValue, logMessage } from './context';
import { saveToFile, screenshot } from './output';
import { loopAction, ifAction, ifElseAction, breakAction } from './control';
import {
  assertText,
  assertVisible,
  assertNotExists,
  assertUrl,
  assertValue,
  assertCount,
  assertEquals,
  AssertionConfigError,
} from './assert';
import { runWithResponseWait } from './response';
import { addCookies, saveStorageState } from './session';
import { generateValue } from './generate';
import { useAction } from './use';
import { withRetry } from '../retry';

export type ExecuteStepsFn = (
  steps: Step[],
  context: RuntimeContext,
  page: Page,
  browser: Browser,
  logger: Logger,
) => Promise<void>;

export interface DispatchResult {
  browserHandle?: BrowserHandle;
  softFailure?: string;
}

async function runAssertion(
  assertion: typeof assertText,
  step: Step,
  context: RuntimeContext,
  page: Page,
  browser: Browser,
  logger: Logger,
): Promise<DispatchResult> {
  try {
    await assertion(step, context, page, browser, logger);
    return {};
  } catch (err) {
    if (!step.soft || err instanceof AssertionConfigError) {
      throw err;
    }
    const message = err instanceof Error ? err.message : String(err);
    logger.warn(`Soft assertion failed: ${message}`);
    return { softFailure: message };
  }
}

export async function dispatch(
  step: Step,
  context: RuntimeContext,
  page: Page,
  browser: Browser,
  logger: Logger,
  config: WafConfig,
  executeStepsFn: ExecuteStepsFn,
): Promise<DispatchResult> {
  switch (step.action) {
    case 'browser-open': {
      const handle = await browserOpen(step, context, null, null, logger, config);
      return { browserHandle: handle };
    }
    case 'browser-close':
      await browserClose(step, context, page, browser, logger);
      return {};

    case 'navigate':
      await navigate(step, context, page, browser, logger);
      return {};
    case 'reload':
      await reload(step, context, page, browser, logger);
      return {};
    case 'go-back':
      await goBack(step, context, page, browser, logger);
      return {};

    case 'click':
      // validation rejects `retry` with `waitForResponse`, so only one of the two applies
      if (step.retry) {
        await withRetry(step, logger, () => click(step, context, page, browser, logger));
      } else {
        await runWithResponseWait(click, step, context, page, browser, logger);
      }
      return {};
    case 'type':
      await typeText(step, context, page, browser, logger);
      return {};
    case 'clear':
      await clear(step, context, page, browser, logger);
      return {};
    case 'press-key':
      await runWithResponseWait(pressKey, step, context, page, browser, logger);
      return {};
    case 'select-option':
      await selectOption(step, context, page, browser, logger);
      return {};
    case 'hover':
      await hover(step, context, page, browser, logger);
      return {};
    case 'set-input-files':
      await setInputFiles(step, context, page, browser, logger);
      return {};
    case 'set-checked':
      await setChecked(step, context, page, browser, logger);
      return {};
    case 'scroll-into-view':
      await scrollIntoView(step, context, page, browser, logger);
      return {};
    case 'scroll':
      await scroll(step, context, page, browser, logger);
      return {};

    case 'wait-for-selector':
      if (step.retry) {
        await withRetry(step, logger, () => waitForSelector(step, context, page, browser, logger));
      } else {
        await waitForSelector(step, context, page, browser, logger);
      }
      return {};
    case 'wait-for-navigation':
      if (step.retry) {
        await withRetry(step, logger, () =>
          waitForNavigation(step, context, page, browser, logger),
        );
      } else {
        await waitForNavigation(step, context, page, browser, logger);
      }
      return {};
    case 'wait-for-timeout':
      if (step.retry) {
        await withRetry(step, logger, () => waitForTimeout(step, context, page, browser, logger));
      } else {
        await waitForTimeout(step, context, page, browser, logger);
      }
      return {};

    case 'scrape-text':
      await scrapeText(step, context, page, browser, logger);
      return {};
    case 'scrape-attribute':
      await scrapeAttribute(step, context, page, browser, logger);
      return {};
    case 'scrape-all':
      await scrapeAll(step, context, page, browser, logger);
      return {};
    case 'element-exists':
      await elementExists(step, context, page, browser, logger);
      return {};

    case 'store-value':
      storeValue(step, context, page, browser, logger);
      return {};
    case 'log':
      logMessage(step, context, page, browser, logger);
      return {};

    case 'save-to-file':
      await saveToFile(step, context, page, browser, logger);
      return {};
    case 'screenshot':
      await screenshot(step, context, page, browser, logger);
      return {};

    case 'loop':
      await loopAction(step, context, page, browser, logger, executeStepsFn);
      return {};
    case 'if':
      await ifAction(step, context, page, browser, logger, executeStepsFn);
      return {};
    case 'if-else':
      await ifElseAction(step, context, page, browser, logger, executeStepsFn);
      return {};
    case 'break':
      await breakAction(step, context, page, browser, logger);
      return {};

    case 'assert-text':
      return runAssertion(assertText, step, context, page, browser, logger);
    case 'assert-visible':
      return runAssertion(assertVisible, step, context, page, browser, logger);
    case 'assert-not-exists':
      return runAssertion(assertNotExists, step, context, page, browser, logger);
    case 'assert-url':
      return runAssertion(assertUrl, step, context, page, browser, logger);
    case 'assert-value':
      return runAssertion(assertValue, step, context, page, browser, logger);
    case 'assert-count':
      return runAssertion(assertCount, step, context, page, browser, logger);
    case 'assert-equals':
      return runAssertion(assertEquals, step, context, page, browser, logger);

    case 'save-storage-state':
      await saveStorageState(step, context, page, browser, logger);
      return {};

    case 'add-cookies':
      await addCookies(step, context, page, browser, logger);
      return {};

    case 'generate-value':
      generateValue(step, context, page, browser, logger);
      return {};

    case 'use':
      await useAction(step, context, page, browser, logger, config, executeStepsFn);
      return {};

    default: {
      const exhaustive: never = step.action;
      throw new Error(`Unknown action: ${String(exhaustive)}`);
    }
  }
}
