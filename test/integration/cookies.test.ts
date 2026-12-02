import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { run } from '../../src/index';
import type { RunResult, Step } from '../../src/index';

// The server records the Cookie header of every page request, so a test sees what really arrived.
let server: Server;
let origin: string;
let received: Record<string, string | undefined>;

beforeAll(async () => {
  server = createServer((request, response) => {
    if (request.url === '/favicon.ico') {
      response.writeHead(404).end();
      return;
    }
    received[request.url ?? ''] = request.headers.cookie;
    response.setHeader('content-type', 'text/html');
    response.end('<p id="seen"></p><script>seen.textContent = document.cookie || "none"</script>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  received = {};
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function runSteps(steps: Step[]): Promise<RunResult> {
  return run({
    config: {
      name: 'cookies',
      browser: { headless: true },
      steps,
      finally: [{ action: 'browser-close' }],
    },
  });
}

const cookie = { domain: '127.0.0.1', path: '/' };
const readSeen: Step = { action: 'scrape-text', selector: '#seen', target: 'seen' };

describe('add-cookies', () => {
  it('sends the cookie with the next navigation', async () => {
    const result = await runSteps([
      { action: 'browser-open' },
      { action: 'add-cookies', cookies: [{ name: 'gdpr-consent', value: 'true', ...cookie }] },
      { action: 'navigate', argument: `${origin}/dashboard` },
      readSeen,
    ]);

    expect(result.status).toBe('success');
    expect(received['/dashboard']).toBe('gdpr-consent=true');
    expect(result.context['seen']).toBe('gdpr-consent=true');
  });

  it('resolves a {{env.*}} value, and the run masks it', async () => {
    vi.stubEnv('WAF_COOKIE_VALUE', 'tok-12345');
    const result = await runSteps([
      { action: 'browser-open' },
      {
        action: 'add-cookies',
        cookies: [{ name: 'session', value: '{{env.WAF_COOKIE_VALUE}}', ...cookie }],
      },
      { action: 'navigate', argument: `${origin}/secure` },
      readSeen,
    ]);

    expect(received['/secure']).toBe('session=tok-12345');
    expect(result.context['seen']).toBe('session=***');
    expect(JSON.stringify(result)).not.toContain('tok-12345');
  });

  it('does not affect the page browser-open loads itself, only later navigations', async () => {
    const result = await runSteps([
      { action: 'browser-open', argument: `${origin}/first` },
      { action: 'add-cookies', cookies: [{ name: 'late', value: '1', ...cookie }] },
      { action: 'navigate', argument: `${origin}/second` },
    ]);

    expect(result.status).toBe('success');
    expect(received['/first']).toBeUndefined();
    expect(received['/second']).toBe('late=1');
  });

  it("fails the step with Playwright's message for a cookie with no url or domain", async () => {
    const result = await runSteps([
      { action: 'browser-open' },
      { action: 'add-cookies', cookies: [{ name: 'a', value: 'b' }] },
    ]);

    expect(result.status).toBe('failed');
    expect(result.log[1].error).toContain('url or a domain/path pair');
  });
});
