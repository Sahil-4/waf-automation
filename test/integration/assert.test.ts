import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import path from 'path';
import {
  assertText,
  assertVisible,
  assertNotExists,
  assertUrl,
  assertValue,
  assertCount,
  assertEquals,
  AssertionConfigError,
} from '../../src/actions/assert';
import { RuntimeContext } from '../../src/context';
import { Logger } from '../../src/logger';
import type { Step, WafConfig } from '../../src/index';

const fixtureUrl = 'file://' + path.resolve(__dirname, '../fixtures/sample-page.html');
const config: WafConfig = { name: 't', browser: { headless: true }, steps: [] };

let browser: Browser;
let page: Page;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser.close();
});

beforeEach(async () => {
  page = await browser.newPage();
  await page.goto(fixtureUrl);
});

afterEach(async () => {
  await page.close();
});

function check(handler: typeof assertText, step: Omit<Step, 'action'>, action: Step['action']) {
  const logger = new Logger();
  return handler({ action, ...step }, new RuntimeContext(config, logger), page, browser, logger);
}

describe('assert-text', () => {
  const run = (step: Omit<Step, 'action'>) => check(assertText, step, 'assert-text');

  it('defaults to contains when mode is omitted', async () => {
    await expect(run({ selector: '#heading', argument: 'Sample' })).resolves.toBeUndefined();
  });

  it('supports equals and regex', async () => {
    await expect(
      run({ selector: '#heading', argument: 'Sample Page', mode: 'equals' }),
    ).resolves.toBeUndefined();
    await expect(
      run({ selector: '#heading', argument: '^Sample\\s+Page$', mode: 'regex' }),
    ).resolves.toBeUndefined();
  });

  it('fails with the label, expected and actual values', async () => {
    await expect(
      run({ label: 'Title', selector: '#heading', argument: 'wrong text', mode: 'equals' }),
    ).rejects.toThrow(
      'Assertion failed [Title] (assert-text): expected equals "wrong text", got "Sample Page"',
    );
  });

  it('reports a missing element in the assertion format', async () => {
    await expect(run({ selector: '#never-exists', argument: 'x', timeout: 200 })).rejects.toThrow(
      'Assertion failed [assert-text] (assert-text): expected contains "x", got "<element not found>"',
    );
  });

  it('accepts an xpath selector', async () => {
    await expect(
      run({ selector: '//h1', selectorType: 'xpath', argument: 'Sample' }),
    ).resolves.toBeUndefined();
  });

  it('passes a non-timeout error through unchanged', async () => {
    await expect(run({ selector: '###', argument: 'x' })).rejects.not.toThrow('Assertion failed');
  });
});

describe('assert-visible', () => {
  const run = (step: Omit<Step, 'action'>) => check(assertVisible, step, 'assert-visible');

  it('passes for a visible element', async () => {
    await expect(run({ selector: '#exists-target' })).resolves.toBeUndefined();
  });

  it('fails for a hidden element', async () => {
    await expect(run({ selector: '#hidden-target', timeout: 200 })).rejects.toThrow(
      'Assertion failed [assert-visible] (assert-visible): expected element "#hidden-target" to be visible',
    );
  });
});

describe('assert-not-exists', () => {
  const run = (step: Omit<Step, 'action'>) => check(assertNotExists, step, 'assert-not-exists');

  it('passes when nothing matches', async () => {
    await expect(run({ selector: '#never-exists' })).resolves.toBeUndefined();
  });

  it('passes once an existing element is removed', async () => {
    await page.evaluate("setTimeout(() => document.getElementById('exists-target').remove(), 100)");
    await expect(run({ selector: '#exists-target', timeout: 5000 })).resolves.toBeUndefined();
  });

  it('fails for an element that stays, even a hidden one', async () => {
    await expect(run({ selector: '#hidden-target', timeout: 200 })).rejects.toThrow(
      'expected element "#hidden-target" to not exist',
    );
  });
});

describe('assert-url', () => {
  const run = (step: Omit<Step, 'action'>) => check(assertUrl, step, 'assert-url');

  it('passes for the fixture URL, with mode omitted or equals', async () => {
    await expect(run({ argument: 'sample-page.html' })).resolves.toBeUndefined();
    await expect(run({ argument: fixtureUrl, mode: 'equals' })).resolves.toBeUndefined();
  });

  it('fails for a different URL', async () => {
    await expect(run({ argument: 'other-page.html' })).rejects.toThrow(
      `expected contains "other-page.html", got "${fixtureUrl}"`,
    );
  });
});

describe('assert-value', () => {
  const run = (step: Omit<Step, 'action'>) => check(assertValue, step, 'assert-value');

  it('passes for a matching input value', async () => {
    await expect(
      run({ selector: '#prefilled-input', argument: 'prefilled text', mode: 'equals' }),
    ).resolves.toBeUndefined();
  });

  it('fails for a different value', async () => {
    await expect(run({ selector: '#prefilled-input', argument: 'other' })).rejects.toThrow(
      'expected contains "other", got "prefilled text"',
    );
  });

  it('reports a missing element in the assertion format', async () => {
    await expect(run({ selector: '#never-exists', argument: 'x', timeout: 200 })).rejects.toThrow(
      'got "<element not found>"',
    );
  });
});

describe('assert-count', () => {
  const run = (step: Omit<Step, 'action'>) => check(assertCount, step, 'assert-count');

  it.each([
    ['eq', '4'],
    ['gte', '3'],
    ['lte', '5'],
  ] as const)('passes for %s %s', async (op, argument) => {
    await expect(run({ selector: '.item', op, argument })).resolves.toBeUndefined();
  });

  it.each([
    ['eq', '3'],
    ['gte', '5'],
    ['lte', '3'],
  ] as const)('fails for %s %s', async (op, argument) => {
    await expect(run({ selector: '.item', op, argument })).rejects.toThrow(
      `expected count ${op} ${argument}, got 4`,
    );
  });

  it.each([undefined, 'gt', 'toString'])('throws a config error for op %s', async (op) => {
    await expect(run({ selector: '.item', op: op as Step['op'], argument: '4' })).rejects.toThrow(
      AssertionConfigError,
    );
  });
});

describe('assert-equals', () => {
  // null page and browser prove the action never touches them
  const run = (step: Omit<Step, 'action'>) => {
    const logger = new Logger();
    return assertEquals(
      { action: 'assert-equals', ...step },
      new RuntimeContext(config, logger),
      null as unknown as Page,
      null as unknown as Browser,
      logger,
    );
  };

  it('passes for equal values, including both unset', async () => {
    await expect(run({ argument: 'a', target: 'a' })).resolves.toBeUndefined();
    await expect(run({})).resolves.toBeUndefined();
  });

  it('fails with argument as expected and target as actual', async () => {
    await expect(run({ argument: 'a', target: 'b' })).rejects.toThrow(
      'expected equals "a", got "b"',
    );
  });
});
