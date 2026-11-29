import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import type { Browser, Page } from 'playwright';
import { useAction } from './use';
import { setConfigDir } from '../fragment';
import { RuntimeContext } from '../context';
import { Logger } from '../logger';
import type { Step, WafConfig } from '../index';

const page = { id: 'page' } as unknown as Page;
const browser = { id: 'browser' } as unknown as Browser;

let tmpDir: string;

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'waf-use-test-'));
  const files = {
    'plain.json': { steps: [{ action: 'log' }] },
    'cleanup.json': {
      steps: [{ action: 'log' }],
      finally: [{ action: 'click', selector: '#{{ctx.param.id}}', argument: '{{ctx.made}}' }],
    },
    'nested-steps.json': { steps: [{ action: 'log' }], finally: [{ action: 'loop', steps: [] }] },
    'nested-else.json': {
      steps: [{ action: 'log' }],
      finally: [{ action: 'if-else', elseSteps: [] }],
    },
  };
  for (const [name, content] of Object.entries(files)) {
    await fs.writeFile(path.join(tmpDir, name), JSON.stringify(content), 'utf-8');
  }
});

afterAll(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

function setup() {
  const config: WafConfig = { name: 't', browser: { headless: true }, steps: [] };
  setConfigDir(config, tmpDir);
  const logger = new Logger();
  const context = new RuntimeContext(config, logger);
  const executeSteps = vi.fn().mockResolvedValue(undefined);
  const use = (fields: Partial<Step>): Promise<void> =>
    useAction({ action: 'use', ...fields }, context, page, browser, logger, config, executeSteps);
  return { context, logger, executeSteps, use };
}

describe('useAction', () => {
  it('requires a file', async () => {
    await expect(setup().use({})).rejects.toThrow('use action requires a file');
  });

  it('runs the fragment steps, resolving the file against the config directory', async () => {
    const { context, logger, executeSteps, use } = setup();

    await use({ file: 'plain.json', with: { id: 'a', n: 1 } });

    expect(executeSteps).toHaveBeenCalledWith([{ action: 'log' }], context, page, browser, logger);
    expect(context.get('param')).toEqual({ id: 'a', n: 1 });
    expect(context.getFinallySteps()).toEqual([]);
  });

  it('resolves against the working directory when none is registered', async () => {
    const config: WafConfig = { name: 't', browser: { headless: true }, steps: [] };
    const context = new RuntimeContext(config, new Logger());
    const file = path.relative(process.cwd(), path.join(tmpDir, 'plain.json'));
    const executeSteps = vi.fn().mockResolvedValue(undefined);

    await useAction(
      { action: 'use', file },
      context,
      page,
      browser,
      new Logger(),
      config,
      executeSteps,
    );

    expect(executeSteps).toHaveBeenCalledTimes(1);
  });

  it('clears the previous call parameters when "with" is absent', async () => {
    const { context, use } = setup();
    await use({ file: 'plain.json', with: { id: 'a' } });

    await use({ file: 'plain.json' });

    expect(context.get('param')).toEqual({});
  });

  it.each(['text', ['a'], { a: { b: 1 } }, { a: null }])(
    'rejects "with": %j before running anything',
    async (bad) => {
      const { executeSteps, use } = setup();

      await expect(use({ file: 'plain.json', with: bad as never })).rejects.toThrow(
        'use "with" must map names',
      );
      expect(executeSteps).not.toHaveBeenCalled();
    },
  );

  it('queues the cleanup resolved with the values live when the steps finished', async () => {
    const { context, executeSteps, use } = setup();
    executeSteps.mockImplementation(() => {
      context.set('made', 'record-1');
      return Promise.resolve();
    });

    await use({ file: 'cleanup.json', with: { id: 'a' } });
    context.set('param', { id: 'b' });
    context.set('made', 'record-2');

    const [[step]] = context.getFinallySteps();
    expect(step).toMatchObject({ selector: '#a', argument: 'record-1' });
    expect(context.isPreResolved(step)).toBe(true);
  });

  it('still queues the cleanup when the steps throw, and rethrows', async () => {
    const { context, executeSteps, use } = setup();
    executeSteps.mockRejectedValue(new Error('assert failed'));

    await expect(use({ file: 'cleanup.json', with: { id: 'a' } })).rejects.toThrow('assert failed');

    // a value that never got stored stays literal
    expect(context.getFinallySteps()).toEqual([
      [expect.objectContaining({ selector: '#a', argument: '{{ctx.made}}' })],
    ]);
  });

  it.each(['nested-steps.json', 'nested-else.json'])(
    'rejects a nested block in the cleanup (%s) before running anything',
    async (file) => {
      const { executeSteps, use } = setup();

      await expect(use({ file })).rejects.toThrow('may not contain loop/if/if-else steps');
      expect(executeSteps).not.toHaveBeenCalled();
    },
  );

  it('rejects a fragment with cleanup used inside finally, but allows one without', async () => {
    const { context, logger, executeSteps, use } = setup();
    logger.setPhase('finally');

    await expect(use({ file: 'cleanup.json' })).rejects.toThrow('cannot run when used inside');
    expect(executeSteps).not.toHaveBeenCalled();
    expect(context.getFinallySteps()).toEqual([]);

    await use({ file: 'plain.json' });
    expect(executeSteps).toHaveBeenCalledTimes(1);
  });
});
