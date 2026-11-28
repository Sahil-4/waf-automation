import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { readFileSync } from 'fs';
import path from 'path';
import { dispatch } from '../../src/actions/index';
import { RuntimeContext } from '../../src/context';
import { Logger } from '../../src/logger';
import type { Step, WafConfig } from '../../src/index';

// fetch() is blocked on file:// pages, so the fixture is served from a fake, routed origin
const origin = 'http://waf.test';
const pageUrl = `${origin}/response-page.html`;
const apiUrl = `${origin}/api/items`;
const html = readFileSync(path.resolve(__dirname, '../fixtures/response-page.html'), 'utf8');
const config: WafConfig = { name: 't', browser: { headless: true }, steps: [] };

let browser: Browser;
let page: Page;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser.close();
});

beforeEach(async () => {
  page = await browser.newPage();
  // catch-all first: later routes take priority, and nothing may reach the real network
  await page.route(`${origin}/**`, (route) => route.abort());
  await page.route(pageUrl, (route) => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto(pageUrl);
});

afterEach(async () => {
  await page.close();
});

async function respond(status: number, body: string): Promise<void> {
  await page.route(apiUrl, (route) => route.fulfill({ status, body }));
}

const triggers: [string, Step][] = [
  ['click', { action: 'click', selector: '#create-button' }],
  ['press-key', { action: 'press-key', argument: 'Enter' }],
];

describe.each(triggers)('%s with waitForResponse', (_name, base) => {
  const spec = { url: '**/api/items', method: 'POST', status: 201, store: 'created' };

  async function run(
    extra: Partial<Step>,
    logger = new Logger(),
    context = new RuntimeContext(config, logger),
  ): Promise<RuntimeContext> {
    await page.focus('#key-fetch-input');
    await dispatch({ ...base, ...extra }, context, page, browser, logger, config, () =>
      Promise.resolve(),
    );
    return context;
  }

  it('stores status, url and the JSON body of a matching response', async () => {
    await respond(201, '{"data":{"id":7}}');
    const context = await run({ waitForResponse: spec });

    expect(context.get('created')).toEqual({
      status: 201,
      url: apiUrl,
      body: { data: { id: 7 } },
    });
    expect(context.interpolate('{{ctx.created.body.data.id}}')).toBe('7');
  });

  it('fails on a status mismatch', async () => {
    await respond(500, '{}');

    await expect(run({ waitForResponse: spec })).rejects.toThrow(
      `waitForResponse: expected status 201 from "${apiUrl}", got 500`,
    );
  });

  it('still stores the response when the status does not match', async () => {
    await respond(500, '{"error":"boom"}');
    const context = new RuntimeContext(config, new Logger());

    await expect(run({ waitForResponse: spec }, new Logger(), context)).rejects.toThrow('got 500');
    expect(context.get('created')).toEqual({
      status: 500,
      url: apiUrl,
      body: { error: 'boom' },
    });
  });

  it('fails when no matching response arrives in time', async () => {
    await expect(run({ waitForResponse: spec, timeout: 300 })).rejects.toThrow(
      'waitForResponse: no response matching url "**/api/items" method POST within 300ms',
    );
  });

  it('stores a null body and warns when the body is not JSON', async () => {
    await respond(201, 'not json');
    const logger = new Logger();
    const warn = vi.spyOn(logger, 'warn');
    const context = await run({ waitForResponse: spec }, logger);

    expect(context.get('created')).toEqual({ status: 201, url: apiUrl, body: null });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('is not JSON'));
  });

  it('does not wait for any response when waitForResponse is absent', async () => {
    const waitSpy = vi.spyOn(page, 'waitForResponse');
    const context = await run({});

    expect(waitSpy).not.toHaveBeenCalled();
    expect(context.all()).toEqual({});
  });
});
