import { describe, it, expect, vi } from 'vitest';
import { RuntimeContext } from './context';
import { Logger } from './logger';
import type { WafConfig } from './index';

function makeConfig(variables?: Record<string, string>): WafConfig {
  return {
    name: 'test',
    browser: { headless: true },
    variables,
    steps: [],
  };
}

describe('RuntimeContext', () => {
  it('set/get roundtrip', () => {
    const ctx = new RuntimeContext(makeConfig(), new Logger());
    ctx.set('foo', 'bar');
    expect(ctx.get('foo')).toBe('bar');
  });

  it('get returns undefined for an unset key', () => {
    const ctx = new RuntimeContext(makeConfig(), new Logger());
    expect(ctx.get('missing')).toBeUndefined();
  });

  it('has() reports whether a key was actually set', () => {
    const ctx = new RuntimeContext(makeConfig(), new Logger());
    expect(ctx.has('foo')).toBe(false);
    ctx.set('foo', undefined);
    expect(ctx.has('foo')).toBe(true);
  });

  it('all() returns a snapshot of every stored key', () => {
    const ctx = new RuntimeContext(makeConfig(), new Logger());
    ctx.set('a', 1);
    ctx.set('b', 'two');
    expect(ctx.all()).toEqual({ a: 1, b: 'two' });
  });

  it('constructor merges config.variables into the store', () => {
    const ctx = new RuntimeContext(
      makeConfig({ pageCounter: '1', outputDir: './output' }),
      new Logger(),
    );
    expect(ctx.all()).toEqual({ pageCounter: '1', outputDir: './output' });
  });

  it('constructor works with no variables field at all', () => {
    const ctx = new RuntimeContext(makeConfig(undefined), new Logger());
    expect(ctx.all()).toEqual({});
  });

  it('interpolates a string value', () => {
    const ctx = new RuntimeContext(makeConfig(), new Logger());
    ctx.set('name', 'world');
    expect(ctx.interpolate('hello {{ctx.name}}')).toBe('hello world');
  });

  it('interpolates a number value', () => {
    const ctx = new RuntimeContext(makeConfig(), new Logger());
    ctx.set('count', 5);
    expect(ctx.interpolate('count: {{ctx.count}}')).toBe('count: 5');
  });

  it('interpolates a boolean value', () => {
    const ctx = new RuntimeContext(makeConfig(), new Logger());
    ctx.set('flag', true);
    expect(ctx.interpolate('flag: {{ctx.flag}}')).toBe('flag: true');
  });

  it('interpolates an object/array value as JSON', () => {
    const ctx = new RuntimeContext(makeConfig(), new Logger());
    ctx.set('items', [{ title: 'a' }, { title: 'b' }]);
    expect(ctx.interpolate('{{ctx.items}}')).toBe('[{"title":"a"},{"title":"b"}]');
  });

  it('interpolates null and undefined as an empty string', () => {
    const ctx = new RuntimeContext(makeConfig(), new Logger());
    ctx.set('nullVal', null);
    ctx.set('undefinedVal', undefined);
    expect(ctx.interpolate('[{{ctx.nullVal}}]')).toBe('[]');
    expect(ctx.interpolate('[{{ctx.undefinedVal}}]')).toBe('[]');
  });

  it('leaves an unresolved token as-is and warns', () => {
    const logger = new Logger();
    const warnSpy = vi.spyOn(logger, 'warn');
    const ctx = new RuntimeContext(makeConfig(), logger);
    expect(ctx.interpolate('{{ctx.missing}}')).toBe('{{ctx.missing}}');
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('{{ctx.missing}}'));
  });

  it('interpolates multiple tokens in one string', () => {
    const ctx = new RuntimeContext(makeConfig(), new Logger());
    ctx.set('a', 'foo');
    ctx.set('b', 'bar');
    expect(ctx.interpolate('{{ctx.a}}-{{ctx.b}}')).toBe('foo-bar');
  });

  it('resolves a dot path three levels deep, including array indexes', () => {
    const ctx = new RuntimeContext(makeConfig(), new Logger());
    ctx.set('created', { body: { data: { id: 42 } }, list: [{ name: 'first' }] });
    expect(ctx.interpolate('/faq/{{ctx.created.body.data.id}}')).toBe('/faq/42');
    expect(ctx.interpolate('{{ctx.created.list.0.name}}')).toBe('first');
    expect(ctx.interpolate('{{ctx.created.body.data}}')).toBe('{"id":42}');
  });

  it.each([
    ['a missing nested property', 'created.body.missing'],
    ['a path into a string', 'name.x'],
    ['a path into null', 'nothing.x'],
    ['an inherited property', 'created.constructor'],
    ['a missing root', 'absent.body'],
  ])('leaves %s as-is and warns', (_case, key) => {
    const logger = new Logger();
    const warnSpy = vi.spyOn(logger, 'warn');
    const ctx = new RuntimeContext(makeConfig(), logger);
    ctx.set('created', { body: {} });
    ctx.set('name', 'world');
    ctx.set('nothing', null);
    expect(ctx.interpolate(`{{ctx.${key}}}`)).toBe(`{{ctx.${key}}}`);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining(`{{ctx.${key}}}`));
  });

  it('resolves a flat key containing a dot before trying it as a nested path', () => {
    const ctx = new RuntimeContext(makeConfig({ 'page.title': 'flat' }), new Logger());
    ctx.set('page', { title: 'nested' });
    expect(ctx.interpolate('{{ctx.page.title}}')).toBe('flat');
  });

  it('resolves {{env.NAME}} and registers the value as a secret', () => {
    vi.stubEnv('WAF_TEST_VALUE', 's3cret');
    const logger = new Logger();
    const register = vi.spyOn(logger, 'registerSecret');
    const ctx = new RuntimeContext(makeConfig(), logger);

    expect(ctx.interpolate('pw={{env.WAF_TEST_VALUE}}')).toBe('pw=s3cret');
    expect(register).toHaveBeenCalledWith('s3cret');
    vi.unstubAllEnvs();
  });

  it('leaves an unset env token as-is and warns, with no dot-path traversal', () => {
    const logger = new Logger();
    const warnSpy = vi.spyOn(logger, 'warn');
    const ctx = new RuntimeContext(makeConfig(), logger);

    expect(ctx.interpolate('{{env.PATH.length}}')).toBe('{{env.PATH.length}}');
    expect(ctx.interpolate('{{env.constructor}}')).toBe('{{env.constructor}}');
    expect(warnSpy).toHaveBeenCalledTimes(2);
  });

  it('does not expand an env token that arrives through a ctx value', () => {
    vi.stubEnv('WAF_TEST_VALUE', 's3cret');
    const ctx = new RuntimeContext(makeConfig(), new Logger());
    ctx.set('scraped', '{{env.WAF_TEST_VALUE}}');

    expect(ctx.interpolate('{{ctx.scraped}}')).toBe('{{env.WAF_TEST_VALUE}}');
    vi.unstubAllEnvs();
  });

  it('passes through a string with no tokens unchanged', () => {
    const ctx = new RuntimeContext(makeConfig(), new Logger());
    expect(ctx.interpolate('no tokens here')).toBe('no tokens here');
  });
});

