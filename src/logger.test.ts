import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Logger } from './logger';
import type { Step } from './index';

function makeStep(overrides: Partial<Step> = {}): Step {
  return { action: 'log', ...overrides };
}

describe('Logger', () => {
  it('info() logs via console.log with the [waf] INFO prefix', () => {
    new Logger().info('hello');
    expect(console.log).toHaveBeenCalledWith('[waf] INFO  hello');
  });

  it('warn() logs via console.warn with the [waf] WARN prefix', () => {
    new Logger().warn('careful');
    expect(console.warn).toHaveBeenCalledWith('[waf] WARN  careful');
  });

  it('error() logs via console.error with the [waf] ERROR prefix', () => {
    new Logger().error('broken');
    expect(console.error).toHaveBeenCalledWith('[waf] ERROR broken');
  });

  it('stepStart() logs the step label and action', () => {
    const logger = new Logger();
    logger.stepStart(0, makeStep({ label: 'My Step', action: 'click' }));
    expect(console.log).toHaveBeenCalledWith('[waf] → [0] My Step (click)');
  });

  it('stepStart() falls back to the action name when label is unset', () => {
    const logger = new Logger();
    logger.stepStart(2, makeStep({ action: 'click' }));
    expect(console.log).toHaveBeenCalledWith('[waf] → [2] click (click)');
  });

  it('stepEnd() with status success records the entry and logs a ✓ line', () => {
    const logger = new Logger();
    logger.stepEnd(0, makeStep({ label: 'Step A', action: 'click' }), 'success', 42);
    expect(logger.getLogs()).toEqual([
      {
        stepIndex: 0,
        label: 'Step A',
        action: 'click',
        status: 'success',
        durationMs: 42,
        error: undefined,
        phase: 'main',
      },
    ]);
    expect(console.log).toHaveBeenCalledWith('[waf] ✓ Step A (click) 42ms');
  });

  it('stepEnd() with status failed records the error and logs via console.error', () => {
    const logger = new Logger();
    logger.stepEnd(0, makeStep({ label: 'Step B' }), 'failed', 10, 'boom');
    expect(logger.getLogs()[0]).toMatchObject({ status: 'failed', error: 'boom' });
    expect(console.error).toHaveBeenCalledWith('[waf] ✗ Step B (log) — Error: boom');
  });

  it('stepEnd() with status ignored logs via console.warn', () => {
    const logger = new Logger();
    logger.stepEnd(0, makeStep({ label: 'Step C' }), 'ignored', 5, 'meh');
    expect(console.warn).toHaveBeenCalledWith('[waf] ~ Step C (log) ignored — meh');
  });

  it('stepEnd() with status soft-failed records the error and logs via console.warn', () => {
    const logger = new Logger();
    logger.stepEnd(0, makeStep({ label: 'Step E' }), 'soft-failed', 5, 'nope');
    expect(logger.getLogs()[0]).toMatchObject({ status: 'soft-failed', error: 'nope' });
    expect(console.warn).toHaveBeenCalledWith('[waf] ~ Step E (log) soft-failed — nope');
  });

  it('stepEnd() with status skipped logs via console.log', () => {
    const logger = new Logger();
    logger.stepEnd(0, makeStep({ label: 'Step D' }), 'skipped', 0);
    expect(console.log).toHaveBeenCalledWith('[waf] - Step D (log) skipped');
  });

  it('masks a registered secret in info, warn, error and stored step errors', () => {
    const logger = new Logger();
    logger.registerSecret('s3cret');
    logger.info('a s3cret b s3cret');
    logger.warn('s3cret');
    logger.error('s3cret');
    logger.stepEnd(0, makeStep({ label: 'Step F' }), 'failed', 1, 'got "s3cret"');

    expect(console.log).toHaveBeenCalledWith('[waf] INFO  a *** b ***');
    expect(console.warn).toHaveBeenCalledWith('[waf] WARN  ***');
    expect(console.error).toHaveBeenCalledWith('[waf] ERROR ***');
    expect(console.error).toHaveBeenCalledWith('[waf] ✗ Step F (log) — Error: got "***"');
    expect(logger.getLogs()[0].error).toBe('got "***"');
  });

  it('masks the percent-encoded and JSON-escaped forms, treating the value literally', () => {
    const logger = new Logger();
    const secret = 'a.b "c"+(d)';
    logger.registerSecret(secret);

    expect(logger.redactValue(secret)).toBe('***');
    expect(logger.redactValue(`?q=${encodeURIComponent(secret)}`)).toBe('?q=***');
    expect(logger.redactValue(JSON.stringify({ pw: secret }))).toBe('{"pw":"***"}');
    expect(logger.redactValue('aXb')).toBe('aXb');
  });

  it('masks the form a browser URL gives a value with a space and an unencoded @', () => {
    const logger = new Logger();
    logger.registerSecret('p@ss word');
    const url = new URL('http://a.test/?pw=p@ss word').href;

    expect(url).toBe('http://a.test/?pw=p@ss%20word');
    expect(logger.redactValue(url)).toBe('http://a.test/?pw=***');
  });

  it('ignores an empty secret', () => {
    const logger = new Logger();
    logger.registerSecret('');
    expect(logger.redactValue('unchanged')).toBe('unchanged');
  });

  it('masks the longer of two overlapping secrets first', () => {
    const logger = new Logger();
    logger.registerSecret('pass');
    logger.registerSecret('password123');
    expect(logger.redactValue('password123 pass')).toBe('*** ***');
  });

  it('redactValue() walks arrays and objects and leaves other types alone', () => {
    const logger = new Logger();
    logger.registerSecret('42');
    const input = { list: ['x42', 42, null, true], nested: { token: '42' } };

    expect(logger.redactValue(input)).toEqual({
      list: ['x***', 42, null, true],
      nested: { token: '***' },
    });
    expect(input.nested.token).toBe('42');
  });

  it('getLogs() returns a copy — mutating it does not affect internal state', () => {
    const logger = new Logger();
    logger.stepEnd(0, makeStep(), 'success', 1);
    const logs = logger.getLogs();
    logs.push({
      stepIndex: 99,
      label: 'x',
      action: 'log',
      status: 'success',
      durationMs: 0,
      phase: 'main',
    });
    expect(logger.getLogs()).toHaveLength(1);
  });

  it('accumulates multiple entries in order', () => {
    const logger = new Logger();
    logger.stepEnd(0, makeStep({ label: 'first' }), 'success', 1);
    logger.stepEnd(1, makeStep({ label: 'second' }), 'success', 1);
    expect(logger.getLogs().map((l) => l.label)).toEqual(['first', 'second']);
  });

  it('setPhase() tags later entries and leaves earlier ones alone', () => {
    const logger = new Logger();
    logger.stepEnd(0, makeStep(), 'success', 1);
    logger.setPhase('finally');
    logger.stepEnd(0, makeStep(), 'success', 1);
    expect(logger.getLogs().map((l) => l.phase)).toEqual(['main', 'finally']);
  });
});

