import { describe, it, expect } from 'vitest';
import { validateTokens } from './env';
import type { Step, WafConfig } from './index';

function config(steps: unknown[], extra: Record<string, unknown> = {}): WafConfig {
  return {
    name: 't',
    browser: { headless: true },
    steps: steps as Step[],
    ...extra,
  };
}

describe('validateTokens — environment variables', () => {
  it('accepts tokens in every interpolated field when the variables are set', () => {
    const steps = [
      {
        action: 'if',
        selector: '{{env.A}}',
        argument: '{{env.A}}-{{ctx.x}}',
        target: '{{env.EMPTY}}',
        ifExists: '#{{env.A}}',
        condition: { type: 'context-equals', selector: '{{env.A}}', key: '{{ctx.k}}', value: 3 },
      },
    ];
    expect(() => validateTokens(config(steps), { A: '1', EMPTY: '' })).not.toThrow();
  });

  it('lists every missing variable once, across nested steps and conditions', () => {
    const steps = [
      { action: 'type', selector: '{{env.SEL}}', argument: '{{env.PASSWORD}}' },
      {
        action: 'if-else',
        condition: {
          type: 'context-equals',
          selector: '{{env.COND_SEL}}',
          key: '{{env.COND_KEY}}',
          value: '{{env.COND_VALUE}}',
        },
        steps: [{ action: 'log', argument: '{{env.PASSWORD}} {{env.CHILD}}' }],
        elseSteps: [{ action: 'store-value', target: '{{env.ELSE}}' }],
      },
    ];
    expect(() => validateTokens(config(steps), {})).toThrow(
      /^Missing environment variable\(s\): SEL, PASSWORD, COND_SEL, COND_KEY, COND_VALUE, CHILD, ELSE$/,
    );
  });

  it('checks finally steps the same way as steps', () => {
    const cleanup = [{ action: 'click', selector: '{{ctx.id}}', argument: '{{env.CLEANUP}}' }];
    expect(() => validateTokens(config([], { finally: cleanup }), { CLEANUP: 'x' })).not.toThrow();
    expect(() => validateTokens(config([], { finally: cleanup }), {})).toThrow(
      'Missing environment variable(s): CLEANUP',
    );
  });

  it('collects variables referenced by "with" values', () => {
    const steps = [{ action: 'use', file: 'f.yaml', with: { pw: '{{env.PW}}', n: 1 } }];
    expect(() => validateTokens(config(steps), { PW: 'x' })).not.toThrow();
    expect(() => validateTokens(config(steps), {})).toThrow(
      /^Missing environment variable\(s\): PW$/,
    );
  });

  it('collects variables referenced by cookie string fields', () => {
    const steps = [
      {
        action: 'add-cookies',
        cookies: [{ name: 'sid', value: '{{env.SID}}', domain: '{{env.HOST}}', path: '/' }],
      },
    ];
    expect(() => validateTokens(config(steps), { SID: 'x', HOST: 'h' })).not.toThrow();
    expect(() => validateTokens(config(steps), {})).toThrow(
      /^Missing environment variable\(s\): SID, HOST$/,
    );
  });

  it('collects a variable referenced only by ifExists', () => {
    const steps = [{ action: 'click', ifExists: '#{{env.ROW}}' }];
    expect(() => validateTokens(config(steps), {})).toThrow(
      /^Missing environment variable\(s\): ROW$/,
    );
  });

  it('does not treat an inherited object property as a set variable', () => {
    expect(() =>
      validateTokens(config([{ action: 'log', argument: '{{env.toString}}' }]), {}),
    ).toThrow('Missing environment variable(s): toString');
  });
});

describe('validateTokens — misplaced tokens', () => {
  it.each([
    ['variables.pw', { variables: { pw: '{{env.PW}}' } }],
    ['browser.storageState', { browser: { headless: true, storageState: '{{ctx.p}}' } }],
    ['name', { name: 'run {{env.PW}}' }],
    ['description', { description: '{{ctx.x}}' }],
    ['finally[0].label', { finally: [{ label: '{{ctx.x}}' }] }],
  ])('rejects a token in %s', (path, extra) => {
    expect(() => validateTokens(config([], extra), { PW: 'x' })).toThrow(
      `Interpolation token not allowed in: ${path}`,
    );
  });

  it.each([
    ['steps[0].label', { label: '{{ctx.x}}' }],
    ['steps[0].waitForResponse.url', { waitForResponse: { url: '**/{{ctx.id}}' } }],
    ['steps[0].prefix', { prefix: '{{env.PW}}' }],
    ['steps[0].file', { file: '{{env.PW}}.yaml' }],
    ['steps[0].with', { with: '{{ctx.all}}' }],
    ['steps[0].with.a[0]', { with: { a: ['{{ctx.x}}'] } }],
    ['steps[0].items[0].path', { items: [{ path: '/{{ctx.id}}' }] }],
    ['steps[0].as', { as: '{{ctx.name}}' }],
    ['steps[0].cookies[0].sameSite', { cookies: [{ name: 'a', sameSite: '{{env.PW}}' }] }],
    ['steps[0].cookies', { cookies: '{{env.PW}}' }],
    ['steps[0].cookies[1]', { cookies: [{ name: 'a' }, '{{ctx.x}}'] }],
    ['steps[0].condition.type', { condition: { type: '{{ctx.t}}' } }],
    ['steps[0].condition', { condition: '{{ctx.t}}' }],
    ['steps[0].steps', { steps: '{{ctx.t}}' }],
    ['steps[0].elseSteps[0].label', { elseSteps: [{ label: '{{env.PW}}' }] }],
  ])('rejects a token in %s', (path, fields) => {
    expect(() => validateTokens(config([{ action: 'log', ...fields }]), { PW: 'x' })).toThrow(
      `Interpolation token not allowed in: ${path}`,
    );
  });

  it('reports misplaced tokens and missing variables together', () => {
    const steps = [{ action: 'log', label: '{{ctx.a}}', argument: '{{env.NOPE}}' }];
    expect(() => validateTokens(config(steps), {})).toThrow(
      'Interpolation token not allowed in: steps[0].label. Missing environment variable(s): NOPE',
    );
  });

  it('tolerates malformed steps without throwing a TypeError', () => {
    expect(() => validateTokens(config([null, 'text', 7]), {})).not.toThrow();
  });
});
