import fs from 'fs/promises';
import path from 'path';
import type { RunResult } from './index';
import type { StepLogEntry } from './logger';

// Characters XML 1.0 cannot hold even escaped: most control characters, U+FFFE/U+FFFF and
// unpaired surrogates. Playwright error text can carry ANSI escape codes.
/* eslint-disable no-control-regex */
const INVALID_XML =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
/* eslint-enable no-control-regex */
const XML_ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
};

/** Makes text safe for an XML attribute or text node: drops invalid characters, escapes the rest. */
export function escapeXml(text: string): string {
  return text.replace(INVALID_XML, '').replace(/[&<>"']/g, (char) => XML_ENTITIES[char]);
}

/** The whole run as pretty-printed JSON. `run()` has already masked secrets in it. */
export function buildJsonReport(result: RunResult): string {
  return `${JSON.stringify(result, null, 2)}\n`;
}

function seconds(ms: number): string {
  return (ms / 1000).toFixed(3);
}

/*
 * JUnit has pass, failure and skipped; a step log has five statuses:
 *   success                          -> plain <testcase>
 *   failed, soft-failed, ignored     -> <failure type="<status>">
 *   skipped (an `ifExists` miss)     -> <skipped/>
 * The three failure statuses all mean the action itself broke. `onError` and `soft` only decide
 * whether the run goes on, so a dashboard should still show every one. `type` tells them apart.
 */
function isFailure(entry: StepLogEntry): boolean {
  return entry.status === 'failed' || entry.status === 'soft-failed' || entry.status === 'ignored';
}

function testCase(entry: StepLogEntry): string {
  const open = `<testcase name="${escapeXml(`${entry.label} (${entry.action})`)}" time="${seconds(entry.durationMs)}"`;
  if (isFailure(entry)) {
    const error = entry.error ?? '';
    const message = escapeXml(error.split('\n')[0]);
    return `${open}>\n      <failure message="${message}" type="${entry.status}">${escapeXml(error)}</failure>\n    </testcase>`;
  }
  if (entry.status === 'skipped') {
    return `${open}>\n      <skipped/>\n    </testcase>`;
  }
  return `${open}/>`;
}

/**
 * A failed run with no failed or soft-failed step is a config or pre-flight error, or a late
 * network failure. Without a testcase for it the suite would read as green on a failing run.
 */
function runFailureCase(result: RunResult): string | undefined {
  const hasFailedStep = result.log.some((e) => e.status === 'failed' || e.status === 'soft-failed');
  if (result.status !== 'failed' || hasFailedStep) {
    return undefined;
  }
  const message = 'Run failed before or outside any step. See the console output.';
  return `<testcase name="run (waf)" time="0.000">\n      <failure message="${message}" type="failed">${message}</failure>\n    </testcase>`;
}

/** The step log as JUnit XML: one suite, one testcase per entry, times in seconds. */
export function buildJUnitReport(result: RunResult, suiteName: string): string {
  const cases = result.log.map(testCase);
  const runFailure = runFailureCase(result);
  if (runFailure !== undefined) {
    cases.push(runFailure);
  }
  const failures = result.log.filter(isFailure).length + (runFailure === undefined ? 0 : 1);
  const skipped = result.log.filter((e) => e.status === 'skipped').length;
  const attributes = [
    `name="${escapeXml(suiteName)}"`,
    `tests="${cases.length}"`,
    `failures="${failures}"`,
    `skipped="${skipped}"`,
    `time="${seconds(result.durationMs)}"`,
  ].join(' ');
  const body = cases.map((c) => `    ${c}\n`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites>\n  <testsuite ${attributes}>\n${body}  </testsuite>\n</testsuites>\n`;
}

/** Writes a report, creating missing parent directories. Rejects if the path is not writable. */
export async function writeReportFile(filePath: string, content: string): Promise<void> {
  const resolved = path.resolve(filePath);
  await fs.mkdir(path.dirname(resolved), { recursive: true });
  await fs.writeFile(resolved, content, 'utf-8');
}