describe('Logger phase', () => {
  it('getPhase() starts at main and follows setPhase()', () => {
    const logger = new Logger();
    expect(logger.getPhase()).toBe('main');
    logger.setPhase('finally');
    expect(logger.getPhase()).toBe('finally');
  });
});

describe('Logger console errors', () => {
  const step = { action: 'click' as const, label: 'save' };

  // the shared spy keeps calls from earlier tests in this file
  beforeEach(() => {
    vi.mocked(console.warn).mockClear();
  });

  it('stores them masked on the entry and warns once for each', () => {
    const logger = new Logger();
    logger.registerSecret('s3cret');
    logger.stepEnd(0, step, 'success', 1, undefined, ['pw s3cret', 'boom']);

    expect(logger.getLogs()[0].consoleErrors).toEqual(['pw ***', 'boom']);
    expect(console.warn).toHaveBeenCalledTimes(2);
    expect(console.warn).toHaveBeenCalledWith('[waf] WARN  console error during "save": pw ***');
  });

  it('leaves the key off when there are none', () => {
    const logger = new Logger();
    logger.stepEnd(0, step, 'success', 1, undefined, []);
    expect(logger.getLogs()[0]).not.toHaveProperty('consoleErrors');
  });

  it('appends late errors to the last entry that ran', () => {
    const logger = new Logger();
    logger.registerSecret('s3cret');
    logger.stepEnd(0, step, 'success', 1, undefined, ['first']);
    logger.stepEnd(1, step, 'skipped', 1);
    logger.appendConsoleErrors(['late s3cret']);

    expect(logger.getLogs().map((l) => l.consoleErrors)).toEqual([
      ['first', 'late ***'],
      undefined,
    ]);
  });

  it('only prints when no entry from the start index ran', () => {
    const logger = new Logger();
    logger.stepEnd(0, step, 'success', 1);
    logger.appendConsoleErrors(['late'], 1);
    logger.appendConsoleErrors([]);

    expect(logger.getLogs()[0]).not.toHaveProperty('consoleErrors');
    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith('[waf] WARN  console error during "unknown": late');
  });
});

describe('Logger — escaped forms of a secret', () => {
  const secret = 'p&ss "w<o>rd\u00a0x';

  it.each([
    ['HTML text', 'p&amp;ss "w&lt;o&gt;rd&nbsp;x'],
    ['HTML attribute, angles escaped', 'p&amp;ss &quot;w&lt;o&gt;rd&nbsp;x'],
    ['HTML attribute, angles raw', 'p&amp;ss &quot;w<o>rd&nbsp;x'],
    ['form-encoded', 'p%26ss+%22w%3Co%3Erd%C2%A0x'],
  ])('masks the %s form', (_form, encoded) => {
    const logger = new Logger();
    logger.registerSecret(secret);
    expect(logger.redactValue(`[${encoded}]`)).toBe('[***]');
  });
});
