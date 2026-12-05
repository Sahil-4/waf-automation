import type { ActionType, Step } from './index';

export interface StepLogEntry {
  /** Index within the step list that was running: `steps`, `finally` or a nested block. */
  stepIndex: number;
  label: string;
  action: ActionType;
  status: 'success' | 'failed' | 'skipped' | 'ignored' | 'soft-failed';
  durationMs: number;
  error?: string;
  /** Page `console.error` messages and uncaught page errors picked up for this step. */
  consoleErrors?: string[];
  phase: 'main' | 'finally';
}

// How a browser serializes a value in `page.content()`. Browsers differ on whether `<` and `>` are
// escaped inside attributes, so both attribute forms are returned.
function htmlForms(value: string): string[] {
  const base = value.replace(/&/g, '&amp;').replace(/\u00a0/g, '&nbsp;');
  const angles = (text: string): string => text.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const attribute = base.replace(/"/g, '&quot;');
  return [angles(base), attribute, angles(attribute)];
}

export class Logger {
  private logs: StepLogEntry[] = [];
  private stepTimers: Map<number, number> = new Map();
  private secrets: Set<string> = new Set();
  // Held here rather than passed to executeSteps, so nested blocks are tagged too.
  private phase: StepLogEntry['phase'] = 'main';

  /** Tags every later log entry with `phase`. */
  setPhase(phase: StepLogEntry['phase']): void {
    this.phase = phase;
  }

  getPhase(): StepLogEntry['phase'] {
    return this.phase;
  }

  /** Masks `value` in all later output. Empty strings are ignored. */
  registerSecret(value: string): void {
    if (value === '') {
      return;
    }
    // Covers the common re-encodings (URL component, whole URL, form field, JSON string, HTML
    // text and attribute), not every possible one.
    this.secrets.add(value);
    this.secrets.add(encodeURIComponent(value));
    this.secrets.add(encodeURI(value));
    this.secrets.add(new URLSearchParams({ v: value }).toString().slice('v='.length));
    this.secrets.add(JSON.stringify(value).slice(1, -1));
    for (const form of htmlForms(value)) {
      this.secrets.add(form);
    }
  }

  /** Returns a copy of strings, arrays and plain objects with secrets masked. */
  redactValue(value: unknown): unknown {
    if (typeof value === 'string') {
      return this.redact(value);
    }
    if (Array.isArray(value)) {
      return value.map((item) => this.redactValue(item));
    }
    if (typeof value === 'object' && value !== null) {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, this.redactValue(item)]),
      );
    }
    return value;
  }

  private redact(text: string): string {
    if (this.secrets.size === 0) {
      return text;
    }
    // Longest first, so a shorter secret cannot leave part of a longer one visible.
    const pattern = [...this.secrets]
      .sort((a, b) => b.length - a.length)
      .map((secret) => secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('|');
    return text.replace(new RegExp(pattern, 'g'), '***');
  }

  info(message: string): void {
    console.log(`[waf] INFO  ${this.redact(message)}`);
  }

  warn(message: string): void {
    console.warn(`[waf] WARN  ${this.redact(message)}`);
  }

  error(message: string): void {
    console.error(`[waf] ERROR ${this.redact(message)}`);
  }

  stepStart(index: number, step: Step): void {
    this.stepTimers.set(index, Date.now());
    const label = step.label ?? step.action;
    console.log(`[waf] → [${index}] ${label} (${step.action})`);
  }

  stepEnd(
    index: number,
    step: Step,
    status: StepLogEntry['status'],
    durationMs: number,
    rawError?: string,
    rawConsoleErrors: string[] = [],
  ): void {
    const error = rawError === undefined ? undefined : this.redact(rawError);
    const label = step.label ?? step.action;
    const consoleErrors = rawConsoleErrors.map((message) => this.redact(message));
    const entry: StepLogEntry = {
      stepIndex: index,
      label,
      action: step.action,
      status,
      durationMs,
      error,
      phase: this.phase,
      ...(consoleErrors.length > 0 && { consoleErrors }),
    };
    this.logs.push(entry);

    if (status === 'success') {
      console.log(`[waf] ✓ ${label} (${step.action}) ${durationMs}ms`);
    } else if (status === 'failed') {
      console.error(`[waf] ✗ ${label} (${step.action}) — Error: ${error ?? 'unknown'}`);
    } else if (status === 'ignored') {
      console.warn(`[waf] ~ ${label} (${step.action}) ignored — ${error ?? 'unknown'}`);
    } else if (status === 'soft-failed') {
      console.warn(`[waf] ~ ${label} (${step.action}) soft-failed — ${error ?? 'unknown'}`);
    } else if (status === 'skipped') {
      console.log(`[waf] - ${label} (${step.action}) skipped`);
    }
    this.warnConsoleErrors(label, consoleErrors);
  }

  /**
   * Adds console errors that arrived after the last step check to the last entry, from
   * `fromIndex` on, whose step ran. They are still printed if there is no such entry.
   */
  appendConsoleErrors(rawErrors: string[], fromIndex = 0): void {
    if (rawErrors.length === 0) {
      return;
    }
    const errors = rawErrors.map((message) => this.redact(message));
    const entry = this.logs
      .slice(fromIndex)
      .reverse()
      .find((l) => l.status !== 'skipped');
    if (entry !== undefined) {
      entry.consoleErrors = [...(entry.consoleErrors ?? []), ...errors];
    }
    this.warnConsoleErrors(entry?.label ?? 'unknown', errors);
  }

  private warnConsoleErrors(label: string, errors: string[]): void {
    for (const error of errors) {
      this.warn(`console error during "${label}": ${error}`);
    }
  }

  getLogs(): StepLogEntry[] {
    return [...this.logs];
  }
}
