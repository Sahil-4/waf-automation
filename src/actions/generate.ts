import { randomBytes, randomUUID } from 'crypto';
import type { Browser, Page } from 'playwright';
import type { Step } from '../index';
import type { RuntimeContext } from '../context';
import type { Logger } from '../logger';

/** A `generate-value` step with a missing or unknown key. */
export class GenerateConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GenerateConfigError';
  }
}

const generators: Record<NonNullable<Step['kind']>, () => string> = {
  timestamp: () => String(Date.now()),
  uuid: () => randomUUID(),
  // 8 hex characters: short enough for a test-data suffix, not meant as a secret
  random: () => randomBytes(4).toString('hex'),
};

/**
 * Stores `prefix` plus a generated value of the given `kind` in `ctx[store]`.
 * Throws `GenerateConfigError` if `store` is missing or `kind` is missing or unknown.
 */
export function generateValue(
  step: Step,
  context: RuntimeContext,
  _page: Page,
  _browser: Browser,
  logger: Logger,
): void {
  const { kind, store } = step;
  if (kind === undefined || !Object.hasOwn(generators, kind)) {
    throw new GenerateConfigError(
      'generate-value requires "kind" to be one of: timestamp, uuid, random',
    );
  }
  if (!store) {
    throw new GenerateConfigError('generate-value requires "store"');
  }

  const value = `${step.prefix ?? ''}${generators[kind]()}`;
  logger.info(`Generated "${value}" → ctx.${store}`);
  context.set(store, value);
}
