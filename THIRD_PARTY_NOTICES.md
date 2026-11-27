# Third-Party Notices

`waf-automation` is distributed under the MIT License (see LICENSE).
It does not bundle any third-party code — the packages below are installed
separately by npm as dependencies. Their license terms apply to those
packages, not to this project's own source.

## Runtime dependencies

### commander — MIT

Copyright (c) 2011 TJ Holowaychuk <tj@vision-media.ca>

### js-yaml — MIT

Copyright (C) 2011-2015 by Vitaly Puzrin

- argparse (transitive) — Python Software Foundation License (Python-2.0)

### playwright / playwright-core — Apache-2.0

Copyright (c) Microsoft Corporation

Contains code derived from the Puppeteer project (Apache-2.0).
Full license text: https://github.com/microsoft/playwright/blob/main/LICENSE

## Browser engines

`waf` drives browser binaries that Playwright downloads on demand via
`npx playwright install`. These are **not** distributed with this package
and are governed by their own licenses:

- Chromium — BSD-3-Clause and other permissive licenses
- Firefox — Mozilla Public License 2.0
- WebKit — LGPL-2.1 / BSD-2-Clause / BSD-3-Clause
