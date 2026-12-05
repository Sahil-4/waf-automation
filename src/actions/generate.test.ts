import { describe, it, expect, vi } from 'vitest';
import type { Browser, Page } from 'playwright';
import { generateValue, GenerateConfigError } from './generate';
import { RuntimeContext } from '../context';
import { Logger } from '../logger';
import type { Step } from '../index';

function generate(fields: Partial<Step>, logger = new Logger()): unknown {
  const context = new RuntimeContext({ name: 't', browser: { headless: true }, steps: [] }, logger);
  generateValue(
    { action: 'generate-value', ...fields },
    context,
    null as unknown as Page,
    null as unknown as Browser,
    logger,
  );
  return context.get(fields.store ?? '');
}

describe('generate-value', () => {
  it.each([
    ['timestamp', /^\d{13}$/],
    ['uuid', /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/],
    ['random', /^[0-9a-f]{8}$/],
  ] as const)('stores a %s value', (kind, shape) => {
    expect(generate({ kind, store: 'v' })).toMatch(shape);
  });

  it('prepends the prefix verbatim', () => {
    expect(generate({ kind: 'random', prefix: 'ZZTEST-', store: 'v' })).toMatch(
      /^ZZTEST-[0-9a-f]{8}$/,
    );
  });

  it('produces a different random value each time', () => {
    expect(generate({ kind: 'random', store: 'v' })).not.toBe(
      generate({ kind: 'random', store: 'v' }),
    );
  });

  it('does not register the value as a secret', () => {
    const logger = new Logger();
    const register = vi.spyOn(logger, 'registerSecret');
    generate({ kind: 'uuid', store: 'v' }, logger);
    expect(register).not.toHaveBeenCalled();
  });

  it.each([
    ['store is missing', { kind: 'uuid' }, 'requires "store"'],
    ['kind is missing', { store: 'v' }, 'requires "kind"'],
    ['kind is unknown', { kind: 'toString', store: 'v' }, 'requires "kind"'],
  ])('throws a config error when %s', (_case, fields, message) => {
    const call = () => generate(fields as Partial<Step>);
    expect(call).toThrow(GenerateConfigError);
    expect(call).toThrow(message);
  });
});
