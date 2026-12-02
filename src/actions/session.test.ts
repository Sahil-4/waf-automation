import { describe, it, expect, vi } from 'vitest';
import type { Browser, Page } from 'playwright';
import { addCookies } from './session';
import { RuntimeContext } from '../context';
import { Logger } from '../logger';
import type { Step } from '../index';

function setup() {
  const addCookiesSpy = vi.fn().mockResolvedValue(undefined);
  const context = vi.fn(() => ({ addCookies: addCookiesSpy }));
  const page = { context } as unknown as Page;
  const logger = new Logger();
  const runtime = new RuntimeContext({ name: 't', browser: { headless: true }, steps: [] }, logger);
  const run = (step: Partial<Step>) =>
    addCookies(
      { action: 'add-cookies', ...step },
      runtime,
      page,
      null as unknown as Browser,
      logger,
    );
  return { run, addCookiesSpy, context };
}

describe('add-cookies', () => {
  it.each([undefined, null, 'a=b', {}, []])(
    'throws before touching the page when cookies is %j',
    async (cookies) => {
      const { run, context } = setup();

      await expect(run({ cookies: cookies as Step['cookies'] })).rejects.toThrow(
        'add-cookies requires "cookies" to be a non-empty array',
      );
      expect(context).not.toHaveBeenCalled();
    },
  );

  it('passes exactly the given cookies to the page context', async () => {
    const { run, addCookiesSpy } = setup();
    const cookies = [
      { name: 'a', value: '1', domain: 'app.test', path: '/' },
      { name: 'b', value: '2', url: 'https://app.test', httpOnly: true, sameSite: 'Lax' as const },
    ];

    await run({ cookies });

    expect(addCookiesSpy).toHaveBeenCalledWith(cookies);
  });

  it('logs how many cookies, never their values', async () => {
    const { run } = setup();
    vi.mocked(console.log).mockClear();

    await run({ cookies: [{ name: 'sid', value: 's3cret-value', url: 'https://app.test' }] });

    expect(console.log).toHaveBeenCalledWith('[waf] INFO  Adding 1 cookie(s)');
    expect(vi.mocked(console.log).mock.calls.flat().join('\n')).not.toContain('s3cret-value');
  });

  it('lets a rejection from Playwright through', async () => {
    const { run, addCookiesSpy } = setup();
    addCookiesSpy.mockRejectedValueOnce(
      new Error('Cookie should have a url or a domain/path pair'),
    );

    await expect(run({ cookies: [{ name: 'a', value: '1' }] })).rejects.toThrow('url or a domain');
  });
});
