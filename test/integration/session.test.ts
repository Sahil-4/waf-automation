import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { saveStorageState } from '../../src/actions/session';
import { browserOpen, type BrowserHandle } from '../../src/actions/browser';
import { RuntimeContext } from '../../src/context';
import { Logger } from '../../src/logger';
import type { WafConfig } from '../../src/index';

const config: WafConfig = { name: 't', browser: { headless: true }, steps: [] };
const cookie = { name: 'waf-session', value: 'distinctive-value', url: 'http://waf.test' };

let browser: Browser;
let page: Page;
let tmpDir: string;
let handle: BrowserHandle | undefined;

beforeAll(async () => {
  browser = await chromium.launch();
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'waf-storage-'));
});

afterAll(async () => {
  await browser.close();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

beforeEach(async () => {
  page = await browser.newPage();
});

afterEach(async () => {
  await page.close();
  await handle?.browser.close();
  handle = undefined;
});

function save(filePath: string): Promise<void> {
  return saveStorageState(
    { action: 'save-storage-state', argument: filePath },
    new RuntimeContext(config, new Logger()),
    page,
    browser,
    new Logger(),
  );
}

function open(storageState: string): Promise<BrowserHandle> {
  return browserOpen(
    { action: 'browser-open' },
    new RuntimeContext(config, new Logger()),
    null,
    null,
    new Logger(),
    { ...config, browser: { headless: true, storageState } },
  );
}

describe('save-storage-state', () => {
  it('writes a Playwright storage state file, creating parent directories', async () => {
    const filePath = path.join(tmpDir, 'nested', 'state.json');
    await save(filePath);

    const state: unknown = JSON.parse(await fs.readFile(filePath, 'utf-8'));
    expect(state).toEqual({ cookies: [], origins: [] });
  });
});

describe('browser.storageState', () => {
  it('starts a later run with the cookies a previous run saved', async () => {
    const filePath = path.join(tmpDir, 'session.json');
    await page.context().addCookies([cookie]);
    await save(filePath);

    handle = await open(filePath);

    expect(await handle.page.context().cookies()).toEqual([
      expect.objectContaining({ name: cookie.name, value: cookie.value }),
    ]);
  });

  it('opens a clean browser when the file does not exist yet', async () => {
    handle = await open(path.join(tmpDir, 'never-created.json'));

    expect(await handle.page.context().cookies()).toEqual([]);
  });
});
