import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { getConfigDir, loadFragment, setConfigDir } from './fragment';
import type { WafConfig } from './index';

let tmpDir: string;

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'waf-fragment-test-'));
});

afterAll(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

async function load(name: string, content: string): ReturnType<typeof loadFragment> {
  const filePath = path.join(tmpDir, name);
  await fs.writeFile(filePath, content, 'utf-8');
  return loadFragment(filePath);
}

describe('loadFragment', () => {
  it.each([
    ['ok.yaml', 'steps:\n  - action: log\nfinally:\n  - action: reload\n'],
    ['ok.json', '{"steps":[{"action":"log"}],"finally":[{"action":"reload"}]}'],
  ])('loads %s without name or browser', async (name, content) => {
    expect(await load(name, content)).toEqual({
      steps: [{ action: 'log' }],
      finally: [{ action: 'reload' }],
    });
  });

  it('rejects a missing file', async () => {
    await expect(loadFragment(path.join(tmpDir, 'nope.yaml'))).rejects.toThrow(/Cannot read/);
  });

  it.each([
    ['bad.yaml', 'steps: [', /YAML parse error/],
    ['bad.json', '{', /JSON parse error/],
    ['list.yaml', '- action: log\n', /must be a YAML\/JSON object/],
    ['no-steps.yaml', 'finally: []\n', /missing required field: steps/],
    ['empty-steps.yaml', 'steps: []\n', /missing required field: steps/],
    ['bad-finally.yaml', 'steps:\n  - action: log\nfinally: nope\n', /finally must be an array/],
  ])('rejects %s', async (name, content, message) => {
    await expect(load(name, content)).rejects.toThrow(message);
  });

  it.each([
    ['direct', '{"steps":[{"action":"use"}]}'],
    ['in-steps', '{"steps":[{"action":"if","steps":[{"action":"use"}]}]}'],
    ['in-else', '{"steps":[{"action":"if-else","elseSteps":[{"action":"use"}]}]}'],
    ['in-finally', '{"steps":[null],"finally":[{"action":"use"}]}'],
  ])('rejects a nested use (%s), naming the file', async (name, content) => {
    await expect(load(`${name}.json`, content)).rejects.toThrow(
      new RegExp(`${name}\\.json" contains a "use" step`),
    );
  });
});

describe('config directory', () => {
  const config: WafConfig = { name: 't', browser: { headless: true }, steps: [] };

  it('defaults to the working directory until one is registered', () => {
    expect(getConfigDir(config)).toBe(process.cwd());
    setConfigDir(config, '/somewhere');
    expect(getConfigDir(config)).toBe('/somewhere');
  });
});

describe('loadFragment — retry', () => {
  it.each([
    ['steps', '{"steps":[{"action":"click","retry":{}}]}', /steps\[0\]: retry\.times/],
    [
      'finally',
      '{"steps":[{"action":"log"}],"finally":[{"action":"click","retry":{"times":1},"waitForResponse":{"url":"x"}}]}',
      /finally\[0\]: retry cannot be combined/,
    ],
  ])('rejects an invalid retry in %s, naming the file', async (where, content, message) => {
    const loading = load(`retry-${where}.json`, content);

    await expect(loading).rejects.toThrow(message);
    await expect(load(`retry-${where}.json`, content)).rejects.toThrow(`retry-${where}.json": `);
  });
});
