import { describe, it, expect, vi } from 'vitest';
import type { Page } from 'playwright';
import {
  classifyStatus,
  parseThreshold,
  validateNetwork,
  waitForPendingRequests,
  watchNetwork,
} from './network';
import { RuntimeContext } from './context';
import { Logger } from './logger';

const makeContext = (): RuntimeContext =>
  new RuntimeContext({ name: 't', browser: { headless: true }, steps: [] }, new Logger());

describe('parseThreshold', () => {
  it.each([
    ['>=500', [500, 503], [499]],
    ['<=299', [200, 299], [300]],
    ['>400', [401], [400]],
    ['<400', [399], [400]],
    ['==404', [404], [405]],
    ['404', [404], [403, 405]],
    [' >= 500 ', [500], [499]],
  ])('%s', (spec, matching, other) => {
    const test = parseThreshold(spec);
    expect(matching.every(test)).toBe(true);
    expect(other.some(test)).toBe(false);
  });

  it('accepts a number, as YAML gives it', () => {
    expect(parseThreshold(404 as unknown as string)(404)).toBe(true);
  });

  it.each(['', '5xx', '>=', '=500', '!=500', '50', '5000', '>=500 or 404', null])(
    'rejects %j',
    (spec) => {
      expect(() => parseThreshold(spec as string)).toThrow('Invalid network threshold');
    },
  );
});

describe('classifyStatus', () => {
  const network = { failOn: '>=500', warnOn: '>=400' };

  it.each([
    [503, 'fail'],
    [404, 'warn'],
    [200, undefined],
  ])('%i → %s', (status, severity) => {
    expect(classifyStatus(status, network)).toBe(severity);
  });

  it('records nothing without a config', () => {
    expect(classifyStatus(500, undefined)).toBeUndefined();
  });
});

describe('validateNetwork', () => {
  it.each([undefined, {}, { failOn: '>=500', ignore: ['**/*.png', 'regex:/health$'] }])(
    'accepts %j',
    (network) => {
      expect(() => validateNetwork(network)).not.toThrow();
    },
  );

  it.each([
    [null, 'must be an object'],
    ['>=500', 'must be an object'],
    [{ failon: '>=500' }, 'Unknown network key(s): failon'],
    [{ failOn: '>=500', warn: 1, toString: 2 }, 'Unknown network key(s): warn, toString'],
    [{ warnOn: 'bad' }, 'Invalid network threshold'],
    [{ ignore: '**/*.png' }, 'must be a list'],
    [{ ignore: [1] }, 'must be a list'],
    [{ ignore: ['regex:('] }, 'Invalid regular expression'],
  ])('rejects %j', (network, message) => {
    expect(() => validateNetwork(network)).toThrow(message);
  });
});

describe('watching a page', () => {
  function fakePage() {
    const listeners = new Map<string, (arg?: unknown) => void>();
    const on = vi.fn((event: string, listener: (arg?: unknown) => void) => {
      listeners.set(event, listener);
    });
    const emit = (event: string, arg?: unknown): void => listeners.get(event)?.(arg);
    return { page: { on } as unknown as Page, on, emit };
  }
  const request = (url: string) => ({ url: () => url, method: () => 'GET' });
  const response = (url: string, status: number) => ({
    url: () => url,
    status: () => status,
    request: () => request(url),
  });

  it('attaches nothing without failOn or warnOn', () => {
    const { page, on } = fakePage();
    watchNetwork(page, undefined, makeContext());
    watchNetwork(page, { ignore: ['**'] }, makeContext());
    expect(on).not.toHaveBeenCalled();
  });

  it('records only out-of-range responses that are not ignored', () => {
    const { page, emit } = fakePage();
    const context = makeContext();
    watchNetwork(page, { failOn: '>=500', ignore: ['**/skip'] }, context);

    emit('response', response('http://a/ok', 200));
    emit('response', response('http://a/skip', 500));
    emit('response', response('http://a/bad', 500));

    expect(context.tagPendingNetworkEvents(0, 's')).toEqual([
      expect.objectContaining({ url: 'http://a/bad', method: 'GET', severity: 'fail' }),
    ]);
  });

  it.each(['requestfinished', 'requestfailed', 'close'])(
    'waits for an unfinished request until %s',
    async (event) => {
      const { page, emit } = fakePage();
      const context = makeContext();
      watchNetwork(page, { failOn: '>=500' }, context);
      const pending = request('http://a/slow');
      emit('request', pending);
      setTimeout(() => emit(event, pending), 60);

      const start = Date.now();
      await waitForPendingRequests(context, 5000);

      expect(Date.now() - start).toBeGreaterThanOrEqual(50);
      expect(Date.now() - start).toBeLessThan(2000);
    },
  );

  it('gives up after the timeout, and does not wait for ignored URLs', async () => {
    const { page, emit } = fakePage();
    const context = makeContext();
    watchNetwork(page, { failOn: '>=500', ignore: ['**/poll'] }, context);

    emit('request', request('http://a/poll'));
    let start = Date.now();
    await waitForPendingRequests(context, 5000);
    expect(Date.now() - start).toBeLessThan(1000);

    emit('request', request('http://a/never'));
    start = Date.now();
    await waitForPendingRequests(context, 80);
    expect(Date.now() - start).toBeGreaterThanOrEqual(70);
  });
});
