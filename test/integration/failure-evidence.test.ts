import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { run } from '../../src/index';

const fixtureUrl = 'file://' + path.resolve(__dirname, '../fixtures/secret-page.html');
// every character that HTML or form encoding rewrites
const secret = 'zq9 "k<v>&w';

let dir: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'waf-evidence-it-'));
  vi.stubEnv('WAF_EVIDENCE_SECRET', secret);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(dir, { recursive: true, force: true });
});

describe('failureDir against a real page', () => {
  it('saves screenshot, HTML and URL for a failing assertion, with the secret masked', async () => {
    const result = await run({
      config: {
        name: 'evidence',
        browser: { headless: true },
        failureDir: dir,
        steps: [
          { action: 'browser-open', argument: fixtureUrl },
          { action: 'type', selector: '#pw', argument: '{{env.WAF_EVIDENCE_SECRET}}' },
          { action: 'click', selector: '#submit' },
          { action: 'assert-text', label: 'wrong text', selector: '#echo', argument: 'nope' },
        ],
      },
    });

    expect(result.status).toBe('failed');
    const names = (await fs.readdir(dir)).sort();
    expect(names.map((n) => n.slice(n.indexOf('.')))).toEqual(['.html', '.png', '.url.txt']);
    expect(names.every((n) => n.startsWith('wrong-text-'))).toBe(true);

    const [html, png, url] = await Promise.all(names.map((n) => fs.readFile(path.join(dir, n))));
    // text and attribute forms, then the form-encoded query string
    expect(html.toString()).toContain('<p id="echo" data-value="***">***</p>');
    expect(html.toString()).not.toContain('zq9');
    expect(url.toString()).toMatch(/secret-page\.html\?pw=\*\*\*$/);
    expect(png.length).toBeGreaterThan(1000);
  });
});
