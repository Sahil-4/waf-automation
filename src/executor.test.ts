import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import os from 'os';
import path from 'path';
import { executeSteps } from './executor';
import { RuntimeContext } from './context';
import { Logger } from './logger';
import { BreakSignal } from './actions/control';
import type { Step, WafConfig } from './index';
import { errors, type Page, type Browser } from 'playwright';

// calls through to the real capture, which does nothing unless failureDir is set
vi.mock('./failure-evidence', async (importOriginal) => {
  const original = await importOriginal<typeof import('./failure-evidence')>();
  return { captureFailureEvidence: vi.fn(original.captureFailureEvidence) };
});

vi.mock('./actions/index', () => ({
  dispatch: vi.fn().mockResolvedValue({}),
}));

import { dispatch } from './actions/index';
import { captureFailureEvidence } from './failure-evidence';

const config: WafConfig = { name: 't', browser: { headless: true }, steps: [] };
const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'waf-executor-test-'));

afterAll(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});
const page = { id: 'page' } as unknown as Page;
const browser = { id: 'browser' } as unknown as Browser;

function makeContext(variables?: Record<string, string>): RuntimeContext {
  return new RuntimeContext({ ...config, variables }, new Logger());
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(dispatch).mockResolvedValue({});
});

describe('executeSteps — interpolation before dispatch', () => {
  it('interpolates selector/argument/target with real values before calling dispatch', async () => {
    const context = makeContext({ sel: '#target', val: 'hello', dest: 'out' });
    const logger = new Logger();
    const steps: Step[] = [
      { action: 'click', selector: '{{ctx.sel}}', argument: '{{ctx.val}}', target: '{{ctx.dest}}' },
    ];

    await executeSteps(steps, context, page, browser, logger, config);

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ selector: '#target', argument: 'hello', target: 'out' }),
      context,
      page,
      browser,
      logger,
      config,
      expect.any(Function),
    );
  });

  it('interpolates condition.selector/key and a string condition.value', async () => {
    const context = makeContext({ sel: '#x', key: 'count', val: '5' });
    const logger = new Logger();
    const steps: Step[] = [
      {
        action: 'if',
        condition: {
          type: 'element-exists',
          selector: '{{ctx.sel}}',
          key: '{{ctx.key}}',
          value: '{{ctx.val}}',
        },
      },
    ];

    await executeSteps(steps, context, page, browser, logger, config);

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        condition: expect.objectContaining({ selector: '#x', key: 'count', value: '5' }),
      }),
      context,
      page,
      browser,
      logger,
      config,
      expect.any(Function),
    );
  });

  it('leaves a numeric condition.value untouched (not run through interpolate)', async () => {
    const context = makeContext();
    const logger = new Logger();
    const steps: Step[] = [
      { action: 'if', condition: { type: 'context-greater-than', key: 'x', value: 42 } },
    ];

    await executeSteps(steps, context, page, browser, logger, config);

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ condition: expect.objectContaining({ value: 42 }) }),
      context,
      page,
      browser,
      logger,
      config,
      expect.any(Function),
    );
  });
});

describe('executeSteps — onError handling', () => {
  it('onError unset (default fail): logs failed and rethrows, stopping the run', async () => {
    vi.mocked(dispatch).mockRejectedValueOnce(new Error('boom'));
    const context = makeContext();
    const logger = new Logger();
    const steps: Step[] = [{ action: 'click' }];

    await expect(executeSteps(steps, context, page, browser, logger, config)).rejects.toThrow(
      'boom',
    );
    expect(logger.getLogs()).toEqual([
      expect.objectContaining({ status: 'failed', error: 'boom' }),
    ]);
  });

  it('onError ignore: logs ignored and continues to the next step', async () => {
    vi.mocked(dispatch).mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce({});
    const context = makeContext();
    const logger = new Logger();
    const steps: Step[] = [{ action: 'click', onError: 'ignore' }, { action: 'click' }];

    await executeSteps(steps, context, page, browser, logger, config);

    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(logger.getLogs().map((l) => l.status)).toEqual(['ignored', 'success']);
  });

  it('BreakSignal is always rethrown, even with onError: ignore', async () => {
    vi.mocked(dispatch).mockRejectedValueOnce(new BreakSignal());
    const context = makeContext();
    const logger = new Logger();
    const steps: Step[] = [{ action: 'break', onError: 'ignore' }];

    await expect(
      executeSteps(steps, context, page, browser, logger, config),
    ).rejects.toBeInstanceOf(BreakSignal);
  });
});

