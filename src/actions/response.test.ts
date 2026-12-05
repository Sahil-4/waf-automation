import { describe, it, expect, vi } from 'vitest';
import type { Browser, Page, Response } from 'playwright';
import { matchesUrlPattern, buildResponseMatcher, runWithResponseWait } from './response';
import type { RuntimeContext } from '../context';
import type { Logger } from '../logger';
import type { Step } from '../index';

const url = 'https://gateway.opexedu.loc/api/lms/v1/faqs';

describe('matchesUrlPattern', () => {
  it.each([
    ['a ** glob', '**/lms/v1/faqs'],
    ['a single * glob', 'https://gateway.opexedu.loc/api/lms/*/faqs'],
    ['an exact string', url],
    ['an unanchored regex', 'regex:/api/lms/.*'],
    ['an anchored regex over the whole URL', 'regex:^https://[^/]+/api/lms/v1/faqs$'],
  ])('matches %s', (_name, pattern) => {
    expect(matchesUrlPattern(url, pattern)).toBe(true);
  });

  it.each([
    ['a different path', '**/lms/v1/courses'],
    ['a single * across a slash', 'https://gateway.opexedu.loc/*/faqs'],
    ['a partial string', 'lms/v1'],
    ['a regex that misses', 'regex:/cms/'],
    ['a regex anchored to a path, since the whole URL is tested', 'regex:^/api/lms/.*$'],
    ['a slash-wrapped pattern, which is no longer a regex', '/api/'],
  ])('does not match %s', (_name, pattern) => {
    expect(matchesUrlPattern(url, pattern)).toBe(false);
  });

  it('treats regex-special characters in a glob literally', () => {
    expect(matchesUrlPattern('http://a.test/x?q=(1)', 'http://a.test/x?q=(1)')).toBe(true);
    expect(matchesUrlPattern('http://aXtest/', 'http://a.test/')).toBe(false);
  });

  it.each(['/api/my', '/api/gg', '/lms/v1/faqs'])('treats %s as a plain glob', (pattern) => {
    expect(matchesUrlPattern(url, pattern)).toBe(false);
    expect(matchesUrlPattern(pattern, pattern)).toBe(true);
  });
});

function fakeResponse(method: string): Response {
  return { url: () => url, request: () => ({ method: () => method }) } as unknown as Response;
}

describe('buildResponseMatcher', () => {
  it('ignores the method when spec.method is unset', () => {
    const matcher = buildResponseMatcher({ url: '**/faqs' });
    expect(matcher(fakeResponse('GET'))).toBe(true);
    expect(matcher(fakeResponse('POST'))).toBe(true);
  });

  it('requires the exact method when spec.method is set', () => {
    const matcher = buildResponseMatcher({ url: '**/faqs', method: 'POST' });
    expect(matcher(fakeResponse('POST'))).toBe(true);
    expect(matcher(fakeResponse('GET'))).toBe(false);
  });

  it('rejects a response whose URL does not match', () => {
    expect(buildResponseMatcher({ url: '**/courses' })(fakeResponse('GET'))).toBe(false);
  });
});

describe('runWithResponseWait — error handling', () => {
  const step: Step = { action: 'click', waitForResponse: { url: '**/faqs' } };
  const logger = { info: vi.fn() } as unknown as Logger;

  function call(pending: Promise<Response>, action: () => Promise<void>): Promise<void> {
    const page = { waitForResponse: () => pending } as unknown as Page;
    return runWithResponseWait(action, step, {} as RuntimeContext, page, {} as Browser, logger);
  }

  it('reports the action error and leaves no unhandled rejection', async () => {
    const pending = Promise.reject(new Error('late timeout'));
    await expect(call(pending, () => Promise.reject(new Error('click failed')))).rejects.toThrow(
      'click failed',
    );
  });

  it('passes a non-timeout wait error through unchanged', async () => {
    const pending = Promise.reject(new Error('page closed'));
    await expect(call(pending, () => Promise.resolve())).rejects.toThrow('page closed');
  });
});
