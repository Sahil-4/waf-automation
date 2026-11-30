import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { chromium } from 'playwright';
import { execFileSync } from 'child_process';
import fs from 'fs/promises';
import { createServer, type Server } from 'https';
import type { AddressInfo } from 'net';
import os from 'os';
import path from 'path';
import { run } from '../../src/index';
import type { RunResult, Step, WafConfig } from '../../src/index';

let tmpDir: string;
let server: Server;
let secureUrl: string;

beforeAll(async () => {
  // generated per run, so no private key lives in the repo
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'waf-tls-'));
  const keyPath = path.join(tmpDir, 'key.pem');
  const certPath = path.join(tmpDir, 'cert.pem');
  execFileSync(
    'openssl',
    [
      ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1'],
      ...['-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'],
      ...['-keyout', keyPath, '-out', certPath],
    ],
    { stdio: 'ignore' },
  );
  server = createServer(
    { key: await fs.readFile(keyPath), cert: await fs.readFile(certPath) },
    (_request, response) => {
      response.setHeader('content-type', 'text/html');
      response.end('<h1>secure page</h1>');
    },
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  secureUrl = `https://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await fs.rm(tmpDir, { recursive: true, force: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const readHeading: Step = { action: 'scrape-text', selector: 'h1', target: 'heading' };

function runWith(browser: Partial<WafConfig['browser']>, steps: Step[]): Promise<RunResult> {
  return run({
    config: {
      name: 'browser-options',
      browser: { headless: true, ...browser },
      steps,
      finally: [{ action: 'browser-close' }],
    },
  });
}

describe('browser.ignoreHTTPSErrors', () => {
  const open = (): Step[] => [{ action: 'browser-open', argument: secureUrl }, readHeading];

  it.each([undefined, false])('rejects a self-signed certificate when %s', async (value) => {
    const result = await runWith({ ignoreHTTPSErrors: value }, open());

    expect(result.status).toBe('failed');
    expect(result.log[0].error).toContain('ERR_CERT_AUTHORITY_INVALID');
  });

  it('loads the page when true', async () => {
    const result = await runWith({ ignoreHTTPSErrors: true }, open());

    expect(result.status).toBe('success');
    expect(result.context['heading']).toBe('secure page');
  });
});

describe('browser.baseUrl', () => {
  const origin = 'http://waf.test';

  // run() launches its own browser, so the fake origin is routed there
  function routeOrigin(): void {
    const launch = chromium.launch.bind(chromium);
    vi.spyOn(chromium, 'launch').mockImplementation(async (options) => {
      const browser = await launch(options);
      const newContext = browser.newContext.bind(browser);
      browser.newContext = async (contextOptions) => {
        const context = await newContext(contextOptions);
        await context.route(`${origin}/**`, (route) =>
          route.fulfill({
            contentType: 'text/html',
            body: `<h1>${new URL(route.request().url()).pathname}</h1>`,
          }),
        );
        return context;
      };
      return browser;
    });
  }

  it('resolves relative paths for browser-open and navigate', async () => {
    routeOrigin();

    const result = await runWith({ baseUrl: origin }, [
      { action: 'browser-open', argument: '/first.html' },
      { ...readHeading, target: 'first' },
      { action: 'navigate', argument: '/second.html' },
      { ...readHeading, target: 'second' },
    ]);

    expect(result.status).toBe('success');
    expect(result.context).toMatchObject({ first: '/first.html', second: '/second.html' });
  });

  it('leaves an absolute URL unaffected', async () => {
    routeOrigin();

    const result = await runWith({ baseUrl: 'http://unused.test' }, [
      { action: 'browser-open' },
      { action: 'navigate', argument: `${origin}/absolute.html` },
      readHeading,
    ]);

    expect(result.status).toBe('success');
    expect(result.context['heading']).toBe('/absolute.html');
  });

  it('cannot open a relative path without it', async () => {
    const result = await runWith({}, [{ action: 'browser-open', argument: '/first.html' }]);

    expect(result.status).toBe('failed');
    expect(result.log[0].error).toContain('invalid URL');
  });
});
