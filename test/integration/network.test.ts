import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { chromium, type Route } from 'playwright';
import { readFileSync } from 'fs';
import path from 'path';
import { run } from '../../src/index';
import type { RunResult, Step, WafConfig } from '../../src/index';

// same fake, routed origin as response.test.ts; run() launches its own browser, so route there
const origin = 'http://waf.test';
const pageUrl = `${origin}/response-page.html`;
const loadingUrl = `${origin}/loading.html`;
const apiUrl = `${origin}/api/items`;
const html = readFileSync(path.resolve(__dirname, '../fixtures/response-page.html'), 'utf8');
const loadingHtml = "<script>fetch('/api/items')</script>";

let apiStatus: number;

async function serve(route: Route): Promise<void> {
  const url = route.request().url();
  if (url === pageUrl || url === loadingUrl) {
    await route.fulfill({ contentType: 'text/html', body: url === pageUrl ? html : loadingHtml });
  } else if (url === apiUrl) {
    // late enough that a click has already returned
    await new Promise((resolve) => setTimeout(resolve, 50));
    await route.fulfill({ status: apiStatus, body: '{}' }).catch(() => {});
  } else {
    await route.abort();
  }
}

beforeEach(() => {
  apiStatus = 500;
  const launch = chromium.launch.bind(chromium);
  vi.spyOn(chromium, 'launch').mockImplementation(async (options) => {
    const browser = await launch(options);
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async (contextOptions) => {
      const context = await newContext(contextOptions);
      await context.route(`${origin}/**`, serve);
      return context;
    };
    return browser;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const create: Step = { action: 'click', label: 'create', selector: '#create-button' };
const close: Step = { action: 'browser-close', label: 'close' };

function runWith(network: WafConfig['network'], steps: Step[], url = pageUrl): Promise<RunResult> {
  return run({
    config: {
      name: 'network',
      browser: { headless: true },
      network,
      steps: [{ action: 'browser-open', argument: url }, ...steps],
    },
  });
}

const failOn = { failOn: '>=500', warnOn: '>=400' };

describe('network watch', () => {
  it('fails a run for a 500 on page load, with no assertion written', async () => {
    const result = await runWith(failOn, [close], loadingUrl);

    expect(result.status).toBe('failed');
    expect(result.log[0]).toMatchObject({
      action: 'browser-open',
      status: 'failed',
      error: `network: GET ${apiUrl} returned 500`,
    });
    expect(result.networkEvents).toEqual([
      expect.objectContaining({ url: apiUrl, status: 500, severity: 'fail' }),
    ]);
  });

  // regression: the click returns before the response, and closing would drop it
  it('catches a 500 arriving after the last click, before browser-close', async () => {
    const result = await runWith(failOn, [create, close]);

    expect(result.status).toBe('failed');
    expect(result.failedStep).toEqual(close);
    expect(result.networkEvents).toEqual([
      expect.objectContaining({ method: 'POST', status: 500, stepLabel: 'close' }),
    ]);
  });

  it('catches it when the final click is the very last step', async () => {
    const result = await runWith(failOn, [create]);

    expect(result).toMatchObject({ status: 'failed', failedStep: null });
    expect(result.networkEvents).toEqual([
      expect.objectContaining({ status: 500, stepLabel: 'create' }),
    ]);
  });

  it('records nothing for an ignored URL', async () => {
    const result = await runWith({ ...failOn, ignore: ['**/api/**'] }, [create, close]);

    expect(result).toMatchObject({ status: 'success', networkEvents: [] });
  });

  it('only warns for a warnOn match', async () => {
    apiStatus = 404;
    const result = await runWith(failOn, [create, close]);

    expect(result.status).toBe('success');
    expect(result.networkEvents).toEqual([
      expect.objectContaining({ status: 404, severity: 'warn' }),
    ]);
  });
});
