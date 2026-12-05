import { errors, type Browser, type Page, type Response } from 'playwright';
import type { Step } from '../index';
import type { RuntimeContext } from '../context';
import type { Logger } from '../logger';

const DEFAULT_TIMEOUT_MS = 10000;
const REGEX_PREFIX = 'regex:';

type ActionHandler = (
  step: Step,
  context: RuntimeContext,
  page: Page,
  browser: Browser,
  logger: Logger,
) => Promise<void>;

/**
 * Tests a URL against a pattern. `regex:<source>` is an unflagged RegExp tested against the whole
 * URL string. Anything else is a glob: `**` matches anything, `*` anything except `/`, and the
 * glob must match the whole URL, query string included.
 */
export function matchesUrlPattern(url: string, pattern: string): boolean {
  if (pattern.startsWith(REGEX_PREFIX)) {
    return new RegExp(pattern.slice(REGEX_PREFIX.length)).test(url);
  }

  // One pass, so the `*` inside an inserted `.*` is not replaced again.
  const source = pattern.replace(/\*\*|\*|[.+?^${}()|[\]\\]/g, (token) => {
    if (token === '**') {
      return '.*';
    }
    return token === '*' ? '[^/]*' : `\\${token}`;
  });
  return new RegExp(`^${source}$`).test(url);
}

/** Builds a `page.waitForResponse` predicate from a step's `waitForResponse` spec. */
export function buildResponseMatcher(
  spec: NonNullable<Step['waitForResponse']>,
): (response: Response) => boolean {
  return (response) =>
    matchesUrlPattern(response.url(), spec.url) &&
    (!spec.method || response.request().method() === spec.method);
}

/**
 * Runs `action` and, if the step has `waitForResponse`, waits for the matching response.
 * Throws if none arrives within the step timeout or its status differs from the expected one.
 * With `store`, saves `{ status, url, body }` to the context (`body` is null if not JSON), even
 * when the status check then fails.
 */
export async function runWithResponseWait(
  action: ActionHandler,
  step: Step,
  context: RuntimeContext,
  page: Page,
  browser: Browser,
  logger: Logger,
): Promise<void> {
  const spec = step.waitForResponse;
  if (spec === undefined) {
    await action(step, context, page, browser, logger);
    return;
  }

  const timeout = step.timeout ?? DEFAULT_TIMEOUT_MS;
  logger.info(`Waiting for response matching "${spec.url}" (timeout: ${timeout}ms)`);
  // Registered before the action so a fast response is not missed.
  const pending = page.waitForResponse(buildResponseMatcher(spec), { timeout });
  // If the action throws, nothing awaits `pending`; its later rejection would crash the process.
  pending.catch(() => {});

  await action(step, context, page, browser, logger);

  let response: Response;
  try {
    response = await pending;
  } catch (err) {
    if (!(err instanceof errors.TimeoutError)) {
      throw err;
    }
    const method = spec.method ? ` method ${spec.method}` : '';
    throw new Error(
      `waitForResponse: no response matching url "${spec.url}"${method} within ${timeout}ms`,
      { cause: err },
    );
  }

  const status = response.status();
  logger.info(`Matched response ${status} "${response.url()}"`);
  // Stored before the status check so later cleanup steps can read a failed response.
  if (spec.store) {
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      logger.warn(`Response body from "${response.url()}" is not JSON; storing body as null`);
    }
    context.set(spec.store, { status, url: response.url(), body });
  }

  if (spec.status !== undefined && status !== spec.status) {
    throw new Error(
      `waitForResponse: expected status ${spec.status} from "${response.url()}", got ${status}`,
    );
  }
}
