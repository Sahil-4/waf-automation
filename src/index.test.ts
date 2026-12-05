import { describe, it, expect, vi, beforeEach } from 'vitest';
import { run } from './index';
import type { Step, WafConfig } from './index';
import type { Logger } from './logger';

vi.mock('./loader', () => ({
  loadConfig: vi.fn(),
}));
vi.mock('./executor', () => ({
  executeSteps: vi.fn().mockResolvedValue({ page: null, browser: null }),
}));

import { loadConfig } from './loader';
import { executeSteps } from './executor';
import { BreakSignal } from './actions/control';
import { getConfigDir } from './fragment';
import path from 'path';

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
      expect.any(Function),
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
      expect.any(Function),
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

describe('run — finally', () => {
  const mainStep = { action: 'click' as const, label: 'main step' };
  const cleanupStep = { action: 'click' as const, label: 'cleanup step' };
  const softStep = { action: 'assert-equals' as const, soft: true };
  const config = makeConfig({ steps: [mainStep], finally: [cleanupStep] });

  type Phase = (logger: Logger) => void;

  /** Fakes the main call then the finally call; a phase fails by throwing. */
  function fakePhases(main: Phase, cleanup: Phase): void {
    vi.mocked(executeSteps).mockImplementation((steps, context, page, browser, logger: Logger) => {
      (steps === config.finally ? cleanup : main)(logger);
      return Promise.resolve({ page, browser });
    });
  }
  const passes: Phase = (logger) => logger.stepEnd(0, mainStep, 'success', 1);
  const hardFails: Phase = (logger) => {
    logger.stepEnd(0, mainStep, 'failed', 1, 'boom');
    throw new Error('boom');
  };

  it.each([undefined, []])('does not make a second call when finally is %j', async (cleanup) => {
    const result = await run({ config: makeConfig({ finally: cleanup }) });
    expect(result).toMatchObject({ status: 'success', finallyFailures: [] });
    expect(executeSteps).toHaveBeenCalledTimes(1);
  });

  it('starts finally with the last handle reported before the main run threw', async () => {
    const newPage = { id: 'page' };
    const newBrowser = { id: 'browser' };
    vi.mocked(executeSteps).mockImplementationOnce(
      (steps, context, page, browser, logger, cfg, onHandleChange) => {
        onHandleChange?.(newPage as never, newBrowser as never);
        return Promise.reject(new Error('boom'));
      },
    );

    await run({ config });

    expect(executeSteps).toHaveBeenNthCalledWith(
      2,
      config.finally,
      expect.anything(),
      newPage,
      newBrowser,
      expect.anything(),
      config,
    );
  });

  it('runs finally after a hard failure without touching failedStep', async () => {
    fakePhases(hardFails, (logger) => logger.stepEnd(0, cleanupStep, 'failed', 1, 'also boom'));

    const result = await run({ config });

    expect(result.status).toBe('failed');
    expect(result.failedStep).toEqual(mainStep);
    expect(result.log.map((l) => l.phase)).toEqual(['main', 'finally']);
    expect(result.finallyFailures).toEqual([result.log[1]]);
  });

  it('fails a clean run when finally throws, leaving failedStep null', async () => {
    fakePhases(passes, (logger) => {
      logger.stepEnd(0, cleanupStep, 'failed', 1, 'stuck');
      throw new Error('stuck');
    });

    const result = await run({ config });

    expect(result).toMatchObject({ status: 'failed', failedStep: null, softFailures: [] });
    expect(result.finallyFailures).toHaveLength(1);
    expect(console.error).toHaveBeenCalledWith('[waf] ERROR finally failed: stuck');
  });

  it('keeps a soft failure in finally out of softFailures and failedStep', async () => {
    fakePhases(passes, (logger) => logger.stepEnd(0, softStep, 'soft-failed', 1, 'nope'));

    const result = await run({ config });

    expect(result).toMatchObject({ status: 'failed', failedStep: null, softFailures: [] });
    expect(result.finallyFailures).toEqual([expect.objectContaining({ status: 'soft-failed' })]);
  });

  it('stays successful when a nested failure was swallowed, but still lists it', async () => {
    fakePhases(passes, (logger) => {
      logger.stepEnd(0, cleanupStep, 'failed', 1, 'gone');
      logger.stepEnd(0, cleanupStep, 'ignored', 1, 'gone');
    });

    const result = await run({ config });

    expect(result.status).toBe('success');
    expect(result.finallyFailures).toEqual([expect.objectContaining({ status: 'failed' })]);
  });

  it('fails the run on a throw that logged no step, with an empty finallyFailures', async () => {
    fakePhases(passes, () => {
      throw new BreakSignal();
    });

    const result = await run({ config });

    expect(result).toMatchObject({ status: 'failed', failedStep: null, finallyFailures: [] });
    expect(console.error).toHaveBeenCalledWith('[waf] ERROR finally failed: BreakSignal');
  });

  it('lists finally steps under their own header in a dry run', async () => {
    await run({ config, dryRun: true });

    const lines = vi.mocked(console.log).mock.calls.map((call) => String(call[0]));
    expect(lines.slice(-4)).toEqual([
      '[waf] INFO  [dry-run] Steps (1):',
      '[waf] INFO    [0] main step (click)',
      '[waf] INFO  [dry-run] finally (1):',
      '[waf] INFO    [0] cleanup step (click)',
    ]);
    expect(executeSteps).not.toHaveBeenCalled();
  });
});

