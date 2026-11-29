import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import path from 'path';
import { run } from '../../src/index';
import type { Step, WafConfig } from '../../src/index';

const fixtures = path.resolve(__dirname, '../fixtures');
const fixtureUrl = 'file://' + path.join(fixtures, 'records.html');
// config objects resolve fragment paths against the working directory
const fragment = (name: string): string => path.join(fixtures, 'fragments', `${name}.yaml`);

const useRecord = (name: string, extra: Record<string, string> = {}): Step => ({
  action: 'use',
  file: fragment(name),
  with: { name: '{{ctx.item.record}}', ...extra },
});

function config(body: Step[]): WafConfig {
  return {
    name: 'fragments',
    browser: { headless: true },
    steps: [
      { action: 'browser-open', argument: fixtureUrl },
      {
        action: 'use',
        file: fragment('login'),
        with: { email: 'admin@example.test', password: '{{env.WAF_FRAGMENT_PASSWORD}}' },
      },
      {
        action: 'loop',
        items: [{ record: 'faq-1' }, { record: 'designation-1' }],
        steps: body,
      },
    ],
    // runs after all fragment cleanup, so it sees the whole history
    finally: [
      { action: 'scrape-text', selector: '#audit', target: 'audit' },
      { action: 'browser-close' },
    ],
  };
}

beforeEach(() => {
  vi.stubEnv('WAF_FRAGMENT_PASSWORD', 'not-a-real-password');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('use — fragments shared by two modules', () => {
  it('cleans up each module own record, newest first, then logs out', async () => {
    const result = await run({
      config: config([useRecord('create'), useRecord('edit', { title: 'new title' })]),
    });

    expect(result).toMatchObject({ status: 'success', finallyFailures: [] });
    expect(result.context['audit']).toBe(
      'login;create faq-1;edit faq-1 new title;create designation-1;' +
        'edit designation-1 new title;delete designation-1;delete faq-1;logout;',
    );
  });

  it('still cleans up both records when a later assertion fails', async () => {
    const result = await run({
      config: config([
        useRecord('create'),
        // passes for the first module, fails once the second record exists
        { action: 'assert-not-exists', selector: '[data-record="designation-1"]' },
      ]),
    });

    expect(result.status).toBe('failed');
    expect(result.context['audit']).toBe(
      'login;create faq-1;create designation-1;delete designation-1;delete faq-1;logout;',
    );
  });

  it('passes a full create, edit, delete cycle for both', async () => {
    const result = await run({
      config: config([useRecord('create'), useRecord('edit', { title: 'x' }), useRecord('delete')]),
    });

    expect(result).toMatchObject({ status: 'success', finallyFailures: [] });
    expect(result.context['audit']).toBe(
      'login;create faq-1;edit faq-1 x;delete faq-1;' +
        'create designation-1;edit designation-1 x;delete designation-1;logout;',
    );
    // the safety-net deletes found nothing to delete
    const cleanup = result.log.filter((l) => l.phase === 'finally');
    expect(cleanup.filter((l) => l.status === 'skipped')).toHaveLength(2);
    expect(cleanup.filter((l) => l.status === 'ignored')).toHaveLength(0);
  });
});