describe('RuntimeContext — queued cleanup', () => {
  const make = (): RuntimeContext =>
    new RuntimeContext({ name: 't', browser: { headless: true }, steps: [] }, new Logger());

  it('keeps one group per call, oldest first, and hands out copies', () => {
    const ctx = make();
    const first = [{ action: 'log' as const }];
    ctx.addFinallySteps(first);
    ctx.addFinallySteps([{ action: 'reload' }]);
    first.push({ action: 'log' });
    ctx.getFinallySteps()[0].push({ action: 'log' });
    ctx.getFinallySteps().pop();

    expect(ctx.getFinallySteps()).toEqual([[{ action: 'log' }], [{ action: 'reload' }]]);
  });

  it('marks pre-resolved steps by identity', () => {
    const ctx = make();
    const step = { action: 'log' as const };
    ctx.markPreResolved(step);

    expect(ctx.isPreResolved(step)).toBe(true);
    expect(ctx.isPreResolved({ ...step })).toBe(false);
  });
});

describe('RuntimeContext — network events', () => {
  const event = { url: 'http://a/x', method: 'GET', status: 500, severity: 'fail' as const };

  it('buffers until tagged, then tags each event only once', () => {
    const ctx = new RuntimeContext(
      { name: 't', browser: { headless: true }, steps: [] },
      new Logger(),
    );
    ctx.recordNetworkEvent(event);
    expect(ctx.getNetworkEvents()).toEqual([]);

    expect(ctx.tagPendingNetworkEvents(1, 'save')).toEqual([
      { ...event, stepIndex: 1, stepLabel: 'save' },
    ]);
    expect(ctx.tagPendingNetworkEvents(2, 'next')).toEqual([]);
    ctx.recordNetworkEvent({ ...event, status: 404 });
    ctx.tagPendingNetworkEvents(3, 'last');
    ctx.getNetworkEvents().pop();

    expect(ctx.getNetworkEvents().map((e) => [e.stepIndex, e.status])).toEqual([
      [1, 500],
      [3, 404],
    ]);
  });
});

describe('RuntimeContext — console errors', () => {
  it('buffers in order and empties on drain', () => {
    const ctx = new RuntimeContext(
      { name: 't', browser: { headless: true }, steps: [] },
      new Logger(),
    );
    ctx.recordConsoleError('a');
    ctx.recordConsoleError('b');

    expect(ctx.drainConsoleErrors()).toEqual(['a', 'b']);
    expect(ctx.drainConsoleErrors()).toEqual([]);
    ctx.recordConsoleError('c');
    expect(ctx.drainConsoleErrors()).toEqual(['c']);
  });
});

describe('RuntimeContext — captured errors', () => {
  it('marks error objects by identity and ignores non-objects', () => {
    const ctx = new RuntimeContext(
      { name: 't', browser: { headless: true }, steps: [] },
      new Logger(),
    );
    const error = new Error('boom');
    ctx.markCaptured(error);
    ctx.markCaptured('boom');
    ctx.markCaptured(null);

    expect(ctx.isCaptured(error)).toBe(true);
    expect(ctx.isCaptured(new Error('boom'))).toBe(false);
    expect(ctx.isCaptured('boom')).toBe(false);
    expect(ctx.isCaptured(null)).toBe(false);
  });
});
