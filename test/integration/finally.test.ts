import { describe, it, expect, afterEach, vi } from 'vitest';
import { chromium, type Browser } from 'playwright';
import path from 'path';
import { run } from '../../src/index';
import type { Step, WafConfig } from '../../src/index';

const fixtureUrl = 'file://' + path.resolve(__dirname, '../fixtures/sample-page.html');

const open: Step = { action: 'browser-open', argument: fixtureUrl };
const failingAssert: Step = {
  action: 'assert-text',
  label: 'failing assertion',
  selector: '#heading',
  argument: 'not on the page',
};
// the scraped text proves the click reached the page the main run left open
const cleanup: Step[] = [
  { action: 'click', selector: '#click-target' },
  { action: 'scrape-text', selector: '#click-result', target: 'cleanedUp' },
  { action: 'browser-close' },
];

function config(steps: Step[], finallySteps: Step[]): WafConfig {
  return { name: 'finally', browser: { headless: true }, steps, finally: finallySteps };
}

let launched: Browser[] = [];

function trackBrowsers(): void {
  const launch = chromium.launch.bind(chromium);
  vi.spyOn(chromium, 'launch').mockImplementation(async (options) => {
    const browser = await launch(options);
    launched.push(browser);
    return browser;
  });
}

afterEach(async () => {
  await Promise.all(launched.map((browser) => browser.close()));
  launched = [];
  vi.restoreAllMocks();
});

describe('finally', () => {
  it('cleans up in the same browser after a hard assertion failure', async () => {
    const result = await run({ config: config([open, failingAssert], cleanup) });

    expect(result.status).toBe('failed');
    expect(result.failedStep).toEqual(failingAssert);
    expect(result.context).toMatchObject({ cleanedUp: 'clicked' });
    expect(result.finallyFailures).toEqual([]);
    expect(result.log.map((l) => l.phase)).toEqual([
      'main',
      'main',
      'finally',
      'finally',
      'finally',
    ]);
  });

  it('runs after a soft failure, keeping failedStep on the main step', async () => {
    const soft = { ...failingAssert, soft: true };
    const result = await run({ config: config([open, soft], cleanup) });

    expect(result.status).toBe('failed');
    expect(result.failedStep).toEqual(soft);
    expect(result.context).toMatchObject({ cleanedUp: 'clicked' });
  });

  it('fails an otherwise clean run when finally fails', async () => {
    trackBrowsers();
    const result = await run({ config: config([open], [failingAssert]) });

    expect(result).toMatchObject({ status: 'failed', failedStep: null, softFailures: [] });
    expect(result.finallyFailures).toEqual([
      expect.objectContaining({ label: 'failing assertion', status: 'failed', phase: 'finally' }),
    ]);
  });

  it('tags a soft failure nested in a finally block', async () => {
    trackBrowsers();
    const block: Step = {
      action: 'if',
      condition: { type: 'element-exists', selector: '#heading' },
      steps: [{ ...failingAssert, soft: true }],
    };
    const result = await run({ config: config([open], [block]) });

    expect(result).toMatchObject({ status: 'failed', failedStep: null, softFailures: [] });
    expect(result.finallyFailures).toEqual([
      expect.objectContaining({ status: 'soft-failed', phase: 'finally' }),
    ]);
  });

  it('stays successful when an ignored block swallows a failure', async () => {
    trackBrowsers();
    const block: Step = {
      action: 'if',
      onError: 'ignore',
      condition: { type: 'element-exists', selector: '#heading' },
      steps: [failingAssert],
    };
    const result = await run({ config: config([open], [block]) });

    expect(result.status).toBe('success');
    expect(result.finallyFailures).toEqual([expect.objectContaining({ status: 'failed' })]);
  });
});
