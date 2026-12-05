import type { Page, Request } from 'playwright';
import type { WafConfig } from './index';
import type { NetworkEvent, RuntimeContext } from './context';
import type { Logger } from './logger';
import { matchesUrlPattern } from './actions/response';

type NetworkConfig = NonNullable<WafConfig['network']>;

const PENDING_TIMEOUT_MS = 2000;
const PENDING_POLL_MS = 25;
const NETWORK_KEYS = new Set(['failOn', 'warnOn', 'ignore']);

const comparators: Record<string, (status: number, limit: number) => boolean> = {
  '>=': (status, limit) => status >= limit,
  '<=': (status, limit) => status <= limit,
  '>': (status, limit) => status > limit,
  '<': (status, limit) => status < limit,
  '==': (status, limit) => status === limit,
};

/**
 * Builds a status test from `>=500`, `<=`, `>`, `<`, `==` or a bare number (exact match).
 * Throws on anything else.
 */
export function parseThreshold(spec: string): (status: number) => boolean {
  // String() because YAML gives a bare `404` as a number
  const match = /^\s*(>=|<=|>|<|==)?\s*(\d{3})\s*$/.exec(String(spec));
  if (match === null) {
    throw new Error(`Invalid network threshold "${String(spec)}": expected e.g. ">=500" or "404"`);
  }
  const compare = comparators[match[1] ?? '=='];
  const limit = Number(match[2]);
  return (status) => compare(status, limit);
}

/** `fail` or `warn` for an out-of-range status, with `failOn` winning; otherwise `undefined`. */
export function classifyStatus(
  status: number,
  network: WafConfig['network'],
): NetworkEvent['severity'] | undefined {
  if (network?.failOn !== undefined && parseThreshold(network.failOn)(status)) {
    return 'fail';
  }
  if (network?.warnOn !== undefined && parseThreshold(network.warnOn)(status)) {
    return 'warn';
  }
  return undefined;
}

/**
 * Throws on a malformed `network` block. Everything the response listener uses is checked here,
 * because an error thrown inside the listener cannot be caught by any step.
 */
export function validateNetwork(network: unknown): void {
  if (network === undefined) {
    return;
  }
  if (typeof network !== 'object' || network === null || Array.isArray(network)) {
    throw new Error('network must be an object');
  }
  // a mistyped key would otherwise leave the watch silently off
  const unknown = Object.keys(network).filter((key) => !NETWORK_KEYS.has(key));
  if (unknown.length > 0) {
    throw new Error(`Unknown network key(s): ${unknown.join(', ')}`);
  }
  const { failOn, warnOn, ignore } = network as NetworkConfig;
  for (const spec of [failOn, warnOn]) {
    if (spec !== undefined) {
      parseThreshold(spec);
    }
  }
  if (ignore !== undefined) {
    if (!Array.isArray(ignore) || !ignore.every((pattern) => typeof pattern === 'string')) {
      throw new Error('network.ignore must be a list of URL patterns');
    }
    // compiles each `regex:` pattern, so a bad one throws now
    ignore.forEach((pattern) => matchesUrlPattern('', pattern));
  }
}

// Unfinished requests of every watched page, per run.
const pendingByRun = new WeakMap<RuntimeContext, Set<Request>[]>();

/** Records out-of-range responses from `page` in `context`, if `failOn` or `warnOn` is set. */
export function watchNetwork(
  page: Page,
  network: WafConfig['network'],
  context: RuntimeContext,
): void {
  if (network?.failOn === undefined && network?.warnOn === undefined) {
    return;
  }
  const isIgnored = (url: string): boolean =>
    (network.ignore ?? []).some((pattern) => matchesUrlPattern(url, pattern));

  const pending = new Set<Request>();
  pendingByRun.set(context, [...(pendingByRun.get(context) ?? []), pending]);

  page.on('request', (request) => {
    if (!isIgnored(request.url())) {
      pending.add(request);
    }
  });
  page.on('requestfinished', (request) => pending.delete(request));
  page.on('requestfailed', (request) => pending.delete(request));
  // a closed page never finishes its requests
  page.on('close', () => pending.clear());

  page.on('response', (response) => {
    const url = response.url();
    if (isIgnored(url)) {
      return;
    }
    const status = response.status();
    const severity = classifyStatus(status, network);
    if (severity !== undefined) {
      context.recordNetworkEvent({ url, method: response.request().method(), status, severity });
    }
  });
}

/**
 * Waits up to `timeoutMs` for the watched requests still in flight, so their responses are not
 * lost. Best effort: a request that has not started yet is not seen.
 */
export async function waitForPendingRequests(
  context: RuntimeContext,
  timeoutMs = PENDING_TIMEOUT_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const busy = (): boolean => (pendingByRun.get(context) ?? []).some((set) => set.size > 0);
  while (busy() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, PENDING_POLL_MS));
  }
}

/**
 * Attributes the not-yet-tagged network events to a step and warns about `warn` ones.
 * Returns the failure message if any of them is a `fail`, otherwise `undefined`.
 */
export function reportNetworkEvents(
  context: RuntimeContext,
  logger: Logger,
  stepIndex: number,
  stepLabel: string,
): string | undefined {
  const events = context.tagPendingNetworkEvents(stepIndex, stepLabel);
  const describe = (e: NetworkEvent): string => `${e.method} ${e.url} returned ${e.status}`;

  for (const event of events.filter((e) => e.severity === 'warn')) {
    logger.warn(`network: ${describe(event)} during step "${stepLabel}"`);
  }
  const failures = events.filter((e) => e.severity === 'fail');
  return failures.length > 0 ? `network: ${failures.map(describe).join('; ')}` : undefined;
}