describe('run — fragment cleanup', () => {
  const first: Step[] = [{ action: 'click', label: 'first queued' }];
  const second: Step[] = [{ action: 'click', label: 'second queued' }];
  const top: Step[] = [{ action: 'browser-close' }];

  /** The main call queues two groups; every later call records its label. */
  function fake(ran: string[], failOn?: Step[]): void {
    vi.mocked(executeSteps).mockImplementation((steps, context, page, browser, logger: Logger) => {
      if (logger.getPhase() === 'main') {
        context.addFinallySteps(first);
        context.addFinallySteps(second);
      } else {
        ran.push(steps[0].label ?? steps[0].action);
        if (failOn && steps[0].label === failOn[0].label) {
          return Promise.reject(new Error('stuck'));
        }
      }
      return Promise.resolve({ page, browser });
    });
  }

  it('runs groups newest first and the top-level finally last', async () => {
    const ran: string[] = [];
    fake(ran);

    const result = await run({ config: makeConfig({ finally: top }) });

    expect(ran).toEqual(['second queued', 'first queued', 'browser-close']);
    expect(result.status).toBe('success');
  });

  it('runs queued groups when there is no top-level finally', async () => {
    const ran: string[] = [];
    fake(ran);

    await run({ config: makeConfig() });

    expect(ran).toEqual(['second queued', 'first queued']);
  });

  it('keeps going after a group throws, and fails the run', async () => {
    const ran: string[] = [];
    fake(ran, second);

    const result = await run({ config: makeConfig({ finally: top }) });

    expect(ran).toEqual(['second queued', 'first queued', 'browser-close']);
    expect(result).toMatchObject({ status: 'failed', failedStep: null });
  });

  it.each([
    ['a file path', 'dir/main.yaml', path.resolve('dir')],
    ['a config object', makeConfig(), process.cwd()],
  ])('registers the config directory for %s, even with headed', async (_case, input, dir) => {
    vi.mocked(loadConfig).mockResolvedValue(makeConfig());
    let seen = '';
    vi.mocked(executeSteps).mockImplementation((steps, context, page, browser, logger, cfg) => {
      seen = getConfigDir(cfg);
      return Promise.resolve({ page, browser });
    });

    await run({ config: input, headed: true });

    expect(seen).toBe(dir);
  });
});