describe('executeSteps — soft failures', () => {
  it('logs soft-failed with the message and continues to the next step', async () => {
    vi.mocked(dispatch).mockResolvedValueOnce({ softFailure: 'nope' }).mockResolvedValueOnce({});
    const logger = new Logger();
    const steps: Step[] = [{ action: 'assert-equals', soft: true }, { action: 'click' }];

    await executeSteps(steps, makeContext(), page, browser, logger, config);

    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(logger.getLogs()).toEqual([
      expect.objectContaining({ status: 'soft-failed', error: 'nope' }),
      expect.objectContaining({ status: 'success' }),
    ]);
  });
});

describe('executeSteps — logging guarantees', () => {
  it('records a log entry for every attempted step, even one that fails during interpolation itself', async () => {
    const context = makeContext();
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    context.set('bad', circular);
    const logger = new Logger();
    const steps: Step[] = [{ action: 'log', argument: 'references {{ctx.bad}}' }];

    await expect(executeSteps(steps, context, page, browser, logger, config)).rejects.toThrow();

    expect(logger.getLogs()).toHaveLength(1);
    expect(logger.getLogs()[0]).toMatchObject({ status: 'failed' });
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe('executeSteps — browser handle propagation', () => {
  it("updates page/browser for later sibling steps after a browser-open step's handle", async () => {
    const newPage = { id: 'new-page' } as unknown as Page;
    const newBrowser = { id: 'new-browser' } as unknown as Browser;
    vi.mocked(dispatch)
      .mockResolvedValueOnce({ browserHandle: { browser: newBrowser, page: newPage } })
      .mockResolvedValueOnce({});

    const context = makeContext();
    const logger = new Logger();
    const steps: Step[] = [{ action: 'browser-open' }, { action: 'click' }];

    await executeSteps(steps, context, page, browser, logger, config);

    expect(dispatch).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      context,
      newPage,
      newBrowser,
      logger,
      config,
      expect.any(Function),
    );
  });

  it('reports each new handle once, even when a later step throws', async () => {
    const newPage = { id: 'new-page' } as unknown as Page;
    const newBrowser = { id: 'new-browser' } as unknown as Browser;
    vi.mocked(dispatch)
      .mockResolvedValueOnce({ browserHandle: { browser: newBrowser, page: newPage } })
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error('boom'));
    const onHandleChange = vi.fn();
    const steps: Step[] = [{ action: 'browser-open' }, { action: 'click' }, { action: 'click' }];

    await expect(
      executeSteps(steps, makeContext(), page, browser, new Logger(), config, onHandleChange),
    ).rejects.toThrow('boom');

    expect(onHandleChange).toHaveBeenCalledTimes(1);
    expect(onHandleChange).toHaveBeenCalledWith(newPage, newBrowser);
  });

  it('does not propagate a handle opened inside a loop/if child block back to the parent level', async () => {
    const childPage = { id: 'child-page' } as unknown as Page;
    const childBrowser = { id: 'child-browser' } as unknown as Browser;

    // simulate: dispatching the "if" step recurses into executeSteps via the
    // executeStepsFn callback, which itself dispatches a browser-open — but the
    // wrapper in executor.ts discards that inner result, so the OUTER call after
    // the if-block should still see the original page/browser.
    vi.mocked(dispatch).mockImplementation(async (step, ctx, pg, br, log, cfg, executeStepsFn) => {
      if (step.action === 'if') {
        await executeStepsFn([{ action: 'browser-open' }], ctx, pg, br, log);
        return {};
      }
      if (step.action === 'browser-open') {
        return { browserHandle: { browser: childBrowser, page: childPage } };
      }
      return {};
    });

    const context = makeContext();
    const logger = new Logger();
    const steps: Step[] = [{ action: 'if' }, { action: 'click' }];

    const onHandleChange = vi.fn();
    await executeSteps(steps, context, page, browser, logger, config, onHandleChange);

    expect(onHandleChange).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenNthCalledWith(
      3,
      expect.anything(),
      context,
      page,
      browser,
      logger,
      config,
      expect.any(Function),
    );
  });
});

describe('executeSteps — use params and pre-resolved steps', () => {
  it('interpolates string "with" values and passes numbers and booleans through', async () => {
    const context = makeContext({ name: 'faq' });
    const steps: Step[] = [{ action: 'use', with: { id: '{{ctx.name}}-1', n: 2, ok: false } }];

    await executeSteps(steps, context, page, browser, new Logger(), config);

    expect(vi.mocked(dispatch).mock.calls[0][0].with).toEqual({ id: 'faq-1', n: 2, ok: false });
  });

  it.each(['text', null, ['a']])('leaves a malformed "with" (%j) for the handler', async (bad) => {
    const steps = [{ action: 'use', with: bad } as unknown as Step];

    await executeSteps(steps, makeContext(), page, browser, new Logger(), config);

    expect(vi.mocked(dispatch).mock.calls[0][0].with).toEqual(bad);
  });

  it('interpolates the text fields of each cookie and leaves the rest alone', async () => {
    vi.stubEnv('WAF_COOKIE_TEST', 'from-env');
    const context = makeContext({ id: 'u1' });
    const cookie = {
      name: 'sid-{{ctx.id}}',
      value: '{{env.WAF_COOKIE_TEST}}',
      domain: 'app.test',
      path: '/{{ctx.id}}',
      expires: 1900000000,
      httpOnly: true,
      secure: false,
      sameSite: 'Lax' as const,
    };
    const steps: Step[] = [{ action: 'add-cookies', cookies: [cookie] }];

    await executeSteps(steps, context, page, browser, new Logger(), config);
    vi.unstubAllEnvs();

    expect(vi.mocked(dispatch).mock.calls[0][0].cookies).toEqual([
      { ...cookie, name: 'sid-u1', value: 'from-env', path: '/u1' },
    ]);
    expect(cookie.value).toBe('{{env.WAF_COOKIE_TEST}}');
  });

  it.each(['text', null, [null, 'x', 3]])(
    'leaves malformed cookies (%j) for the handler',
    async (bad) => {
      const steps = [{ action: 'add-cookies', cookies: bad } as unknown as Step];

      await executeSteps(steps, makeContext(), page, browser, new Logger(), config);

      expect(vi.mocked(dispatch).mock.calls[0][0].cookies).toEqual(bad);
    },
  );

  it('does not interpolate a step marked pre-resolved', async () => {
    const context = makeContext({ name: 'later value' });
    const step: Step = { action: 'click', selector: '{{ctx.name}}' };
    context.markPreResolved(step);

    await executeSteps([step], context, page, browser, new Logger(), config);

    expect(vi.mocked(dispatch).mock.calls[0][0]).toBe(step);
    expect(step.selector).toBe('{{ctx.name}}');
  });
});

describe('executeSteps — ifExists', () => {
  const waitForSelector = vi.fn();
  const gatedPage = { waitForSelector } as unknown as Page;

  async function execute(
    fields: Partial<Step>,
    variables?: Record<string, string>,
  ): Promise<Logger> {
    const logger = new Logger();
    const steps: Step[] = [{ action: 'click', ...fields }, { action: 'reload' }];
    await executeSteps(steps, makeContext(variables), gatedPage, browser, logger, config);
    return logger;
  }
  const absent = (): void => {
    waitForSelector.mockRejectedValue(new errors.TimeoutError('timed out'));
  };
  const statuses = (logger: Logger): string[] => logger.getLogs().map((l) => l.status);

  beforeEach(() => {
    waitForSelector.mockResolvedValue({});
  });

  it('runs the step when the selector is in the DOM', async () => {
    const logger = await execute({ ifExists: '#x' });

    expect(waitForSelector).toHaveBeenCalledWith('#x', { state: 'attached', timeout: 2000 });
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(statuses(logger)).toEqual(['success', 'success']);
  });

  it('skips only that step when the wait times out', async () => {
    absent();

    const logger = await execute({ ifExists: '#x' });

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(vi.mocked(dispatch).mock.calls[0][0].action).toBe('reload');
    expect(logger.getLogs()[0]).toMatchObject({ status: 'skipped', error: undefined });
    expect(statuses(logger)).toEqual(['skipped', 'success']);
  });

  it('does not wait when the key is absent', async () => {
    await execute({});

    expect(waitForSelector).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledTimes(2);
  });

  it('uses the step timeout', async () => {
    await execute({ ifExists: '#x', timeout: 50 });

    expect(waitForSelector).toHaveBeenCalledWith('#x', { state: 'attached', timeout: 50 });
  });

  it('interpolates the selector, including an empty value', async () => {
    await execute({ ifExists: '#{{ctx.id}}' }, { id: 'row-1' });
    await execute({ ifExists: '{{ctx.none}}' }, { none: '' });

    expect(waitForSelector.mock.calls.map((call) => String(call[0]))).toEqual(['#row-1', '']);
  });

  it('fails on any error other than a timeout', async () => {
    waitForSelector.mockRejectedValue(new Error('page has been closed'));

    await expect(execute({ ifExists: '#x' })).rejects.toThrow('page has been closed');
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('lets onError: ignore apply to a failed check', async () => {
    waitForSelector.mockRejectedValue(new Error('bad selector'));

    const logger = await execute({ ifExists: '[', onError: 'ignore' });

    expect(statuses(logger)).toEqual(['ignored', 'success']);
  });

  it.each(['{{ctx.missing}}', '{{env.WAF_NOT_SET}}'])(
    'fails on an unresolved %s instead of skipping',
    async (token) => {
      absent();

      await expect(execute({ ifExists: `[data-id="${token}"]` })).rejects.toThrow(
        'ifExists has an unresolved token',
      );
      expect(waitForSelector).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
    },
  );
});

describe('executeSteps — network events', () => {
  const event = { url: 'http://a/x', method: 'POST', status: 500, severity: 'fail' as const };
  const steps: Step[] = [{ action: 'click', label: 'save' }, { action: 'reload' }];

  /** The first dispatch records `severity` and then resolves or rejects. */
  function recordDuringFirstStep(
    severity: 'fail' | 'warn',
    outcome: () => Promise<object> = () => Promise.resolve({}),
  ): void {
    vi.mocked(dispatch).mockImplementationOnce((_step, ctx) => {
      ctx.recordNetworkEvent({ ...event, severity });
      return outcome();
    });
  }

  async function execute(list = steps) {
    const context = makeContext();
    const logger = new Logger();
    const outcome = await executeSteps(list, context, page, browser, logger, config).then(
      () => undefined,
      (err: Error) => err,
    );
    return { context, logger, outcome, statuses: logger.getLogs().map((l) => l.status) };
  }

  it('fails the step that was running on a "fail" response', async () => {
    recordDuringFirstStep('fail');

    const { context, outcome, statuses } = await execute();

    expect(outcome?.message).toBe('network: POST http://a/x returned 500');
    expect(statuses).toEqual(['failed']);
    expect(context.getNetworkEvents()).toEqual([
      expect.objectContaining({ stepIndex: 0, stepLabel: 'save' }),
    ]);
  });

  it('lets onError: ignore swallow it', async () => {
    recordDuringFirstStep('fail');

    const { outcome, statuses } = await execute([{ action: 'click', onError: 'ignore' }, steps[1]]);

    expect(outcome).toBeUndefined();
    expect(statuses).toEqual(['ignored', 'success']);
  });

  it('turns a soft assertion on the same step into a hard failure', async () => {
    recordDuringFirstStep('fail', () => Promise.resolve({ softFailure: 'soft' }));

    const { statuses, logger } = await execute();

    expect(statuses).toEqual(['failed']);
    expect(logger.getLogs()[0].error).toContain('network:');
  });

  it('only warns on a "warn" response', async () => {
    recordDuringFirstStep('warn');

    const { context, outcome, statuses } = await execute();

    expect(outcome).toBeUndefined();
    expect(statuses).toEqual(['success', 'success']);
    expect(context.getNetworkEvents()).toHaveLength(1);
    expect(console.warn).toHaveBeenCalledWith(
      '[waf] WARN  network: POST http://a/x returned 500 during step "save"',
    );
  });

  it('keeps the step own error, still tagging the event', async () => {
    recordDuringFirstStep('fail', () => Promise.reject(new Error('own failure')));

    const { context, outcome, logger } = await execute();

    expect(outcome?.message).toBe('own failure');
    expect(logger.getLogs()).toHaveLength(1);
    expect(context.getNetworkEvents()).toEqual([expect.objectContaining({ stepIndex: 0 })]);
  });

  it('leaves events untagged when a break passes through', async () => {
    recordDuringFirstStep('fail', () => Promise.reject(new BreakSignal()));

    const { context, outcome } = await execute();

    expect(outcome).toBeInstanceOf(BreakSignal);
    expect(context.getNetworkEvents()).toEqual([]);
    expect(context.tagPendingNetworkEvents(0, 'loop')).toHaveLength(1);
  });

  it('saves the browser handle before failing for a response', async () => {
    const handle = { browser, page: { id: 'new' } as unknown as Page };
    recordDuringFirstStep('fail', () => Promise.resolve({ browserHandle: handle }));
    const onHandleChange = vi.fn();

    await expect(
      executeSteps(steps, makeContext(), page, browser, new Logger(), config, onHandleChange),
    ).rejects.toThrow('network:');

    expect(onHandleChange).toHaveBeenCalledWith(handle.page, browser);
  });
});

describe('executeSteps — console errors', () => {
  const steps: Step[] = [{ action: 'click' }, { action: 'reload' }];
  const strict: WafConfig = {
    ...config,
    browser: { headless: true, failOnConsoleError: true },
  };

  function recordDuringFirstStep(
    messages: string[],
    outcome: () => Promise<object> = () => Promise.resolve({}),
  ): void {
    vi.mocked(dispatch).mockImplementationOnce((_step, ctx) => {
      messages.forEach((message) => ctx.recordConsoleError(message));
      return outcome();
    });
  }

  async function execute(cfg: WafConfig, list = steps) {
    const context = makeContext();
    const logger = new Logger();
    const outcome = await executeSteps(list, context, page, browser, logger, cfg).then(
      () => undefined,
      (err: Error) => err,
    );
    return { context, outcome, logs: logger.getLogs() };
  }

  it('records without failing by default', async () => {
    recordDuringFirstStep(['boom']);

    const { outcome, logs } = await execute(config);

    expect(outcome).toBeUndefined();
    expect(logs.map((l) => [l.status, l.consoleErrors])).toEqual([
      ['success', ['boom']],
      ['success', undefined],
    ]);
  });

  it('fails the step with failOnConsoleError', async () => {
    recordDuringFirstStep(['boom', 'page error: bang']);

    const { outcome, logs } = await execute(strict);

    expect(outcome?.message).toBe('console error(s): boom; page error: bang');
    expect(logs).toEqual([
      expect.objectContaining({ status: 'failed', consoleErrors: ['boom', 'page error: bang'] }),
    ]);
  });

  it('lets onError: ignore swallow it', async () => {
    recordDuringFirstStep(['boom']);

    const { outcome, logs } = await execute(strict, [
      { action: 'click', onError: 'ignore' },
      steps[1],
    ]);

    expect(outcome).toBeUndefined();
    expect(logs[0]).toMatchObject({ status: 'ignored', consoleErrors: ['boom'] });
  });

  it('records an HTTP error status without failing for it', async () => {
    recordDuringFirstStep([
      'Failed to load resource: the server responded with a status of 422 () (http://a/x)',
    ]);

    const { outcome, logs } = await execute(strict);

    expect(outcome).toBeUndefined();
    expect(logs[0].consoleErrors).toHaveLength(1);
  });

  it('fails for a connection failure', async () => {
    const refused = 'Failed to load resource: net::ERR_CONNECTION_REFUSED (http://a/x)';
    recordDuringFirstStep([refused]);

    const { outcome } = await execute(strict);

    expect(outcome?.message).toBe(`console error(s): ${refused}`);
  });

  it('keeps the soft-failed status by default, and fails hard with the flag', async () => {
    const soft = (): Promise<object> => Promise.resolve({ softFailure: 'soft' });
    recordDuringFirstStep(['boom'], soft);
    expect((await execute(config)).logs[0]).toMatchObject({
      status: 'soft-failed',
      consoleErrors: ['boom'],
    });

    recordDuringFirstStep(['boom'], soft);
    expect((await execute(strict)).logs[0]).toMatchObject({ status: 'failed' });
  });

  it('reports the network failure first, keeping the console errors', async () => {
    vi.mocked(dispatch).mockImplementationOnce((_step, ctx) => {
      ctx.recordConsoleError('boom');
      ctx.recordNetworkEvent({ url: 'http://a/x', method: 'GET', status: 500, severity: 'fail' });
      return Promise.resolve({});
    });

    const { outcome, logs } = await execute(strict);

    expect(outcome?.message).toContain('network:');
    expect(logs[0].consoleErrors).toEqual(['boom']);
  });

  it('keeps the step own error, still attaching the console errors', async () => {
    recordDuringFirstStep(['boom'], () => Promise.reject(new Error('own failure')));

    const { outcome, logs } = await execute(strict);

    expect(outcome?.message).toBe('own failure');
    expect(logs).toEqual([expect.objectContaining({ consoleErrors: ['boom'] })]);
  });

  it('leaves them buffered when a break passes through', async () => {
    recordDuringFirstStep(['boom'], () => Promise.reject(new BreakSignal()));

    const { context, outcome } = await execute(strict);

    expect(outcome).toBeInstanceOf(BreakSignal);
    expect(context.drainConsoleErrors()).toEqual(['boom']);
  });

  it('carries them past a skipped step to the next one that runs', async () => {
    const waitForSelector = vi.fn().mockRejectedValue(new errors.TimeoutError('timed out'));
    const context = makeContext();
    context.recordConsoleError('boom');
    const logger = new Logger();

    await executeSteps(
      [{ action: 'click', ifExists: '#x' }, { action: 'reload' }],
      context,
      { waitForSelector } as unknown as Page,
      browser,
      logger,
      config,
    );

    expect(logger.getLogs().map((l) => l.consoleErrors)).toEqual([undefined, ['boom']]);
  });
});

describe('executeSteps — failure evidence', () => {
  const labels = (): unknown[] =>
    vi.mocked(captureFailureEvidence).mock.calls.map((call) => call[2]);

  async function execute(steps: Step[], cfg = config, pg = page): Promise<Logger> {
    const logger = new Logger();
    await executeSteps(steps, makeContext(), pg, browser, logger, cfg).catch(() => {});
    return logger;
  }

  it.each([
    ['failed', {}, () => vi.mocked(dispatch).mockRejectedValueOnce(new Error('x'))],
    [
      'ignored',
      { onError: 'ignore' },
      () => vi.mocked(dispatch).mockRejectedValueOnce(new Error('x')),
    ],
    ['soft-failed', {}, () => vi.mocked(dispatch).mockResolvedValueOnce({ softFailure: 'x' })],
  ] as const)('captures once for a %s step', async (status, fields, arrange) => {
    arrange();

    const logger = await execute([{ action: 'click', label: 'save', ...fields }]);

    expect(logger.getLogs()[0].status).toBe(status);
    expect(captureFailureEvidence).toHaveBeenCalledTimes(1);
    expect(captureFailureEvidence).toHaveBeenCalledWith(undefined, page, 'save', logger);
  });

  it('does not capture for success, skipped or break', async () => {
    const waitForSelector = vi.fn().mockRejectedValue(new errors.TimeoutError('timed out'));
    vi.mocked(dispatch).mockResolvedValueOnce({}).mockRejectedValueOnce(new BreakSignal());

    await execute(
      [{ action: 'click', ifExists: '#x' }, { action: 'reload' }, { action: 'break' }],
      config,
      { waitForSelector } as unknown as Page,
    );

    expect(captureFailureEvidence).not.toHaveBeenCalled();
  });

  it.each(['fail', 'ignore'] as const)(
    'captures a nested failure once, at the innermost step (outer onError: %s)',
    async (onError) => {
      vi.mocked(dispatch).mockImplementation(async (step, ctx, pg, br, log, cfg, run) => {
        if (step.action === 'if') {
          await run(step.steps ?? [], ctx, pg, br, log);
          return {};
        }
        throw new Error('deep');
      });
      const inner: Step = { action: 'click', label: 'inner' };
      const middle: Step = { action: 'if', steps: [inner] };

      await execute([{ action: 'if', onError, steps: [middle] }]);

      expect(labels()).toEqual(['inner']);
    },
  );

  it('keeps the step status and error when capturing fails', async () => {
    vi.mocked(dispatch).mockRejectedValueOnce(new Error('real failure'));
    const closed = {
      url: () => {
        throw new Error('closed');
      },
      screenshot: () => Promise.reject(new Error('closed')),
      content: () => Promise.reject(new Error('closed')),
    } as unknown as Page;

    const logger = await execute([{ action: 'click' }], { ...config, failureDir: tmpDir }, closed);

    expect(logger.getLogs()).toEqual([
      expect.objectContaining({ status: 'failed', error: 'real failure' }),
    ]);
  });
});

describe('executeSteps — browser.defaultTimeout', () => {
  const withDefault: WafConfig = {
    ...config,
    browser: { headless: true, defaultTimeout: 60000 },
  };
  const waitForSelector = vi.fn().mockResolvedValue({});
  const gatedPage = { waitForSelector } as unknown as Page;

  async function dispatched(step: Step, cfg = withDefault): Promise<Step> {
    await executeSteps([step], makeContext(), gatedPage, browser, new Logger(), cfg);
    return vi.mocked(dispatch).mock.calls[0][0];
  }

  it('fills an unset step timeout without changing the config step', async () => {
    const step: Step = { action: 'click' };

    expect((await dispatched(step)).timeout).toBe(60000);
    expect(step).not.toHaveProperty('timeout');
  });

  it('leaves the step own timeout, and sets nothing without a default', async () => {
    expect((await dispatched({ action: 'click', timeout: 5 })).timeout).toBe(5);
    vi.mocked(dispatch).mockClear();
    expect((await dispatched({ action: 'click' }, config)).timeout).toBeUndefined();
  });

  it('does not stretch the ifExists check, which only a step timeout changes', async () => {
    expect((await dispatched({ action: 'click', ifExists: '#x' })).timeout).toBe(60000);
    expect(waitForSelector).toHaveBeenLastCalledWith('#x', { state: 'attached', timeout: 2000 });

    await dispatched({ action: 'click', ifExists: '#x', timeout: 5 });
    expect(waitForSelector).toHaveBeenLastCalledWith('#x', { state: 'attached', timeout: 5 });
  });
});
