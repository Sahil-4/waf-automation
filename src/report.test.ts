import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { buildJsonReport, buildJUnitReport, escapeXml, writeReportFile } from './report';
import type { RunResult } from './index';
import type { StepLogEntry } from './logger';

function entry(overrides: Partial<StepLogEntry> = {}): StepLogEntry {
  return {
    stepIndex: 0,
    label: 'step',
    action: 'click',
    status: 'success',
    durationMs: 1500,
    phase: 'main',
    ...overrides,
  };
}

function makeResult(log: StepLogEntry[], overrides: Partial<RunResult> = {}): RunResult {
  const failed = log.some((e) => e.status === 'failed' || e.status === 'soft-failed');
  return {
    status: failed ? 'failed' : 'success',
    failedStep: null,
    softFailures: [],
    finallyFailures: [],
    networkEvents: [],
    context: {},
    log,
    durationMs: 2500,
    ...overrides,
  };
}

// Every tag closes, no stray `<` or bare `&` remains, and no character XML 1.0 forbids is left.
function expectWellFormed(xml: string): void {
  // eslint-disable-next-line no-control-regex
  expect(xml).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/);
  const body = xml.replace(/^<\?xml[^>]*\?>\s*/, '');
  const stack: string[] = [];
  let rest = body;
  const tag = /^([^<]*)<(\/?)([a-z]+)((?:\s+[a-z]+="[^"<]*")*)\s*(\/?)>/;
  for (let m = tag.exec(rest); m !== null; m = tag.exec(rest)) {
    expect(m[1]).not.toMatch(/&(?!(amp|lt|gt|quot|apos);)/);
    if (m[2] === '/') {
      expect(stack.pop()).toBe(m[3]);
    } else if (m[5] === '') {
      stack.push(m[3]);
    }
    rest = rest.slice(m[0].length);
  }
  expect(rest.trim()).toBe('');
  expect(stack).toEqual([]);
}

describe('buildJsonReport', () => {
  it('round-trips through JSON.parse and is pretty-printed', () => {
    const result = makeResult([entry({ status: 'failed', error: 'boom' })], {
      context: { a: 1, nested: { b: ['x'] } },
      networkEvents: [
        { url: 'u', method: 'GET', status: 500, severity: 'fail', stepIndex: 0, stepLabel: 's' },
      ],
    });
    const json = buildJsonReport(result);

    expect(JSON.parse(json)).toEqual(result);
    expect(json).toContain('\n  "status"');
  });
});

describe('escapeXml', () => {
  it('escapes the five special characters', () => {
    expect(escapeXml(`a&b<c>d"e'f`)).toBe('a&amp;b&lt;c&gt;d&quot;e&apos;f');
  });

  it('drops characters XML 1.0 cannot hold but keeps tab, newline and non-ASCII', () => {
    expect(escapeXml('\u001b[31mred\u001b[0m\u0000\ud800 ok\t\né😀')).toBe('[31mred[0m ok\t\né😀');
  });
});

describe('buildJUnitReport', () => {
  const log = [
    entry({ label: 'a', status: 'success', durationMs: 1500 }),
    entry({ label: 'b', status: 'failed', error: 'first line\nsecond line' }),
    entry({ label: 'c', status: 'soft-failed', error: 'soft' }),
    entry({ label: 'd', status: 'ignored', error: 'ignored one' }),
    entry({ label: 'e', status: 'skipped', durationMs: 0 }),
  ];

  it('counts tests, failures and skipped, and writes times in seconds', () => {
    const xml = buildJUnitReport(makeResult(log), 'suite.yaml');

    expect(xml).toContain(
      '<testsuite name="suite.yaml" tests="5" failures="3" skipped="1" time="2.500">',
    );
    expect(xml).toContain('<testcase name="a (click)" time="1.500"/>');
    expectWellFormed(xml);
  });

  it('maps each status to its element, with failed/soft-failed/ignored sharing <failure>', () => {
    const xml = buildJUnitReport(makeResult(log), 's');

    expect(xml).toContain(
      '<failure message="first line" type="failed">first line\nsecond line</failure>',
    );
    expect(xml).toContain('<failure message="soft" type="soft-failed">soft</failure>');
    expect(xml).toContain('<failure message="ignored one" type="ignored">ignored one</failure>');
    expect(xml).toContain(
      '<testcase name="e (click)" time="0.000">\n      <skipped/>\n    </testcase>',
    );
    expect(xml.match(/<failure /g)).toHaveLength(3);
    expect(xml.match(/<skipped\/>/g)).toHaveLength(1);
  });

  it('escapes special characters everywhere and stays well-formed', () => {
    const xml = buildJUnitReport(
      makeResult([
        entry({
          label: `A&B <"x">`,
          action: 'assert-text',
          status: 'failed',
          error: `expected "<b>" & 'c'\u001b[31m red`,
        }),
      ]),
      `a&b"<.yaml`,
    );

    expect(xml).toContain('name="a&amp;b&quot;&lt;.yaml"');
    expect(xml).toContain('name="A&amp;B &lt;&quot;x&quot;&gt; (assert-text)"');
    expect(xml).toContain('message="expected &quot;&lt;b&gt;&quot; &amp; &apos;c&apos;[31m red"');
    expectWellFormed(xml);
  });

  it('produces a valid empty suite for an empty log', () => {
    const xml = buildJUnitReport(makeResult([]), 'empty.yaml');

    expect(xml).toContain('<testsuite name="empty.yaml" tests="0" failures="0" skipped="0"');
    expect(xml).not.toContain('<testcase');
    expectWellFormed(xml);
  });

  it('adds a failing testcase when the run failed with no failed step', () => {
    const xml = buildJUnitReport(makeResult([entry()], { status: 'failed' }), 's');

    expect(xml).toContain('tests="2" failures="1"');
    expect(xml).toContain('<testcase name="run (waf)"');
    expect(xml).toContain('See the console output.');
    expectWellFormed(xml);
  });

  it('adds it for a config failure with an empty log', () => {
    const xml = buildJUnitReport(makeResult([], { status: 'failed' }), 's');

    expect(xml).toContain('tests="1" failures="1"');
  });

  it('adds no extra testcase when a step already failed, or the run passed', () => {
    const failedStep = buildJUnitReport(makeResult([entry({ status: 'failed', error: 'x' })]), 's');
    const ignoredOnly = buildJUnitReport(makeResult([entry({ status: 'ignored' })]), 's');

    expect(failedStep).not.toContain('run (waf)');
    expect(ignoredOnly).not.toContain('run (waf)');
  });
});

describe('writeReportFile', () => {
  let tmpDir: string;

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'waf-report-'));
  });

  afterAll(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('creates missing parent directories', async () => {
    const file = path.join(tmpDir, 'a', 'b', 'result.json');
    await writeReportFile(file, '{"ok":true}');

    expect(await fs.readFile(file, 'utf-8')).toBe('{"ok":true}');
  });

  it('overwrites an existing file', async () => {
    const file = path.join(tmpDir, 'again.xml');
    await writeReportFile(file, 'one');
    await writeReportFile(file, 'two');

    expect(await fs.readFile(file, 'utf-8')).toBe('two');
  });

  it('rejects when a parent of the path is a file', async () => {
    const blocker = path.join(tmpDir, 'blocker');
    await fs.writeFile(blocker, 'x');

    await expect(writeReportFile(path.join(blocker, 'result.json'), 'x')).rejects.toThrow();
  });
});
