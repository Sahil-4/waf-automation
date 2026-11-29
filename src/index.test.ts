import { describe, it, expect, vi, beforeEach } from 'vitest';
import { run } from './index';
import type { WafConfig } from './index';
import type { Logger } from './logger';

vi.mock('./loader', () => ({
  loadConfig: vi.fn(),
}));
vi.mock('./executor', () => ({
  executeSteps: vi.fn().mockResolvedValue({ page: null, browser: null }),
}));

import { loadConfig } from './loader';
import { executeSteps } from './executor';

function makeConfig(overrides: Partial<WafConfig> = {}): WafConfig {
  return {
    name: 'test config',
    browser: { headless: true },
    steps: [{ action: 'log', argument: 'hi' }],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(executeSteps).mockResolvedValue({ page: null, browser: null } as never);
});

describe('run — dry-run mode', () => {
  it('returns success without calling executeSteps', async () => {
    const result = await run({ config: makeConfig(), dryRun: true });
    expect(result.status).toBe('success');
    expect(result.softFailures).toEqual([]);
    expect(executeSteps).not.toHaveBeenCalled();
  });

  it('reflects config.variables in the returned context, not an empty object', async () => {
    const result = await run({
      config: makeConfig({ variables: { foo: 'bar', count: '1' } }),
      dryRun: true,
    });
    expect(result.context).toEqual({ foo: 'bar', count: '1' });
  });
});

describe('run — config input', () => {
  it('accepts a file path string and calls loadConfig with it', async () => {
    vi.mocked(loadConfig).mockResolvedValue(makeConfig());
    await run({ config: './some-config.yaml', dryRun: true });
    expect(loadConfig).toHaveBeenCalledWith('./some-config.yaml');
  });

  it('accepts a pre-parsed WafConfig object and never calls loadConfig', async () => {
    await run({ config: makeConfig(), dryRun: true });
    expect(loadConfig).not.toHaveBeenCalled();
  });
});

describe('run — headed override', () => {
  it('headed: true forces browser.headless to false before executing', async () => {
    await run({ config: makeConfig({ browser: { headless: true } }), headed: true });
    expect(executeSteps).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      null,
      null,
      expect.anything(),
      expect.objectContaining({ browser: expect.objectContaining({ headless: false }) }),
    );
  });

  it('headed unset leaves browser.headless untouched', async () => {
    await run({ config: makeConfig({ browser: { headless: true } }) });
    expect(executeSteps).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      null,
      null,
      expect.anything(),
      expect.objectContaining({ browser: expect.objectContaining({ headless: true }) }),
    );
  });
});

describe('run — success/failure mapping', () => {
  it('on success, returns full context/log/durationMs with status success', async () => {
    const result = await run({ config: makeConfig() });
    expect(result.status).toBe('success');
    expect(result.failedStep).toBeNull();
    expect(result.softFailures).toEqual([]);
    expect(typeof result.durationMs).toBe('number');
  });

  it('on an executeSteps failure, returns status failed with the correct failedStep', async () => {
    const failingStep = { action: 'click' as const, label: 'the failing step' };
    const config = makeConfig({ steps: [failingStep] });

    vi.mocked(executeSteps).mockImplementation((steps, context, page, browser, logger: Logger) => {
      logger.stepStart(0, failingStep);
      logger.stepEnd(0, failingStep, 'failed', 5, 'boom');
      throw new Error('boom');
    });

    const result = await run({ config });

    expect(result.status).toBe('failed');
    expect(result.failedStep).toEqual(failingStep);
    expect(result.softFailures).toEqual([]);
  });

  it('keeps earlier soft failures on a hard failure, with failedStep on the step that threw', async () => {
    const softStep = { action: 'assert-equals' as const, soft: true };
    const failingStep = { action: 'click' as const };

    vi.mocked(executeSteps).mockImplementation((steps, context, page, browser, logger: Logger) => {
      logger.stepEnd(0, softStep, 'soft-failed', 1, 'nope');
      logger.stepEnd(1, failingStep, 'failed', 5, 'boom');
      throw new Error('boom');
    });

    const result = await run({ config: makeConfig({ steps: [softStep, failingStep] }) });

    expect(result.status).toBe('failed');
    expect(result.failedStep).toEqual(failingStep);
    expect(result.softFailures).toEqual([
      expect.objectContaining({ stepIndex: 0, status: 'soft-failed', error: 'nope' }),
    ]);
  });
});

