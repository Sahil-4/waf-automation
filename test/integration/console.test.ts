import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import path from 'path';
import { run } from '../../src/index';
import type { RunResult } from '../../src/index';

const fixtureUrl = 'file://' + path.resolve(__dirname, '../fixtures/console-page.html');

/** Clicks one button, then waits so an asynchronous error has arrived before the next check. */
function click(
  selector: string,
  failOnConsoleError?: boolean,
  url = fixtureUrl,
): Promise<RunResult> {
  return run({
    config: {
      name: 'console',
      browser: { headless: true, failOnConsoleError },
      steps: [
        { action: 'browser-open', argument: url },
        { action: 'click', selector },
        { action: 'wait-for-timeout', argument: '300' },
        { action: 'browser-close' },
      ],
    },
  });
}

const recorded = (result: RunResult): string[] => result.log.flatMap((l) => l.consoleErrors ?? []);

describe.each([
  ['#log-error', 'save failed'],
  ['#throw', 'page error: kaboom'],
])('console capture — %s', (selector, message) => {
  it('fails the step with failOnConsoleError', async () => {
    const result = await click(selector, true);

    expect(result.status).toBe('failed');
    expect(result.log.at(-1)).toMatchObject({
      action: 'click',
      status: 'failed',
      error: `console error(s): ${message}`,
      consoleErrors: [message],
    });
  });

  it.each([undefined, false])('only records it when the flag is %j', async (flag) => {
    const result = await click(selector, flag);

    expect(result.status).toBe('success');
    expect(result.log[1]).toMatchObject({ action: 'click', consoleErrors: [message] });
  });
});

describe('console capture — what does not fail', () => {
  it('ignores console.warn', async () => {
    const result = await click('#warn', true);

    expect(result.status).toBe('success');
    expect(recorded(result)).toEqual([]);
  });
});

// real HTTP: Chromium words an error status and a failed connection differently
describe('console capture — failed resource loads', () => {
  let server: Server;
  let origin: string;
  let refusedUrl: string;

  const listen = (target: Server): Promise<string> =>
    new Promise((resolve) => {
      target.listen(0, '127.0.0.1', () => {
        resolve(`http://127.0.0.1:${(target.address() as AddressInfo).port}`);
      });
    });

  beforeAll(async () => {
    // a port that was just free and is closed again, so connecting to it is refused
    const closed = createServer();
    refusedUrl = `${await listen(closed)}/x.png`;
    await new Promise((resolve) => closed.close(resolve));

    server = createServer((request, response) => {
      if (request.url !== '/') {
        response.writeHead(404);
        response.end();
        return;
      }
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(
        `<link rel="icon" href="data:,">` +
          `<button id="not-found" onclick="new Image().src = '/gone.png'">a</button>` +
          `<button id="refused" onclick="new Image().src = '${refusedUrl}'">b</button>`,
      );
    });
    origin = await listen(server);
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('records an HTTP error status with its URL, without failing', async () => {
    const result = await click('#not-found', true, `${origin}/`);

    expect(result.status).toBe('success');
    expect(recorded(result)).toEqual([
      `Failed to load resource: the server responded with a status of 404 (Not Found) (${origin}/gone.png)`,
    ]);
  });

  it('fails the run for a refused connection', async () => {
    const result = await click('#refused', true, `${origin}/`);

    expect(result.status).toBe('failed');
    expect(recorded(result)).toEqual([
      `Failed to load resource: net::ERR_CONNECTION_REFUSED (${refusedUrl})`,
    ]);
  });

  it('only records a refused connection without the flag', async () => {
    const result = await click('#refused', false, `${origin}/`);

    expect(result.status).toBe('success');
    expect(recorded(result)).toHaveLength(1);
  });
});
