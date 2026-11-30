import { describe, it, expect, vi } from 'vitest';
import path from 'path';
import { run } from '../../src/index';
import type { RunResult, Step, WafConfig } from '../../src/index';

const fixtureUrl = 'file://' + path.resolve(__dirname, '../fixtures/retry-page.html');

function runSteps(steps: Step[], browser: Partial<WafConfig['browser']> = {}): Promise<RunResult> {
  return run({
    config: {
      name: 'retry',
      browser: { headless: true, ...browser },
      steps: [{ action: 'browser-open', argument: fixtureUrl }, ...steps],
      finally: [{ action: 'browser-close' }],
    },
  });
}

// the button appears 1500ms after `arm`: one 1000ms attempt misses it, a second one does not
const arm: Step = { action: 'click', selector: '#arm' };
const lateClick: Step = { action: 'click', selector: '#late', timeout: 1000 };

describe('retry against a real page', () => {
  it('fails a click that is too early without retry', async () => {
    const result = await runSteps([arm, lateClick]);

    expect(result.status).toBe('failed');
  });

  it('passes the same click with one retry', async () => {
    vi.mocked(console.warn).mockClear();
    const result = await runSteps([arm, { ...lateClick, retry: { times: 1 } }]);

    expect(result.status).toBe('success');
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('Retry 1 of 1'));
  });
});

describe('timeouts against a real page', () => {
  it('bounds the click itself, not only the wait for the selector', async () => {
    const result = await runSteps([{ action: 'click', selector: '#disabled', timeout: 500 }]);

    expect(result.log[1]).toMatchObject({ status: 'failed' });
    expect(result.log[1].error).toContain('page.click: Timeout 500ms exceeded');
  });

  it('hands browser.defaultTimeout to a step without its own', async () => {
    const result = await runSteps([{ action: 'click', selector: '#disabled' }], {
      defaultTimeout: 700,
    });

    expect(result.log[1].error).toContain('page.click: Timeout 700ms exceeded');
  });
});
