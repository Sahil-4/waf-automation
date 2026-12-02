import type { WafConfig } from './index';

const ENV_TOKEN = /\{\{env\.([^}]+)\}\}/g;
const ANY_TOKEN = /\{\{(?:env|ctx)\./;

// Must match the fields interpolateStep (executor.ts) rewrites.
const STEP_FIELDS = new Set(['selector', 'argument', 'target', 'ifExists']);
const CONDITION_FIELDS = new Set(['selector', 'key', 'value']);
const CHILD_STEP_FIELDS = new Set(['steps', 'elseSteps']);
// Must match the cookie fields interpolateStep (executor.ts) rewrites.
const COOKIE_TEXT_FIELDS = new Set(['name', 'value', 'url', 'domain', 'path']);

interface Findings {
  misplaced: string[];
  envNames: Set<string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function collectEnvNames(value: unknown, found: Findings): void {
  if (typeof value === 'string') {
    for (const match of value.matchAll(ENV_TOKEN)) {
      found.envNames.add(match[1]);
    }
  }
}

// Every string under a field the executor never interpolates must be token-free.
function rejectTokens(value: unknown, path: string, found: Findings): void {
  if (typeof value === 'string') {
    if (ANY_TOKEN.test(value)) {
      found.misplaced.push(path);
    }
  } else if (Array.isArray(value)) {
    value.forEach((item, i) => rejectTokens(item, `${path}[${i}]`, found));
  } else if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) {
      rejectTokens(item, path === '' ? key : `${path}.${key}`, found);
    }
  }
}

function checkCondition(condition: unknown, path: string, found: Findings): void {
  if (!isRecord(condition)) {
    rejectTokens(condition, path, found);
    return;
  }
  for (const [key, value] of Object.entries(condition)) {
    if (CONDITION_FIELDS.has(key)) {
      collectEnvNames(value, found);
    } else {
      rejectTokens(value, `${path}.${key}`, found);
    }
  }
}

function checkParams(params: unknown, path: string, found: Findings): void {
  if (!isRecord(params)) {
    rejectTokens(params, path, found);
    return;
  }
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === 'string') {
      collectEnvNames(value, found);
    } else {
      rejectTokens(value, `${path}.${key}`, found);
    }
  }
}

function checkCookies(cookies: unknown, path: string, found: Findings): void {
  if (!Array.isArray(cookies)) {
    rejectTokens(cookies, path, found);
    return;
  }
  cookies.forEach((cookie: unknown, i) => {
    const cookiePath = `${path}[${i}]`;
    if (!isRecord(cookie)) {
      rejectTokens(cookie, cookiePath, found);
      return;
    }
    for (const [key, value] of Object.entries(cookie)) {
      if (COOKIE_TEXT_FIELDS.has(key)) {
        collectEnvNames(value, found);
      } else {
        rejectTokens(value, `${cookiePath}.${key}`, found);
      }
    }
  });
}

// Steps are not validated by the loader, so any shape must be tolerated here.
function checkSteps(steps: unknown, path: string, found: Findings): void {
  if (!Array.isArray(steps)) {
    rejectTokens(steps, path, found);
    return;
  }
  steps.forEach((step: unknown, i) => {
    const stepPath = `${path}[${i}]`;
    if (!isRecord(step)) {
      rejectTokens(step, stepPath, found);
      return;
    }
    for (const [key, value] of Object.entries(step)) {
      if (STEP_FIELDS.has(key)) {
        collectEnvNames(value, found);
      } else if (key === 'condition') {
        checkCondition(value, `${stepPath}.condition`, found);
      } else if (key === 'with') {
        checkParams(value, `${stepPath}.with`, found);
      } else if (key === 'cookies') {
        checkCookies(value, `${stepPath}.cookies`, found);
      } else if (CHILD_STEP_FIELDS.has(key)) {
        checkSteps(value, `${stepPath}.${key}`, found);
      } else {
        rejectTokens(value, `${stepPath}.${key}`, found);
      }
    }
  });
}

/**
 * Checks every interpolation token in a config before anything runs.
 * Throws one error listing all `{{env.*}}`/`{{ctx.*}}` tokens in fields that are never
 * interpolated, and all referenced environment variables that are not set.
 * A variable set to an empty string counts as set.
 */
export function validateTokens(config: WafConfig, env: NodeJS.ProcessEnv = process.env): void {
  const found: Findings = { misplaced: [], envNames: new Set() };
  const { steps, finally: cleanup, ...rest } = config;
  rejectTokens(rest, '', found);
  checkSteps(steps, 'steps', found);
  checkSteps(cleanup, 'finally', found);

  const missing = [...found.envNames].filter((name) => !Object.hasOwn(env, name));
  const problems: string[] = [];
  if (found.misplaced.length > 0) {
    problems.push(`Interpolation token not allowed in: ${found.misplaced.join(', ')}`);
  }
  if (missing.length > 0) {
    problems.push(`Missing environment variable(s): ${missing.join(', ')}`);
  }
  if (problems.length > 0) {
    throw new Error(problems.join('. '));
  }
}
