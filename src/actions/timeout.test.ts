import { describe, it, expect, vi } from 'vitest';
import type { Browser, Page } from 'playwright';
import { click, typeText, clear, selectOption, hover } from './interaction';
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

describe('wait-for-navigation timeout', () => {
  it.each([123, undefined])('passes step.timeout %s through', async (timeout) => {
    const page = await runHandler(waitForNavigation, { timeout });

    expect(page.waitForLoadState).toHaveBeenCalledWith('networkidle', { timeout });
  });
});