describe('run — soft failures', () => {
  const softStep = { action: 'assert-equals' as const, soft: true };
  const logStep = { action: 'log' as const };

  it('returns failed for a soft-only run, pointing failedStep at that step', async () => {
    vi.mocked(executeSteps).mockImplementation((steps, context, page, browser, logger: Logger) => {
      logger.stepEnd(0, softStep, 'soft-failed', 1, 'nope');
      return Promise.resolve({ page, browser });
    });

    const result = await run({ config: makeConfig({ steps: [softStep] }) });

    expect(result.status).toBe('failed');
    expect(result.failedStep).toEqual(softStep);
    expect(result.softFailures).toEqual(result.log);
    expect(result.softFailures).toHaveLength(1);
  });

  it('lists only the soft-failed entries when other steps succeeded', async () => {
    vi.mocked(executeSteps).mockImplementation((steps, context, page, browser, logger: Logger) => {
      logger.stepEnd(0, logStep, 'success', 1);
      logger.stepEnd(1, softStep, 'soft-failed', 1, 'nope');
      return Promise.resolve({ page, browser });
    });

    const result = await run({ config: makeConfig({ steps: [logStep, softStep] }) });

    expect(result.status).toBe('failed');
    expect(result.failedStep).toEqual(softStep);
    expect(result.softFailures).toEqual([
      expect.objectContaining({ stepIndex: 1, status: 'soft-failed' }),
    ]);
  });

  // Pins a known limitation, not desired behaviour: a child's index is read against config.steps.
  it('resolves failedStep to an unrelated top-level step for a nested soft failure', async () => {
    const ifStep = { action: 'if' as const, steps: [softStep] };

    vi.mocked(executeSteps).mockImplementation((steps, context, page, browser, logger: Logger) => {
      logger.stepEnd(0, logStep, 'success', 1);
      logger.stepEnd(0, softStep, 'soft-failed', 1, 'nope'); // child index inside the if block
      logger.stepEnd(1, ifStep, 'success', 2);
      return Promise.resolve({ page, browser });
    });

    const result = await run({ config: makeConfig({ steps: [logStep, ifStep] }) });

    expect(result.status).toBe('failed');
    expect(result.failedStep).toEqual(logStep);
  });
});

describe('run — token pre-flight', () => {
  it.each([false, true])('fails on a missing variable (dry-run %s)', async (dryRun) => {
    const config = makeConfig({ steps: [{ action: 'log', argument: '{{env.WAF_NOT_SET}}' }] });

    const result = await run({ config, dryRun });

    expect(result).toMatchObject({ status: 'failed', failedStep: null, log: [], context: {} });
    expect(result.softFailures).toEqual([]);
    expect(executeSteps).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(
      '[waf] ERROR Missing environment variable(s): WAF_NOT_SET',
    );
  });

  it.each(['success', 'failure'])(
    'masks secrets in the returned context on %s',
    async (outcome) => {
      vi.mocked(executeSteps).mockImplementation(
        (steps, context, page, browser, logger: Logger) => {
          logger.registerSecret('s3cret');
          context.set('saved', { token: 's3cret' });
          if (outcome === 'failure') {
            throw new Error('boom');
          }
          return Promise.resolve({ page, browser });
        },
      );

      const result = await run({ config: makeConfig() });

      expect(result.context).toEqual({ saved: { token: '***' } });
    },
  );
});

describe('run — loadConfig failure', () => {
  it('returns a failed RunResult instead of throwing', async () => {
    vi.mocked(loadConfig).mockRejectedValue(new Error('config not found'));
    const result = await run({ config: './missing.yaml' });
    expect(result.status).toBe('failed');
    expect(result.failedStep).toBeNull();
    expect(result.softFailures).toEqual([]);
    expect(executeSteps).not.toHaveBeenCalled();
  });

  it('does not reject the returned promise', async () => {
    vi.mocked(loadConfig).mockRejectedValue(new Error('config not found'));
    await expect(run({ config: './missing.yaml' })).resolves.toBeDefined();
  });
});
