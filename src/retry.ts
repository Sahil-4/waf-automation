import type { Step } from './index';
import type { Logger } from './logger';
import { walkSteps } from './walk-steps';

// Waits and clicks only: repeating anything that submits or asserts would be unsafe or pointless.
const RETRYABLE = ['click', 'wait-for-selector', 'wait-for-navigation', 'wait-for-timeout'];
const RETRY_KEYS = ['times', 'delayMs'];

function retryProblem(step: Record<string, unknown>): string | undefined {
  const retry = step['retry'];
  if (retry === undefined) {
    return undefined;
  }
  if (!RETRYABLE.includes(step['action'] as string)) {
    return `retry is only allowed on: ${RETRYABLE.join(', ')}`;
  }
  if (step['waitForResponse'] !== undefined) {
    return 'retry cannot be combined with waitForResponse';
  }
  const options = (typeof retry === 'object' && retry !== null ? retry : {}) as Record<
    string,
    unknown
  >;
  // a mistyped `delayMs` would otherwise be dropped silently
  const unknown = Object.keys(options).filter((key) => !RETRY_KEYS.includes(key));
  if (unknown.length > 0) {
    return `unknown retry key(s): ${unknown.join(', ')}`;
  }
  const { times, delayMs } = options;
  if (!Number.isInteger(times) || (times as number) < 1) {
    return 'retry.times must be a positive integer (retries after the first attempt)';
  }
  if (delayMs !== undefined && !(typeof delayMs === 'number' && delayMs >= 0)) {
    return 'retry.delayMs must be a number of milliseconds, 0 or more';
  }
  return undefined;
}

/** Throws one error listing every invalid `retry` in `steps` and `finally`, nested ones included. */
export function validateRetry(source: { steps?: unknown; finally?: unknown }, context = ''): void {
  const problems: string[] = [];
  const check = (step: Record<string, unknown>, path: string): void => {
    const problem = retryProblem(step);
    if (problem !== undefined) {
      problems.push(`${path}: ${problem}`);
    }
  };
  walkSteps(source.steps, 'steps', check);
  walkSteps(source.finally, 'finally', check);
  if (problems.length > 0) {
    throw new Error(`${context}Invalid retry: ${problems.join('; ')}`);
  }
}

/** Throws if `browser.defaultTimeout` is set to anything but a number of 0 or more. */
export function validateDefaultTimeout(defaultTimeout: unknown): void {
  if (
    defaultTimeout !== undefined &&
    !(typeof defaultTimeout === 'number' && defaultTimeout >= 0)
  ) {
    throw new Error('browser.defaultTimeout must be a number of milliseconds, 0 or more');
  }
}

/**
 * Runs `action`, repeating it up to `step.retry.times` more times while it throws, with
 * `delayMs` between attempts. Rethrows the last error unchanged.
 */
export async function withRetry<T>(
  step: Step,
  logger: Logger,
  action: () => Promise<T>,
): Promise<T> {
  const { times, delayMs } = step.retry ?? { times: 0 };
  for (let attempt = 0; ; attempt++) {
    try {
      return await action();
    } catch (err) {
      if (attempt >= times) {
        throw err;
      }
      const message = err instanceof Error ? err.message : String(err);
      logger.warn(
        `Retry ${attempt + 1} of ${times} for "${step.label ?? step.action}" ` +
          `(up to ${times + 1} attempts in total) after: ${message}`,
      );
      if (delayMs) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
}
