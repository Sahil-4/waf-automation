import { describe, it, expect } from 'vitest';
import path from 'path';
import { run } from '../../src/index';
import type { RunResult, Step } from '../../src/index';

const fixtureUrl = 'file://' + path.resolve(__dirname, '../fixtures/sample-page.html');

/** Opens the fixture, runs `step`, then checks whether `#click-result` is still empty. */
function runStep(step: Step, stillEmpty: boolean): Promise<RunResult> {
  return run({
    config: {
      name: 'if-exists',
      browser: { headless: true },
      steps: [
        { action: 'browser-open', argument: fixtureUrl },
        step,
        // a count, because an empty span is never "visible" to scrape-text
        {
          action: 'assert-count',
          selector: '#click-result:empty',
          op: 'eq',
          argument: stillEmpty ? '1' : '0',
        },
        { action: 'browser-close' },
      ],
    },
  });
}

const click: Step = { action: 'click', selector: '#click-target' };

describe('ifExists against a real page', () => {
  it.each([
    ['present', '#exists-target'],
    ['present but hidden', '#hidden-target'],
    ['added after load', '#delayed-target'],
  ])('runs the action when the selector is %s', async (_case, ifExists) => {
    const result = await runStep({ ...click, ifExists }, false);

    expect(result.status).toBe('success');
    expect(result.log[1].status).toBe('success');
  });

  it('skips the action, leaving the page unchanged, when the selector is absent', async () => {
    const result = await runStep({ ...click, ifExists: '#does-not-exist', timeout: 200 }, true);

    expect(result.status).toBe('success');
    expect(result.log[1].status).toBe('skipped');
  });

  it('fails on an invalid selector instead of skipping', async () => {
    const result = await runStep({ ...click, ifExists: 'button[' }, true);

    expect(result.status).toBe('failed');
    expect(result.log[1]).toMatchObject({ status: 'failed' });
  });
});
