import { describe, it, expect, vi } from 'vitest';
import type { Browser, Page } from 'playwright';
import path from 'path';
import {
  click,
  typeText,
  clear,
  selectOption,
  hover,
  setInputFiles,
  setChecked,
  scrollIntoView,
} from './interaction';
import { scrapeText, scrapeAttribute } from './read';
import { waitForNavigation } from './wait';
import { RuntimeContext } from '../context';
import { Logger } from '../logger';
import type { Step } from '../index';

function fakePage() {
  const done = () => vi.fn().mockResolvedValue(undefined);
  return {
    waitForSelector: done(),
    waitForLoadState: done(),
    click: done(),
    fill: done(),
    selectOption: done(),
    hover: done(),
    setInputFiles: done(),
    setChecked: done(),
    textContent: done(),
    getAttribute: done(),
  };
}

async function runHandler(handler: typeof click, step: Partial<Step>) {
  const page = fakePage();
  const logger = new Logger();
  const context = new RuntimeContext({ name: 't', browser: { headless: true }, steps: [] }, logger);
  await handler(
    { action: 'click', selector: '#x', ...step },
    context,
    page as unknown as Page,
    null as unknown as Browser,
    logger,
  );
  return page;
}

describe.each([
  ['click', click, 'click', ['#x']],
  ['type', typeText, 'fill', ['#x', '']],
  ['clear', clear, 'fill', ['#x', '']],
  ['select-option', selectOption, 'selectOption', ['#x', '']],
  ['hover', hover, 'hover', ['#x']],
] as const)('%s timeouts', (_name, handler, method, args) => {
  it('applies step.timeout to the wait and to the action', async () => {
    const page = await runHandler(handler, { timeout: 123 });

    expect(page.waitForSelector).toHaveBeenCalledWith('#x', { timeout: 123 });
    expect(page[method]).toHaveBeenCalledWith(...args, { timeout: 123 });
  });

  it('keeps 10000 for the wait and the Playwright default for the action', async () => {
    const page = await runHandler(handler, {});

    expect(page.waitForSelector).toHaveBeenCalledWith('#x', { timeout: 10000 });
    expect(page[method]).toHaveBeenCalledWith(...args, { timeout: undefined });
  });
});

describe.each([
  ['scrape-text', scrapeText],
  ['scrape-attribute', scrapeAttribute],
])('%s timeouts', (_name, handler) => {
  it.each([
    [123, 123],
    [undefined, 10000],
  ])('waits with step.timeout %s as %i', async (timeout, expected) => {
    const page = await runHandler(handler, { timeout });

    expect(page.waitForSelector).toHaveBeenCalledWith('#x', { timeout: expected });
  });
});

describe('set-input-files', () => {
  it('waits for the input to be attached, then sets the resolved path, with step.timeout on both', async () => {
    const page = await runHandler(setInputFiles, { argument: 'files/cv.pdf', timeout: 123 });

    expect(page.waitForSelector).toHaveBeenCalledWith('#x', { state: 'attached', timeout: 123 });
    expect(page.setInputFiles).toHaveBeenCalledWith('#x', path.resolve('files/cv.pdf'), {
      timeout: 123,
    });
    expect(page.waitForSelector.mock.invocationCallOrder[0]).toBeLessThan(
      page.setInputFiles.mock.invocationCallOrder[0],
    );
  });

  it('keeps 10000 for the wait and the Playwright default for the action', async () => {
    const page = await runHandler(setInputFiles, { argument: '/abs/cv.pdf' });

    expect(page.waitForSelector).toHaveBeenCalledWith('#x', { state: 'attached', timeout: 10000 });
    expect(page.setInputFiles).toHaveBeenCalledWith('#x', '/abs/cv.pdf', { timeout: undefined });
  });
});

describe('set-checked', () => {
  it.each([
    ['true', true],
    ['false', false],
  ])('sets %s, with step.timeout on the wait and the action', async (argument, checked) => {
    const page = await runHandler(setChecked, { argument, timeout: 123 });

    expect(page.waitForSelector).toHaveBeenCalledWith('#x', { timeout: 123 });
    expect(page.setChecked).toHaveBeenCalledWith('#x', checked, { timeout: 123 });
  });

  it('keeps 10000 for the wait and the Playwright default for the action', async () => {
    const page = await runHandler(setChecked, { argument: 'true' });

    expect(page.waitForSelector).toHaveBeenCalledWith('#x', { timeout: 10000 });
    expect(page.setChecked).toHaveBeenCalledWith('#x', true, { timeout: undefined });
  });

  it.each(['yes', 'TRUE', '', undefined])(
    'rejects argument %j before waiting',
    async (argument) => {
      const page = fakePage();
      const logger = new Logger();
      const context = new RuntimeContext(
        { name: 't', browser: { headless: true }, steps: [] },
        logger,
      );

      await expect(
        setChecked(
          { action: 'set-checked', selector: '#x', argument },
          context,
          page as unknown as Page,
          null as unknown as Browser,
          logger,
        ),
      ).rejects.toThrow('set-checked requires argument to be "true" or "false"');
      expect(page.waitForSelector).not.toHaveBeenCalled();
      expect(page.setChecked).not.toHaveBeenCalled();
    },
  );
});

describe('scroll-into-view', () => {
  async function runScroll(step: Partial<Step>) {
    const scrollIntoViewIfNeeded = vi.fn().mockResolvedValue(undefined);
    const page = { waitForSelector: vi.fn().mockResolvedValue({ scrollIntoViewIfNeeded }) };
    const logger = new Logger();
    const context = new RuntimeContext(
      { name: 't', browser: { headless: true }, steps: [] },
      logger,
    );
    await scrollIntoView(
      { action: 'scroll-into-view', selector: '#x', ...step },
      context,
      page as unknown as Page,
      null as unknown as Browser,
      logger,
    );
    return { page, scrollIntoViewIfNeeded };
  }

  it('waits for the element to be attached, then scrolls it, with step.timeout on both', async () => {
    const { page, scrollIntoViewIfNeeded } = await runScroll({ timeout: 123 });

    expect(page.waitForSelector).toHaveBeenCalledWith('#x', { state: 'attached', timeout: 123 });
    expect(scrollIntoViewIfNeeded).toHaveBeenCalledWith({ timeout: 123 });
    expect(page.waitForSelector.mock.invocationCallOrder[0]).toBeLessThan(
      scrollIntoViewIfNeeded.mock.invocationCallOrder[0],
    );
  });

  it('keeps 10000 for the wait and the Playwright default for the scroll', async () => {
    const { page, scrollIntoViewIfNeeded } = await runScroll({});

    expect(page.waitForSelector).toHaveBeenCalledWith('#x', { state: 'attached', timeout: 10000 });
    expect(scrollIntoViewIfNeeded).toHaveBeenCalledWith({ timeout: undefined });
  });

  it('prefixes an xpath selector', async () => {
    const { page } = await runScroll({ selector: '//a', selectorType: 'xpath' });

    expect(page.waitForSelector).toHaveBeenCalledWith('xpath=//a', expect.anything());
  });
});

describe('wait-for-navigation timeout', () => {
  it.each([123, undefined])('passes step.timeout %s through', async (timeout) => {
    const page = await runHandler(waitForNavigation, { timeout });

    expect(page.waitForLoadState).toHaveBeenCalledWith('networkidle', { timeout });
  });
});
