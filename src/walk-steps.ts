/**
 * Calls `visit` for every step in `steps`, including `steps`/`elseSteps` children, with its path.
 * Steps are not validated by the loader, so anything that is not a list or object is passed over.
 */
export function walkSteps(
  steps: unknown,
  path: string,
  visit: (step: Record<string, unknown>, path: string) => void,
): void {
  if (!Array.isArray(steps)) {
    return;
  }
  steps.forEach((step: unknown, i) => {
    if (typeof step !== 'object' || step === null || Array.isArray(step)) {
      return;
    }
    const record = step as Record<string, unknown>;
    const stepPath = `${path}[${i}]`;
    visit(record, stepPath);
    walkSteps(record['steps'], `${stepPath}.steps`, visit);
    walkSteps(record['elseSteps'], `${stepPath}.elseSteps`, visit);
  });
}
