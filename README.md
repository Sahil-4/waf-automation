# waf

**Web Automation Framework** — a general-purpose browser step executor built on [Playwright](https://playwright.dev/).

`waf` reads an ordered list of steps from a JSON or YAML config file and executes them sequentially in a real browser. It has no built-in knowledge of what the steps are trying to accomplish — it's a runtime for automation configs, not a scraper or test framework for any particular site. Use it as a CLI, or import it as a library from your own Node.js/TypeScript code.

## Features

- Declarative JSON/YAML config — describe a browser session as a list of steps
- CLI (`waf run`) and programmatic API (`run()`)
- Token interpolation (`{{ctx.key}}`, `{{env.NAME}}`) with automatic secret masking
- Assertions (`assert-text`, `assert-visible`, ...), with soft (non-fatal) mode
- Control flow: `loop` (condition- or list-driven), `if`, `if-else`, `break`
- Reusable config fragments (`use`) with parameters and merged cleanup
- Cleanup that always runs (`finally`), even after a failure
- Session reuse (`storageState`) and direct cookie injection (`add-cookies`)
- Run-level network response watching, with fail/warn thresholds and an ignore list
- Console/page error capture, optionally fatal
- Failure evidence (screenshot + HTML + URL) saved automatically on a failing step
- Per-step timeouts, a run-wide default timeout, and retry for flaky waits/clicks
- Conditional step execution (`ifExists`) without a hand-written branch
- `--report`/`--junit` output for CI
- Chromium, Firefox, or WebKit via Playwright

## Installation

### From npm (CLI)

```bash
npm install -g waf-automation
npx playwright install chromium
```

The package installs as `waf-automation`, but it exposes a `waf` binary, so the CLI command is just `waf` (see [Quick start (CLI)](#quick-start-cli) below).

### As a library

```bash
npm install waf-automation
npx playwright install chromium
```

```typescript
import { run } from "waf-automation";
```

### From source (development)

```bash
npm install
npx playwright install chromium
npm run build
```

## Quick start (CLI)

```bash
waf run --config configs/example.yaml
```

Options:

```
waf run --config <path>            Execute a config file (.yaml, .yml, or .json)
waf run --config <path> --headed   Run with a visible browser window
waf run --config <path> --dry-run  Validate the config and print steps without executing
waf run --config <path> --report <file.json>  Write the full run result as JSON
waf run --config <path> --junit <file.xml>    Write the step log as JUnit XML
```

`--report`/`--junit` are independent and optional; either, both, or neither can be passed. A report that fails to write (bad path, permissions) only prints a warning — it never changes the exit code.

Sample output:

```
[waf] ✓ Open Hacker News (browser-open) 812ms
[waf] ✓ Wait for story list (wait-for-selector) 143ms
[waf] ✓ Scrape all stories (scrape-all) 27ms
[waf] ✓ Save stories to JSON (save-to-file) 4ms
[waf] ✓ Capture page screenshot (screenshot) 210ms
[waf] ✓ Close browser (browser-close) 56ms

[waf] Run complete: 6 steps | ✓ 6 passed | ✗ 0 failed | ~ 0 ignored | ~ 0 soft-failed | - 0 skipped | 1252ms
```

The process exits `1` if the run's overall status is `failed` (see [Run status](#run-status) for exactly what can cause that), `0` otherwise — regardless of whether a report was written successfully.

## Quick start (library)

```typescript
import { run } from "waf-automation";

const result = await run({
  config: "./configs/example.yaml", // or a pre-parsed WafConfig object
  headed: false,
  dryRun: false,
});

console.log(result.status);         // 'success' | 'failed'
console.log(result.context);        // final RuntimeContext snapshot (secrets masked)
console.log(result.log);            // per-step StepLogEntry[]
console.log(result.networkEvents);  // out-of-range HTTP responses the `network` watch saw
console.log(result.softFailures);   // soft (non-fatal) assertion failures from the main steps
console.log(result.finallyFailures); // failures from cleanup, visibility only
```

A pre-built `WafConfig` object passed as `config` skips YAML/JSON loading and the loader's shape validation (but not the pre-flight token/network/retry checks below) — useful for generating configs programmatically.

## Config schema

```typescript
interface WafConfig {
  name: string;
  description?: string;
  browser: {
    headless: boolean;                              // default true
    engine?: "chromium" | "firefox" | "webkit";      // default chromium
    viewport?: { width: number; height: number };
    userAgent?: string;
    storageState?: string;        // path to a saved session (cookies + localStorage)
    baseUrl?: string;             // relative URLs in browser-open/navigate resolve against this
    ignoreHTTPSErrors?: boolean;  // load pages with an invalid certificate (e.g. self-signed)
    failOnConsoleError?: boolean; // fail a step on console.error/an uncaught page error
    defaultTimeout?: number;      // ms; fallback for any step with no timeout of its own
  };
  variables?: Record<string, string>;  // seeds the runtime context
  network?: {                          // run-level response watch — see below
    failOn?: string;    // e.g. ">=500" or "404"
    warnOn?: string;
    ignore?: string[];  // URL globs or `regex:` patterns, never recorded
  };
  failureDir?: string;  // save screenshot/HTML/URL here on a failing step
  steps: Step[];
  finally?: Step[];     // cleanup that always runs — see below
}

interface Step {
  action: ActionType;             // see the action reference below
  label?: string;
  selector?: string;
  selectorType?: "css" | "xpath"; // default css
  ifExists?: string;              // skip the step unless this selector is present — see below
  argument?: string;               // supports {{ctx.*}}/{{env.*}} tokens
  target?: string;                 // context key to write a result into
  onError?: "fail" | "ignore";     // default fail
  timeout?: number;                // ms; overrides browser.defaultTimeout for this step
  state?: "visible" | "hidden" | "attached" | "detached"; // wait-for-selector only
  retry?: { times: number; delayMs?: number };             // click/wait-for-* only — see below
  cookies?: Array<{                 // add-cookies only — see below
    name: string; value: string;
    url?: string; domain?: string; path?: string;
    expires?: number; httpOnly?: boolean; secure?: boolean;
    sameSite?: "Strict" | "Lax" | "None";
  }>;
  condition?: Condition;            // loop / if / if-else
  steps?: Step[];                  // child steps for loop / if / if-else
  elseSteps?: Step[];               // else branch for if-else
  items?: unknown[];                // loop only, instead of condition — see below
  as?: string;                      // context key each items entry is bound to (default "item")
  file?: string;                    // use only: fragment path, relative to this config's folder
  with?: Record<string, string | number | boolean>; // use only: fragment params
  mode?: "equals" | "contains" | "regex";  // assert-text/assert-value/assert-url/assert-count's argument
  op?: "eq" | "gte" | "lte";               // assert-count only
  soft?: boolean;                          // assertions only: don't stop the run on mismatch
  kind?: "timestamp" | "uuid" | "random";  // generate-value only
  prefix?: string;                         // generate-value only
  store?: string;                          // generate-value's own target; also waitForResponse's
  waitForResponse?: {                      // click/press-key only
    url: string; method?: string; status?: number; store?: string;
  };
}

interface Condition {
  type:
    | "element-exists"
    | "context-equals"
    | "context-greater-than"
    | "context-contains";
  selector?: string;  // element-exists
  key?: string;        // context-*: a context key that must already be set
  value?: string | number;
}

interface RunResult {
  status: "success" | "failed";
  failedStep: Step | null;          // the step in config.steps that failed; never a cleanup step
  softFailures: StepLogEntry[];     // soft assertion failures from the main steps only
  finallyFailures: StepLogEntry[];  // failures from cleanup (visibility only — can be non-empty on success)
  networkEvents: NetworkEvent[];    // out-of-range responses the network watch saw
  context: Record<string, unknown>; // final ctx store, secrets masked
  log: StepLogEntry[];
  durationMs: number;
}

interface StepLogEntry {
  stepIndex: number;
  label: string;
  action: ActionType;
  status: "success" | "failed" | "skipped" | "ignored" | "soft-failed";
  durationMs: number;
  error?: string;
  consoleErrors?: string[];
  phase: "main" | "finally";
}
```

Not every field applies to every action — the action reference below says which fields each one reads.

## Token interpolation

Any `{{ctx.keyName}}` or `{{env.NAME}}` token inside `selector`, `argument`, `target`, `ifExists`, `condition.*`, a `use` step's `with` values, or an `add-cookies` cookie's `name`/`value`/`url`/`domain`/`path` is resolved before that step runs.

- **`{{ctx.key}}`** reads the runtime context — values set via `variables` in the config, `store-value`/`scrape-*`/`generate-value` at runtime, a `loop`'s current `items` entry (bound under `as`, default `item` — e.g. `{{ctx.item.path}}`), or a `use` fragment's `with` params (bound under `param` — e.g. `{{ctx.param.email}}`). Supports dot-path traversal into stored objects/arrays (`{{ctx.scraped.0.title}}`). An exact flat key wins over dot-path traversal, so a stored key that itself contains a literal dot keeps working. An unresolved token is left as-is, with a warning.
- **`{{env.NAME}}`** reads `process.env.NAME`. **Every** `{{env.*}}` token referenced anywhere in the config is checked *before the browser opens* — a missing variable fails the run immediately, naming every missing variable at once, not one at a time. A value read from `env` is automatically masked everywhere it could otherwise show up (console output, `RunResult`, failure evidence) — see [Secret masking](#secret-masking).
- A token found in a field that is **never** interpolated (e.g. inside `variables`, `browser.*`, a step `label`, `waitForResponse.*`, an `items` entry, an `assert-count` `op`) is rejected up front as a config error, rather than passing through as literal text.
- Child steps (`steps`/`elseSteps` of `loop`/`if`/`if-else`, and a fragment's own steps) are interpolated lazily, right before each one runs — not all at once up front. The one exception is a fragment's `finally` steps: their tokens are resolved and frozen the moment the fragment finishes running (not when the cleanup eventually executes), so two different calls to the same fragment each clean up their own data instead of whichever call happened to run last.
- **Quote non-string values in YAML.** `argument: true` or `argument: 123`, unquoted, parses as a boolean/number, not a string — and currently crashes with a confusing `str.replace is not a function` instead of a clear error (known issue; see `.claude/CONTEXT.md`). Always quote a value meant to be the string `"true"`/`"false"` or a numeric-looking string (e.g. `set-checked`'s `argument`, an `add-cookies` cookie `value`).

## Secret masking

Any value resolved from `{{env.*}}` is automatically masked (`***`) in: console output, `RunResult` (`context`, `log[].error`, `log[].consoleErrors`, `networkEvents`), and failure-evidence HTML/URL files. Masking covers the exact value plus its common re-encodings: `encodeURIComponent`, `encodeURI`, form-urlencoded, JSON-escaped, and HTML text/attribute-escaped (both escaping orders a browser might produce). This is "common forms," not exhaustive — a value combining characters across two of those forms in a way none of them individually produces could still leak in a rare case.

Two things masking does **not** cover:
- A value that came from `{{ctx.*}}` only (not `env`) is never registered as a secret, even if it was originally scraped from a page or stored by an earlier step.
- A **failure-evidence screenshot** (`failureDir`) can never be masked — a secret visible in a rendered form field is visible in the image regardless of where the value came from. Don't point `failureDir` at a flow that displays secrets in visible fields.

## Run status

A run's overall `status` is `'failed'` if any of the following happened, and `'success'` otherwise:

- A main step threw and wasn't swallowed by `onError: ignore`.
- Any soft assertion failure occurred in the main steps (`soft: true`, see below) — even though the run kept going.
- Cleanup (`finally`, or a fragment's queued cleanup) threw, or had a soft failure of its own — a failure there that's swallowed by `onError: ignore` does **not** count, same rule as the main steps.
- The `network` watch recorded a `failOn` match, including one that arrived too late to attach to any step that ran (see [Network watch](#network-watch)).

`failedStep` always points at a step in `config.steps` (never at a `finally`/fragment-cleanup step) and is `null` whenever the only thing that failed was cleanup or a late network event. A `finally`/fragment-cleanup failure never changes `failedStep` — look at `finallyFailures` instead.

**Known limitation:** for a *soft* failure logged inside a nested `loop`/`if`/`if-else` block, `failedStep` can resolve to the wrong top-level step (not just `null`) — the per-step index used to look it up isn't adjusted for nesting. `softFailures`/`finallyFailures` still carry the correct message either way.

## Action reference

### Browser lifecycle

| Action | Fields read | Description |
| --- | --- | --- |
| `browser-open` | `argument` | Launches the browser per `config.browser`; navigates to `argument` if provided. Must be the first step. Attaches the `network`/console-error watchers before that first navigation. |
| `browser-close` | — | Waits briefly for any still-in-flight watched request, then closes the browser. |

### Navigation

| Action | Fields read | Description |
| --- | --- | --- |
| `navigate` | `argument` | `page.goto(argument)`, waits for network idle. `argument` resolves against `browser.baseUrl` if relative. |
| `reload` | — | Reloads the current page. |
| `go-back` | — | Navigates back in history. |

### Interaction

| Action | Fields read | Description |
| --- | --- | --- |
| `click` | `selector`, `timeout`, `retry`, `waitForResponse` | Waits for `selector` (default `timeout` 10000ms), then clicks it. Retryable. Not both `retry` and `waitForResponse` on the same step. |
| `type` | `selector`, `argument`, `timeout` | Waits for `selector`, then fills it with `argument`. |
| `clear` | `selector`, `timeout` | Clears the value of `selector`. |
| `press-key` | `argument`, `waitForResponse` | Presses the keyboard key named in `argument`. |
| `select-option` | `selector`, `argument`, `timeout` | Selects an option in `selector` by value `argument`. |
| `hover` | `selector`, `timeout` | Hovers over `selector`. |
| `scroll` | `argument` | Scrolls to the bottom (`argument: "bottom"`) or by `argument` pixels. |
| `set-input-files` | `selector`, `argument`, `timeout` | Sets one file (path in `argument`, relative to the working directory) on a plain `<input type="file">`. Waits for the input to be **attached**, not visible, since the real input behind a styled upload button is usually hidden (`display:none`). Not retryable. For a native OS file-picker or an app's own upload widget, this doesn't apply — plain file inputs only. |
| `set-checked` | `selector`, `argument`, `timeout` | Checks/unchecks a checkbox or radio. `argument` must be the quoted string `"true"`/`"false"` — anything else is rejected before the wait runs. Waits for `selector` to be **visible** (same as `click`): unlike `set-input-files`, a checkbox/radio has to actually be clickable for `setChecked` to work, so a looser wait gains nothing. For a custom toggle hiding the native input, `click` its visible label instead. Radios can be checked but not unchecked (Playwright's own rule). Not retryable. |
| `scroll-into-view` | `selector`, `timeout` | Scrolls the first element matching `selector` into the viewport if it isn't already. Waits for **attached** (not visible — the whole point is scrolling something currently out of view into view). Takes the first match rather than requiring exactly one (unlike a Playwright `Locator`, which would throw on two matches). Not retryable. |

### Waiting

| Action | Fields read | Description |
| --- | --- | --- |
| `wait-for-selector` | `selector`, `state`, `timeout`, `retry` | Waits for `selector` to reach `state` (default `visible`; also `hidden`/`attached`/`detached`). **`hidden`/`detached` also resolve for an element that was never in the DOM at all** — a selector typo can pass a `hidden` wait silently. Retryable. |
| `wait-for-navigation` | `timeout`, `retry` | Waits for network idle. Retryable. |
| `wait-for-timeout` | `argument`, `retry` | Waits for `argument` milliseconds. Never actually fails, so `retry` is a no-op here — included on the allowlist for consistency, not because it does anything. Prefer `wait-for-selector` where possible; this is a last resort. |

### Reading the page

| Action | Fields read | Description |
| --- | --- | --- |
| `scrape-text` | `selector`, `target`, `timeout` | Reads trimmed `textContent` of `selector` into `target`. |
| `scrape-attribute` | `selector`, `argument`, `target`, `timeout` | Reads attribute `argument` of `selector` into `target`. |
| `scrape-all` | `selector`, `argument`, `target` | Reads a list of field mappings (JSON in `argument`, e.g. `[{"name":"title","selector":".title","attribute":"text"}]`, `attribute: "text"` means `textContent`) for every element matching `selector`, storing an array of records in `target`. |
| `element-exists` | `selector`, `target` | Stores a boolean in `target` indicating whether `selector` exists right now (no wait). |

### Context / output

| Action | Fields read | Description |
| --- | --- | --- |
| `store-value` | `argument`, `target` | Writes `argument` into `target`. |
| `log` | `argument` | Logs `argument` as an info line. |
| `save-to-file` | `argument`, `target` | Writes `context[target]` to the file at path `argument` (JSON if object/array, raw text otherwise). Creates parent directories. **Not masked** — a secret-holding context value written this way is saved as-is. |
| `screenshot` | `argument` | Saves a full-page screenshot to `argument` (default `screenshot.png`). |
| `generate-value` | `kind`, `prefix`, `store` | Stores `prefix` + a generated value of `kind` (`timestamp`, `uuid`, or `random` — 8 hex characters) in `store`. Not a secret, never masked. Throws if `kind` or `store` is missing/unknown. |

### Control flow

| Action | Fields read | Description |
| --- | --- | --- |
| `loop` | `condition` **or** `items`, `as`, `steps` | Runs `steps` repeatedly — while `condition` is true, **or** once per `items` entry (exactly one of the two, never both/neither). Each entry is bound into context under `as` (default `item`); `ctx[as]` keeps the *last* entry after the loop ends, and two nested loops need distinct `as` names to avoid clobbering each other. `break` ends the loop early. |
| `if` | `condition`, `steps` | Runs `steps` if `condition` is true. |
| `if-else` | `condition`, `steps`, `elseSteps` | Runs `steps` if `condition` is true, otherwise `elseSteps`. |
| `break` | — | Exits the nearest enclosing `loop`. Outside any loop, this is a run-ending error, not a no-op. |
| `use` | `file`, `with` | Loads a separate steps file (`steps` + optional `finally`), relative to **this config's own folder**, and runs its `steps` inline. `with` values are readable inside as `{{ctx.param.*}}`. See [Reusable fragments](#reusable-fragments-use). |

`Condition.type` options: `element-exists` (selector present right now), `context-equals`/`context-greater-than`/`context-contains` (compares `ctx[key]` against `value`; throws if `key` was never set).

### Assertions

All seven throw a descriptive error on mismatch; with `soft: true`, a mismatch is logged as `soft-failed` instead of stopping the run (but still fails it overall — see [Run status](#run-status)). A config mistake (e.g. `assert-count` with no `op`) is **never** softened by `soft: true` — only a genuine assertion mismatch is.

| Action | Fields read | Description |
| --- | --- | --- |
| `assert-text` | `selector`, `argument`, `mode`, `soft`, `timeout` | Checks trimmed text content against `argument`, using `mode` (default `contains`; also `equals`/`regex`). |
| `assert-visible` | `selector`, `soft`, `timeout` | Asserts `selector` becomes visible within the timeout. |
| `assert-not-exists` | `selector`, `soft`, `timeout` | Asserts `selector` is not (or no longer) attached. |
| `assert-url` | `argument`, `mode`, `soft` | Checks the current page URL against `argument`, using `mode`. |
| `assert-value` | `selector`, `argument`, `mode`, `soft`, `timeout` | Checks an input's value against `argument`, using `mode`. |
| `assert-count` | `selector`, `argument`, `op`, `soft` | Compares the number of elements matching `selector` against `argument`, using `op` (`eq`/`gte`/`lte`, required). |
| `assert-equals` | `argument`, `target`, `soft` | Compares `argument` (expected) with `target` (actual) — both are plain interpolated strings, no page access. |

### Network response waiting (per step)

| Action modifier | Fields read | Description |
| --- | --- | --- |
| `waitForResponse` on `click`/`press-key` | `waitForResponse.{url,method,status,store}` | Waits for a response matching `url` (glob, `**`/`*`, or a `regex:<source>` prefix; the pattern must match the **whole** URL, query string included) and optional `method`, after triggering the click/key-press. With `status`, throws if the matched response's status differs. With `store`, saves `{ status, url, body }` (`body` parsed as JSON, `null` if it isn't) to context — stored *before* the status check, so a cleanup step can still read a failed response's body. Not combinable with `retry`. |

### Session / cookies

| Action | Fields read | Description |
| --- | --- | --- |
| `save-storage-state` | `argument` | Writes the current context's cookies and local storage to the file at `argument`, creating parent directories. The file holds live session secrets — keep it out of git. |
| `add-cookies` | `cookies` | Sets specific cookies directly — for a one-off cookie (e.g. a consent banner) where `storageState` would be overkill. Each cookie needs either `url`, or `domain` + `path`; Playwright validates this and never echoes a cookie's value in its own error messages. A cookie only affects requests made **after** this step runs — it can't retroactively affect a page `browser-open`'s own `argument` already loaded, so put `add-cookies` before whatever navigation needs it. |

Also at the config level: `browser.storageState` loads a saved session when `browser-open` runs (silently starts fresh if the file doesn't exist yet).

### Step modifiers (not actions, but apply to many of them)

| Key | Applies to | Description |
| --- | --- | --- |
| `ifExists` | any action | Skip the step entirely (logged `skipped`, not a failure) unless this selector is **attached** to the DOM within `timeout` (default 2000ms, independent of `browser.defaultTimeout`). Checks DOM presence, not visibility. Only looks at the *current* page — a cleanup step relying on it after navigating away should `navigate` back first. An unresolved token left in `ifExists` after interpolation fails the step rather than being treated as "absent." No `selectorType` support. |
| `retry` | `click`, `wait-for-selector`, `wait-for-navigation`, `wait-for-timeout` only | `{ times, delayMs? }` — retries the action up to `times` more times (so `times: 2` is up to 3 attempts total) after a failure, waiting `delayMs` between attempts. Never combinable with `waitForResponse`. Not safe for a non-idempotent click (can double-fire). Network/console/`ifExists` checks are never retried — only the action itself. |
| `timeout` | most waits/interactions | Per-step override, in ms. Falls back to `browser.defaultTimeout`, then to each handler's own hardcoded floor. Applies separately to the wait *and* the action for handlers that do both (worst case per attempt: `timeout` for the wait, plus `timeout` again for the action) — except `navigate`/`reload`/`go-back`, the first navigation inside `browser-open`, and `wait-for-navigation` when both `timeout` and `defaultTimeout` are unset, which stay at Playwright's own ~30s default. |

## Reusable fragments (`use`)

A fragment file is just steps — no `name`/`browser`:

```yaml
# fragments/login.yaml
steps:
  - action: type
    selector: '#email'
    argument: '{{ctx.param.email}}'
  - action: type
    selector: '#password'
    argument: '{{ctx.param.password}}'
  - action: click
    selector: '#submit'
finally:
  - action: click
    selector: '#logout'
```

```yaml
# the parent config
steps:
  - action: browser-open
  - action: use
    file: fragments/login.yaml
    with: { email: '{{env.ADMIN_EMAIL}}', password: '{{env.ADMIN_PASSWORD}}' }
```

- `file` is resolved relative to the **parent config's own folder**, not the working directory.
- `with` values are readable inside the fragment as `{{ctx.param.<name>}}`. `ctx.param` keeps the *last* fragment call's values afterward, same caveat as loop's `ctx.item`.
- A fragment's own `finally` is **not** run right after the fragment — it's queued and runs at the very end of the whole run, in the [cleanup order](#cleanup-finally) described below, even if the fragment's own steps later fail (a record a step partway through created still needs cleaning up). Its tokens are frozen at the moment it's queued, not re-resolved later.
- A fragment's `finally` can't contain a `loop`/`if`/`if-else` block (it would need resolving in a way this doesn't support), and a fragment can't itself `use` another fragment.
- A fragment used from *inside* the top-level `finally` can't have its own `finally` — there'd be nowhere left for those steps to queue onto.
- A missing `{{env.*}}` referenced only inside a fragment file isn't caught by the pre-flight check (fragments aren't opened during pre-flight validation) — it surfaces at runtime instead, with the usual "leave as-is and warn" behavior.
- For a cleanup step that's a safety net (e.g. "delete this record, just in case it's still there"), use `ifExists` rather than `onError: ignore` — it skips cleanly instead of failing and being swallowed, and still shows up correctly if something is genuinely wrong.

## Looping over a list (`loop` with `items`)

```yaml
- action: loop
  as: module
  items:
    - { path: '/cms/faq', record: 'faq-1' }
    - { path: '/hrms/designations', record: 'designation-1' }
  steps:
    - action: navigate
      argument: '{{ctx.module.path}}'
    - action: assert-text
      selector: '[data-record="{{ctx.module.record}}"]'
      argument: 'ok'
```

One iteration per `items` entry, bound under `as` (default `item`). `items` is literal config data — not itself interpolated, so a `{{...}}` token inside an `items` entry is rejected as misplaced rather than silently staying literal.

## Cleanup (`finally`)

```yaml
steps:
  - action: browser-open
  - action: assert-text
    selector: '#status'
    argument: 'Published'
finally:
  - action: click
    selector: '#delete-test-record'
  - action: browser-close
```

- Runs after `steps`, whether the run passed, failed, or had a soft assertion failure — using whatever browser/page the main run left open.
- **Cleanup order:** every fragment's own queued `finally`, newest fragment call first, then the top-level `finally` last — so a login fragment's logout runs after everything that needed the session, and `browser-close` in the top-level `finally` runs after all of it. Put `browser-close` in `finally`, not in `steps` — if it's in `steps`, the fragment/top-level cleanup after it inherits an already-closed browser.
- Each cleanup group runs as its own step sequence: a hard failure skips the *rest of that group* but not the other groups. Use `onError: ignore` (or better, `ifExists`) on an independent cleanup step so one failure doesn't skip steps after it in the same group.
- A `{{ctx.*}}` token a cleanup step relies on, that the main run never got to set (because it failed first), stays unresolved — a cleanup selector should be specific enough that an unreplaced token can't accidentally match the wrong thing.

## Network watch

```yaml
network:
  failOn: '>=500'
  warnOn: '>=400'
  ignore: ['**/*.png', '**/_next/**']
```

Passively watches every HTTP response for the whole run (attached when `browser-open` runs, before the first navigation). A response matching `failOn` fails whichever step was running when it was picked up — `onError` applies normally to that failure. One matching `warnOn` (and not `failOn`) only logs. `ignore` (URL globs, `**`/`*`, or a `regex:<source>` prefix, matched against the **whole** URL) excludes matching responses from both — check that expected 4xx/5xx responses (e.g. in a negative test) are covered by `ignore`, since there's no other way to exempt them.

Things worth knowing:
- **Attribution is approximate.** A response often arrives slightly after the step that triggered it has already finished; it gets attributed to whichever step is checked next, which is sometimes a later, unrelated step (even `browser-close` itself). The response's own `url`/`method`/`status` in `RunResult.networkEvents` always point at the real cause even when `stepLabel` doesn't.
- A response arriving after the very last step of a phase (main steps, or a cleanup group) is swept up once at phase-end and still fails the run (an `ERROR network: ...` console line, no fabricated log entry) — this is why a run can report `0 failed` in the step counts yet still exit `1`.
- `browser-close` waits up to 2 seconds for anything still in flight, best-effort — a request that hasn't started yet by then is still missed, and a long-polling/SSE page pays this wait every time it runs.
- Popups and new tabs aren't watched. `requestfailed` (DNS/connection-level failures with no HTTP response) isn't covered by `network` at all — use `browser.failOnConsoleError` for those.
- A network failure inside a cleanup group skips the rest of that group, same as any other hard failure there.

## Console and page errors

```yaml
browser:
  failOnConsoleError: true
```

Every `console.error` message and uncaught page exception is recorded on the step that was running, in `StepLogEntry.consoleErrors` — **always**, regardless of this flag, and printed as a CLI warning line too. `failOnConsoleError: true` additionally fails that step.

Chromium also logs a failed HTTP request as a console error. The form that reports an HTTP status (`"...the server responded with a status of ..."`) is exempt from `failOnConsoleError` — that's `network`'s job, with its own thresholds and `ignore` list. A connection-level failure (`net::ERR_CONNECTION_REFUSED` and similar — `network` can't see these at all, since no response ever comes back) is **not** exempt, and `network.ignore` cannot exempt it either; a third-party resource that's blocked or unreachable (analytics, fonts) will fail a step under this flag with no way around it except turning the flag off. This exemption's exact wording is Chromium-specific and hasn't been verified on Firefox/WebKit.

An error arriving after the last step of a phase is appended to the last log entry that ran, for visibility — it never retroactively fails anything there, unlike a late network failure. Popups aren't watched. A console failure inside a cleanup group skips the rest of that group, same as any other hard failure there.

## Failure evidence

```yaml
failureDir: './.waf-failures'
```

Whenever a step is logged `failed`, `soft-failed`, or `ignored` (all three mean the action itself actually broke — `onError`/`soft` only decide whether the run continues), three files are saved under `failureDir`, named with the step's label and a timestamp: a full-page screenshot (`.png`), the page's HTML (`.html`), and its URL (`.url.txt`). The HTML and URL are masked the same as everywhere else; **the screenshot never is** — don't point `failureDir` at a flow that shows secrets in visible form fields. The same underlying error propagating through nested steps (e.g. a fragment inside a loop) only captures once, at the innermost step.

No evidence is captured when there's no live browser to capture from (a failure before `browser-open` succeeds, or during a failed `browser-close`), or for an end-of-phase network/console finding that has no step to attach to. The directory isn't cleaned up or capped — it grows with every failing run; keep it out of `.gitignore`-blind spots if you don't want it committed by accident.

## `--report` / `--junit`

```bash
waf run --config x.yaml --report result.json --junit result.xml
```

- `--report` writes the full `RunResult` (already masked) as pretty-printed JSON — nothing new is computed, it's exactly what a library caller would get back from `run()`.
- `--junit` writes one `<testcase>` per step-log entry (cleanup-phase entries included, so names can repeat if the same label is reused in both phases). `failed`/`soft-failed`/`ignored` all map to `<failure type="...">` — a dashboard sees every real failure, including ones `onError: ignore` swallowed, with `type` letting a consumer that cares filter them apart. `skipped` maps to `<skipped/>`. A run that fails before or outside any step (bad config, an unresolved `{{env.*}}`, a late network failure) gets one synthetic `run (waf)` failing testcase, so the XML's pass/fail reading always agrees with the process's exit code.

Both work in `--dry-run` mode (an empty, valid suite). A report write failure only warns — it never changes the exit code.

## Example: `configs/example.yaml`

The bundled example scrapes the Hacker News front page and saves the results:

1. `browser-open` → navigate to `news.ycombinator.com`
2. `wait-for-selector` → wait for the story list
3. `scrape-all` → collect title + link for every story
4. `store-value` / `log` → track and log a page counter
5. `save-to-file` → write results to `./output/hn-stories.json`
6. `screenshot` → save `./output/hn-screenshot.png`
7. `browser-close`

Run it with:

```bash
waf run --config configs/example.yaml
```

## Development

```bash
npm run dev     # run the CLI directly via ts-node
npm run build   # compile TypeScript to dist/
npm start       # run the compiled CLI from dist/
```

Project layout:

```
src/
├── index.ts                Public API (run(), types)
├── cli.ts                  CLI entrypoint (commander)
├── loader.ts                Config file parsing/validation (YAML + JSON)
├── context.ts               RuntimeContext: {{ctx.*}} store, finally queue, network/console buffers
├── executor.ts               Recursive step runner, token interpolation, ifExists/timeout/network checks
├── logger.ts                 Structured per-step run logger, secret masking
├── env.ts                     Pre-flight {{env.*}}/{{ctx.*}} token validation
├── network.ts                 `network:` watch, response listener, attribution
├── retry.ts                   `retry:` validation and execution
├── fragment.ts                 `use` fragment loading
├── walk-steps.ts               Shared recursive step-tree walker
├── failure-evidence.ts         `failureDir` screenshot/HTML/URL capture
├── report.ts                   `--report`/`--junit` output builders
└── actions/
    ├── index.ts              Action dispatcher (soft/retry/waitForResponse wrapping)
    ├── browser.ts             browser-open, browser-close
    ├── navigation.ts          navigate, reload, go-back
    ├── interaction.ts         click, type, clear, press-key, select-option, hover, scroll,
    │                          set-input-files, set-checked, scroll-into-view
    ├── wait.ts                wait-for-selector, wait-for-navigation, wait-for-timeout
    ├── read.ts                scrape-text, scrape-attribute, scrape-all, element-exists
    ├── context.ts             store-value, log
    ├── output.ts              save-to-file, screenshot
    ├── control.ts             loop, if, if-else, break
    ├── assert.ts               the seven assert-* actions
    ├── response.ts             waitForResponse wrapper, URL glob/regex matching
    ├── session.ts              save-storage-state, add-cookies
    ├── generate.ts              generate-value
    └── use.ts                   use (fragments)
```

## License

MIT — see [LICENSE](LICENSE).

## Acknowledgements

Built on [Playwright](https://playwright.dev/) (Apache-2.0) by Microsoft.
Dependency and browser-engine license details are in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