describe('run — network', () => {
  const event = { url: 'http://a/x?k=s3cret', method: 'GET', status: 500 };

  /** Records a response in each listed phase after its last step check. */
  function lateResponses(severity: 'fail' | 'warn', phases: string[]): void {
    vi.mocked(executeSteps).mockImplementation((steps, context, page, browser, logger: Logger) => {
      logger.registerSecret('s3cret');
      logger.stepEnd(0, { action: 'click', label: 'save' }, 'success', 1);
      logger.stepEnd(1, { action: 'click', label: 'gone' }, 'skipped', 1);
      if (phases.includes(logger.getPhase())) {
        context.recordNetworkEvent({ ...event, severity });
      }
      return Promise.resolve({ page, browser });
    });
  }

  it.each([
    ['the main steps', 'main'],
    ['cleanup', 'finally'],
  ])('fails the run for a late response after %s, with no log entry', async (_case, phase) => {
    lateResponses('fail', [phase]);

    const result = await run({ config: makeConfig({ finally: [{ action: 'reload' }] }) });

    expect(result).toMatchObject({ status: 'failed', failedStep: null, finallyFailures: [] });
    expect(result.log.every((l) => l.status !== 'failed')).toBe(true);
    expect(result.networkEvents).toEqual([
      expect.objectContaining({ stepIndex: 0, stepLabel: 'save', url: 'http://a/x?k=***' }),
    ]);
    expect(console.error).toHaveBeenCalledWith(
      '[waf] ERROR network: GET http://a/x?k=*** returned 500 (after step "save")',
    );
  });

  it('stays successful for a late warning', async () => {
    lateResponses('warn', ['main']);

    const result = await run({ config: makeConfig() });

    expect(result.status).toBe('success');
    expect(result.networkEvents).toHaveLength(1);
  });

  it('attributes to "unknown" when no step was logged', async () => {
    vi.mocked(executeSteps).mockImplementation((steps, context, page, browser) => {
      context.recordNetworkEvent({ ...event, severity: 'fail' });
      return Promise.resolve({ page, browser });
    });

    const result = await run({ config: makeConfig() });

    expect(result.networkEvents).toEqual([
      expect.objectContaining({ stepIndex: -1, stepLabel: 'unknown' }),
    ]);
  });

  it.each([false, true])('rejects a bad threshold before running (dry-run %s)', async (dryRun) => {
    const result = await run({ config: makeConfig({ network: { failOn: '5xx' } }), dryRun });

    expect(result).toMatchObject({ status: 'failed', networkEvents: [], log: [] });
    expect(executeSteps).not.toHaveBeenCalled();
  });
});

describe('run — late console errors', () => {
  it.each(['main', 'finally'])(
    'appends them to the last %s entry without changing the status',
    async (phase) => {
      vi.mocked(executeSteps).mockImplementation(
        (steps, context, page, browser, logger: Logger) => {
          logger.stepEnd(0, { action: 'click' }, 'success', 1);
          if (logger.getPhase() === phase) {
            context.recordConsoleError('late');
          }
          return Promise.resolve({ page, browser });
        },
      );

      const result = await run({
        config: makeConfig({
          browser: { headless: true, failOnConsoleError: true },
          finally: [{ action: 'reload' }],
        }),
      });

      expect(result.status).toBe('success');
      expect(result.log.filter((l) => l.consoleErrors)).toEqual([
        expect.objectContaining({ phase, consoleErrors: ['late'] }),
      ]);
    },
  );
});

describe('run — retry pre-flight', () => {
  it.each([false, true])('rejects a bad retry before running (dry-run %s)', async (dryRun) => {
    const config = makeConfig({ finally: [{ action: 'type', retry: { times: 1 } }] });

    const result = await run({ config, dryRun });

    expect(result).toMatchObject({ status: 'failed', log: [] });
    expect(executeSteps).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('Invalid retry: finally[0]: retry is only allowed on'),
    );
  });
});

describe('run — defaultTimeout pre-flight', () => {
  it.each([false, true])('rejects a quoted number before running (dry-run %s)', async (dryRun) => {
    const config = makeConfig({
      browser: { headless: true, defaultTimeout: '5000' as unknown as number },
    });

    const result = await run({ config, dryRun });

    expect(result).toMatchObject({ status: 'failed', log: [] });
    expect(executeSteps).not.toHaveBeenCalled();
  });
});
