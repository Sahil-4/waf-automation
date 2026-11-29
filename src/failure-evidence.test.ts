import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import type { Page } from 'playwright';
import { captureFailureEvidence } from './failure-evidence';
import { Logger } from './logger';

let dir: string;
let logger: Logger;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'waf-evidence-test-'));
  logger = new Logger();
  logger.registerSecret('s3cret');
  vi.mocked(console.warn).mockClear();
});

afterEach(async () => {
  vi.useRealTimers();
  await fs.rm(dir, { recursive: true, force: true });
});

function fakePage(overrides: Record<string, unknown> = {}): Page {
  return {
    url: () => 'http://a/?pw=s3cret',
    content: () => Promise.resolve('<p>s3cret</p>'),
    screenshot: vi.fn(async ({ path: file }: { path: string }) => fs.writeFile(file, 'png')),
    ...overrides,
  } as unknown as Page;
}

const files = async (): Promise<string[]> => (await fs.readdir(dir)).sort();
const read = async (suffix: string): Promise<string> => {
  const name = (await files()).find((file) => file.endsWith(suffix)) ?? '';
  return fs.readFile(path.join(dir, name), 'utf-8');
};
const warnings = (): string =>
  vi
    .mocked(console.warn)
    .mock.calls.map((call) => String(call[0]))
    .join('\n');

describe('captureFailureEvidence', () => {
  it('writes the three files with masked HTML and URL', async () => {
    const page = fakePage();

    await captureFailureEvidence(path.join(dir), page, 'save: ../the <form>', logger);

    const names = await files();
    expect(names.map((n) => n.slice(n.indexOf('.')))).toEqual(['.html', '.png', '.url.txt']);
    expect(names[0]).toMatch(/^save-the-form--\d{4}-\d\d-\d\dT[\d-]+Z-[0-9a-f]{6}\.html$/);
    expect(await read('.html')).toBe('<p>***</p>');
    expect(await read('.url.txt')).toBe('http://a/?pw=***');
    expect(page.screenshot).toHaveBeenCalledWith(
      expect.objectContaining({ fullPage: true, timeout: 10000 }),
    );
  });

  it('creates the directory, truncates long labels and never overwrites', async () => {
    const nested = path.join(dir, 'a', 'b');
    const label = 'x'.repeat(200);

    await captureFailureEvidence(nested, fakePage(), label, logger);
    await captureFailureEvidence(nested, fakePage(), label, logger);

    const names = await fs.readdir(nested);
    expect(names).toHaveLength(6);
    expect(names.every((n) => n.startsWith(`${'x'.repeat(80)}-2`))).toBe(true);
  });

  it('does nothing without a failureDir', async () => {
    const page = fakePage();

    await captureFailureEvidence(undefined, page, 'save', logger);

    expect(page.screenshot).not.toHaveBeenCalled();
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('warns and writes nothing without a page', async () => {
    await captureFailureEvidence(dir, null, 'save', logger);

    expect(await files()).toEqual([]);
    expect(warnings()).toContain('No browser page');
  });

  it.each([
    ['screenshot', { screenshot: () => Promise.reject(new Error('gone s3cret')) }, '.png'],
    ['HTML', { content: () => Promise.reject(new Error('gone s3cret')) }, '.html'],
    [
      'URL',
      {
        url: () => {
          throw new Error('gone s3cret');
        },
      },
      '.url.txt',
    ],
  ])('still saves the others when the %s fails', async (what, overrides, missing) => {
    await captureFailureEvidence(dir, fakePage(overrides), 'save', logger);

    const names = await files();
    expect(names).toHaveLength(2);
    expect(names.some((n) => n.endsWith(missing))).toBe(false);
    expect(warnings()).toContain(`Could not save failure ${what} for "save": gone ***`);
  });

  it('warns instead of throwing when the directory cannot be created', async () => {
    const file = path.join(dir, 'taken');
    await fs.writeFile(file, '');

    await expect(captureFailureEvidence(file, fakePage(), 'save', logger)).resolves.toBeUndefined();

    expect(warnings()).toContain('Could not save failure evidence');
  });

  it('gives up on an HTML read that never settles', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const content = vi.fn(() => new Promise<string>(() => {}));

    const done = captureFailureEvidence(dir, fakePage({ content }), 'save', logger);
    await vi.waitFor(() => expect(content).toHaveBeenCalled(), { interval: 5 });
    await vi.advanceTimersByTimeAsync(10000);
    await done;

    expect(warnings()).toContain('page.content() timed out after 10000ms');
  });
});
