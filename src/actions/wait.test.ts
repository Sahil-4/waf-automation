import { describe, it, expect, vi } from 'vitest';
import type { Browser, Page } from 'playwright';
import { waitForSelector } from './wait';
import { RuntimeContext } from '../context';
import { Logger } from '../logger';
import type { Step } from '../index';

async function runWait(step: Partial<Step>): Promise<Page> {
  const page = { waitForSelector: vi.fn().mockResolvedValue(undefined) } as unknown as Page;
  const logger = new Logger();
  await waitForSelector(
    { action: 'wait-for-selector', selector: '#x', ...step },
    new RuntimeContext({ name: 't', browser: { headless: true }, steps: [] }, logger),
    page,
    null as unknown as Browser,
    logger,
  );
  return page;
}

describe('wait-for-selector state', () => {
  it.each(['visible', 'hidden', 'attached', 'detached'] as const)(
    'passes %s through',
    async (state) => {
      const page = await runWait({ state, timeout: 123 });

      expect(page.waitForSelector).toHaveBeenCalledWith('#x', { timeout: 123, state });
    },
  );

  it('defaults to visible', async () => {
    const page = await runWait({});

    expect(page.waitForSelector).toHaveBeenCalledWith('#x', { timeout: 10000, state: 'visible' });
  });
});
