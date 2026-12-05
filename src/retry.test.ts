import { describe, it, expect, vi, afterEach } from 'vitest';
import { validateDefaultTimeout, validateRetry, withRetry } from './retry';
import { Logger } from './logger';
import type { Step } from './index';

afterEach(() => {
  vi.useRealTimers();
});

const step = (retry?: Step['retry']): Step => ({ action: 'click', label: 'save', retry });

/** Rejects with `failure 1..n`, then resolves. */
function failing(times: number) {
  let calls = 0;
  return vi.fn(() => {
    calls += 1;
    return calls <= times ? Promise.reject(new Error(`failure ${calls}`)) : Promise.resolve('done');
  });
}

describe('withRetry', () => {
  it('does not repeat a success', async () => {
    const action = failing(0);
    await expect(withRetry(step({ times: 3 }), new Logger(), action)).resolves.toBe('done');
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('allows `times` retries after the first attempt, and logs each', async () => {
    vi.mocked(console.warn).mockClear();
    const action = failing(2);

    await expect(withRetry(step({ times: 2 }), new Logger(), action)).resolves.toBe('done');

    expect(action).toHaveBeenCalledTimes(3);
    expect(console.warn).toHaveBeenCalledTimes(2);
    expect(console.warn).toHaveBeenNthCalledWith(
      1,
      '[waf] WARN  Retry 1 of 2 for "save" (up to 3 attempts in total) after: failure 1',
    );
  });

  it('throws the last error once exhausted', async () => {
    const action = failing(9);
    await expect(withRetry(step({ times: 2 }), new Logger(), action)).rejects.toThrow('failure 3');
    expect(action).toHaveBeenCalledTimes(3);
  });

  it.each([step({ times: 0 }), step()])('makes one attempt for %j', async (single) => {
    const action = failing(9);
    await expect(withRetry(single, new Logger(), action)).rejects.toThrow('failure 1');
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('waits delayMs between attempts', async () => {
    vi.useFakeTimers();
    const action = failing(1);
    const done = withRetry(step({ times: 1, delayMs: 500 }), new Logger(), action);

    await vi.advanceTimersByTimeAsync(499);
    expect(action).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);

    await expect(done).resolves.toBe('done');
    expect(action).toHaveBeenCalledTimes(2);
  });
});

describe('validateRetry', () => {
  const one = (fields: Record<string, unknown>) => ({
    steps: [{ action: 'click', retry: { times: 1 }, ...fields }],
  });

  it.each(['click', 'wait-for-selector', 'wait-for-navigation', 'wait-for-timeout'])(
    'accepts retry on %s',
    (action) => {
      expect(() => validateRetry(one({ action, retry: { times: 2, delayMs: 0 } }))).not.toThrow();
    },
  );

  it.each([
    'browser-open',
    'browser-close',
    'navigate',
    'reload',
    'go-back',
    'type',
    'clear',
    'press-key',
    'select-option',
    'hover',
    'scroll',
    'scrape-text',
    'store-value',
    'loop',
    'if',
    'use',
    'break',
    'assert-text',
    'assert-visible',
    'assert-count',
    'save-storage-state',
  ])('rejects retry on %s', (action) => {
    expect(() => validateRetry(one({ action }))).toThrow('retry is only allowed on');
  });

  it('rejects retry with waitForResponse', () => {
    expect(() => validateRetry(one({ waitForResponse: { url: 'x' } }))).toThrow(
      'cannot be combined with waitForResponse',
    );
  });

  it.each([{}, null, 2, true, { times: 0 }, { times: -1 }, { times: 1.5 }, { times: '2' }])(
    'rejects retry: %j',
    (retry) => {
      expect(() => validateRetry(one({ retry }))).toThrow('retry.times must be a positive integer');
    },
  );

  it.each([-1, '500', null, NaN])('rejects delayMs: %j', (delayMs) => {
    expect(() => validateRetry(one({ retry: { times: 1, delayMs } }))).toThrow('retry.delayMs');
  });

  it.each([
    [{ times: 1, delay: 500 }, 'unknown retry key(s): delay'],
    [{ time: 1, delayMS: 5 }, 'unknown retry key(s): time, delayMS'],
  ])('rejects mistyped keys in %j', (retry, message) => {
    expect(() => validateRetry(one({ retry }))).toThrow(message);
  });

  it('reports every nested problem with its path', () => {
    const bad = { action: 'type', retry: { times: 1 } };
    const config = {
      steps: [{ action: 'if-else', steps: [bad], elseSteps: [null, bad] }],
      finally: [{ action: 'loop', steps: [bad] }],
    };

    expect(() => validateRetry(config)).toThrow(
      /steps\[0\]\.steps\[0\]: .*; steps\[0\]\.elseSteps\[1\]: .*; finally\[0\]\.steps\[0\]: /,
    );
  });

  it('tolerates missing or malformed step lists', () => {
    expect(() => validateRetry({ steps: 'x', finally: [null, 7, ['a']] })).not.toThrow();
  });
});

describe('validateDefaultTimeout', () => {
  it.each([undefined, 0, 5000])('accepts %s', (value) => {
    expect(() => validateDefaultTimeout(value)).not.toThrow();
  });

  it.each(['5000', null, true, {}, -1, NaN])('rejects %j', (value) => {
    expect(() => validateDefaultTimeout(value)).toThrow('must be a number of milliseconds');
  });
});
