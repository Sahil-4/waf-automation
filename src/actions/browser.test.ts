import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { chromium, firefox, webkit } from 'playwright';
import type { Page } from 'playwright';
import { browserOpen, browserClose } from './browser';
import { RuntimeContext } from '../context';
import { Logger } from '../logger';
import type { Step, WafConfig } from '../index';

vi.mock('playwright', () => {
  const mockPage = { goto: vi.fn().mockResolvedValue(undefined), on: vi.fn() };
  const mockContext = { newPage: vi.fn().mockResolvedValue(mockPage) };
  const mockBrowser = {
    newContext: vi.fn().mockResolvedValue(mockContext),
    close: vi.fn().mockResolvedValue(undefined),
  };
  return {
    chromium: { launch: vi.fn().mockResolvedValue(mockBrowser) },
    firefox: { launch: vi.fn().mockResolvedValue(mockBrowser) },
    webkit: { launch: vi.fn().mockResolvedValue(mockBrowser) },
  };
});

function makeConfig(overrides: Partial<WafConfig['browser']> = {}): WafConfig {
  return {
    name: 't',
    browser: { headless: true, ...overrides },
    steps: [],
  };
}

function makeContext(): RuntimeContext {
  return new RuntimeContext(makeConfig(), new Logger());
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('browserOpen — engine selection', () => {
  it('defaults to chromium when engine is unset', async () => {
    await browserOpen(
      { action: 'browser-open' },
      makeContext(),
      null,
      null,
      new Logger(),
      makeConfig(),
    );
    expect(chromium.launch).toHaveBeenCalledTimes(1);
    expect(firefox.launch).not.toHaveBeenCalled();
    expect(webkit.launch).not.toHaveBeenCalled();
  });

  it('uses firefox when engine is "firefox"', async () => {
    await browserOpen(
      { action: 'browser-open' },
      makeContext(),
      null,
      null,
      new Logger(),
      makeConfig({ engine: 'firefox' }),
    );
    expect(firefox.launch).toHaveBeenCalledTimes(1);
    expect(chromium.launch).not.toHaveBeenCalled();
  });

  it('uses webkit when engine is "webkit"', async () => {
    await browserOpen(
      { action: 'browser-open' },
      makeContext(),
      null,
      null,
      new Logger(),
      makeConfig({ engine: 'webkit' }),
    );
    expect(webkit.launch).toHaveBeenCalledTimes(1);
    expect(chromium.launch).not.toHaveBeenCalled();
  });
});

describe('browserOpen — launch options', () => {
  it('passes headless through to launch()', async () => {
    await browserOpen(
      { action: 'browser-open' },
      makeContext(),
      null,
      null,
      new Logger(),
      makeConfig({ headless: false }),
    );
    expect(chromium.launch).toHaveBeenCalledWith(expect.objectContaining({ headless: false }));
  });

  it('includes viewport in newContext options only when provided', async () => {
    const browser = await chromium.launch();
    await browserOpen(
      { action: 'browser-open' },
      makeContext(),
      null,
      null,
      new Logger(),
      makeConfig({ viewport: { width: 800, height: 600 } }),
    );
    expect(browser.newContext).toHaveBeenCalledWith(
      expect.objectContaining({ viewport: { width: 800, height: 600 } }),
    );
  });

  it('omits viewport from newContext options when not provided', async () => {
    const browser = await chromium.launch();
    await browserOpen(
      { action: 'browser-open' },
      makeContext(),
      null,
      null,
      new Logger(),
      makeConfig(),
    );
    const callArgs = vi.mocked(browser.newContext).mock.calls.at(-1)?.[0];
    expect(callArgs).not.toHaveProperty('viewport');
  });

  it('includes userAgent in newContext options only when provided', async () => {
    const browser = await chromium.launch();
    await browserOpen(
      { action: 'browser-open' },
      makeContext(),
      null,
      null,
      new Logger(),
      makeConfig({ userAgent: 'test-agent' }),
    );
    expect(browser.newContext).toHaveBeenCalledWith(
      expect.objectContaining({ userAgent: 'test-agent' }),
    );
  });

  it('omits userAgent from newContext options when not provided', async () => {
    const browser = await chromium.launch();
    await browserOpen(
      { action: 'browser-open' },
      makeContext(),
      null,
      null,
      new Logger(),
      makeConfig(),
    );
    const callArgs = vi.mocked(browser.newContext).mock.calls.at(-1)?.[0];
    expect(callArgs).not.toHaveProperty('userAgent');
  });

  it.each([
    [{ baseUrl: 'http://app.test' }, { baseURL: 'http://app.test' }],
    [{ ignoreHTTPSErrors: true }, { ignoreHTTPSErrors: true }],
    [{ ignoreHTTPSErrors: false }, { ignoreHTTPSErrors: false }],
  ])('passes %o to newContext', async (browserConfig, expected) => {
    const browser = await chromium.launch();
    await browserOpen(
      { action: 'browser-open' },
      makeContext(),
      null,
      null,
      new Logger(),
      makeConfig(browserConfig),
    );
    expect(browser.newContext).toHaveBeenLastCalledWith(expect.objectContaining(expected));
  });

  it('omits baseURL and ignoreHTTPSErrors when not provided', async () => {
    const browser = await chromium.launch();
    await browserOpen(
      { action: 'browser-open' },
      makeContext(),
      null,
      null,
      new Logger(),
      makeConfig(),
    );
    const callArgs = vi.mocked(browser.newContext).mock.calls.at(-1)?.[0];
    expect(callArgs).not.toHaveProperty('baseURL');
    expect(callArgs).not.toHaveProperty('ignoreHTTPSErrors');
  });
});

describe('browserOpen — initial navigation', () => {
  it('navigates to step.argument when provided', async () => {
    const browser = await chromium.launch();
    const context = await browser.newContext();
    const page = await context.newPage();

    const step: Step = { action: 'browser-open', argument: 'https://example.com' };
    await browserOpen(step, makeContext(), null, null, new Logger(), makeConfig());

    expect(page.goto).toHaveBeenCalledWith('https://example.com', { waitUntil: 'networkidle' });
  });

  it('does not navigate when no argument is provided', async () => {
    const browser = await chromium.launch();
    const context = await browser.newContext();
    const page = await context.newPage();

    await browserOpen(
      { action: 'browser-open' },
      makeContext(),
      null,
      null,
      new Logger(),
      makeConfig(),
    );

    expect(page.goto).not.toHaveBeenCalled();
  });

  it('returns the browser and page handle', async () => {
    const handle = await browserOpen(
      { action: 'browser-open' },
      makeContext(),
      null,
      null,
      new Logger(),
      makeConfig(),
    );
    expect(handle).toHaveProperty('browser');
    expect(handle).toHaveProperty('page');
  });
});

describe('browserOpen — storage state', () => {
  let tmpDir: string;
  let existing: string;

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'waf-storage-'));
    existing = path.join(tmpDir, 'state.json');
    await fs.writeFile(existing, '{"cookies":[],"origins":[]}', 'utf-8');
  });

  afterAll(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  function open(overrides: Partial<WafConfig['browser']>, logger = new Logger()) {
    return browserOpen(
      { action: 'browser-open' },
      makeContext(),
      null,
      null,
      logger,
      makeConfig(overrides),
    );
  }

  async function contextOptions() {
    const browser = await chromium.launch();
    return vi.mocked(browser.newContext).mock.calls.at(-1)?.[0];
  }

  it('passes the resolved path to newContext when the file exists', async () => {
    await open({ storageState: path.relative(process.cwd(), existing) });
    expect(await contextOptions()).toHaveProperty('storageState', existing);
  });

  it('omits storageState and logs when the file does not exist', async () => {
    const logger = new Logger();
    const info = vi.spyOn(logger, 'info');
    await open({ storageState: path.join(tmpDir, 'missing.json') }, logger);

    expect(await contextOptions()).not.toHaveProperty('storageState');
    expect(info).toHaveBeenCalledWith(expect.stringContaining('No storage state'));
  });

  it('omits storageState when the key is absent', async () => {
    await open({});
    expect(await contextOptions()).not.toHaveProperty('storageState');
  });

  it('closes the browser and rethrows the original error when newContext fails', async () => {
    const browser = await chromium.launch();
    const failure = new Error('bad state file');
    vi.mocked(browser.newContext).mockRejectedValueOnce(failure);

    await expect(open({ storageState: existing })).rejects.toBe(failure);
    expect(browser.close).toHaveBeenCalledTimes(1);
  });

  it('keeps the original error when closing the browser also fails', async () => {
    const browser = await chromium.launch();
    const failure = new Error('bad state file');
    vi.mocked(browser.newContext).mockRejectedValueOnce(failure);
    vi.mocked(browser.close).mockRejectedValueOnce(new Error('close failed'));

    await expect(open({})).rejects.toBe(failure);
  });
});

describe('browserClose', () => {
  it('closes the browser', async () => {
    const browser = await chromium.launch();
    await browserClose(
      { action: 'browser-close' },
      makeContext(),
      null as unknown as Page,
      browser,
      new Logger(),
    );
    expect(browser.close).toHaveBeenCalledTimes(1);
  });
});
