import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { chromium } from 'playwright';
import path from 'path';
import { run } from '../../src/index';
import type { Step, WafConfig } from '../../src/index';

const fixtureUrl = 'file://' + path.resolve(__dirname, '../fixtures/sample-page.html');
// quotes and a space make the JSON-escaped and percent-encoded forms differ from the raw value
const secret = 'hunter2 "quoted"';

let output: string[];

beforeEach(() => {
  output = [];
  for (const method of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      output.push(args.join(' '));
    });
  }
  vi.stubEnv('ADMIN_PASSWORD', secret);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function config(steps: Step[]): WafConfig {
  return {
    name: 'env',
    browser: { headless: true },
    steps: [{ action: 'browser-open', argument: fixtureUrl }, ...steps],
  };
}

describe('env values', () => {
  it('reaches the page but never appears in console output or the run result', async () => {
    const result = await run({
      config: config([
        { action: 'type', selector: '#text-input', argument: '{{env.ADMIN_PASSWORD}}' },
        {
          action: 'assert-value',
          selector: '#text-input',
          argument: '{{env.ADMIN_PASSWORD}}',
          mode: 'equals',
        },
        { action: 'store-value', target: 'saved', argument: '{{env.ADMIN_PASSWORD}}' },
        { action: 'log', argument: 'saved is {{ctx.saved}}' },
        { action: 'assert-value', selector: '#text-input', argument: 'wrong', soft: true },
        { action: 'assert-value', selector: '#text-input', argument: 'wrong', mode: 'equals' },
      ]),
    });

    expect(result.status).toBe('failed');
    // the assertion with the real value passed, so the page received the unmasked secret
    expect(result.log[2]).toMatchObject({ action: 'assert-value', status: 'success' });
    expect(result.log.at(-1)).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('expected equals "wrong", got "***"'),
    });
    expect(result.softFailures[0].error).toContain('got "***"');
    expect(result.context).toEqual({ saved: '***' });
    expect(output.join('\n')).toContain('saved is ***');
    expect(output.join('\n') + JSON.stringify(result)).not.toContain('hunter2');
  });

  it('fails before launching a browser when a variable is missing', async () => {
    const launch = vi.spyOn(chromium, 'launch');
    const result = await run({
      config: config([
        { action: 'type', selector: '#text-input', argument: '{{env.WAF_NOT_SET}}' },
      ]),
    });

    expect(result).toMatchObject({ status: 'failed', log: [], context: {}, failedStep: null });
    expect(launch).not.toHaveBeenCalled();
    expect(output.join('\n')).toContain('Missing environment variable(s): WAF_NOT_SET');
  });
});
