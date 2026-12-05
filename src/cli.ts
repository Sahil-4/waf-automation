#!/usr/bin/env node
import fs from 'fs';
import path from 'path';
import { Command } from 'commander';
import { run } from './index';
import { buildJsonReport, buildJUnitReport, writeReportFile } from './report';

// Read at runtime, not imported, so this works both from src/ (ts-node) and dist/ (compiled)
// without tsconfig's rootDir rejecting a path outside src/.
const { version } = JSON.parse(
  fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8'),
) as { version: string };

const program = new Command();

program
  .name('waf')
  .description('Web Automation Framework — general-purpose browser step executor')
  .version(version);

program
  .command('run')
  .description('Execute a WAF config file')
  .requiredOption('-c, --config <path>', 'Path to .yaml, .yml, or .json config file')
  .option('--headed', 'Run with a visible browser window', false)
  .option('--dry-run', 'Validate config and print steps without executing', false)
  .option('--report <path>', 'Write the full run result as JSON to this file')
  .option('--junit <path>', 'Write the step log as JUnit XML to this file')
  .action(
    async (opts: {
      config: string;
      headed: boolean;
      dryRun: boolean;
      report?: string;
      junit?: string;
    }) => {
      const startMs = Date.now();

      if (opts.dryRun) {
        console.log('[waf] dry-run mode — validating config only');
      }

      try {
        const result = await run({
          config: opts.config,
          headed: opts.headed,
          dryRun: opts.dryRun,
        });

        const totalMs = Date.now() - startMs;
        const total = result.log.length;
        const passed = result.log.filter((l) => l.status === 'success').length;
        const failed = result.log.filter((l) => l.status === 'failed').length;
        const ignored = result.log.filter((l) => l.status === 'ignored').length;
        const softFailed = result.log.filter((l) => l.status === 'soft-failed').length;
        const skipped = result.log.filter((l) => l.status === 'skipped').length;

        console.log('');
        console.log(
          `[waf] Run complete: ${total} steps | ✓ ${passed} passed | ✗ ${failed} failed | ~ ${ignored} ignored | ~ ${softFailed} soft-failed | - ${skipped} skipped | ${totalMs}ms`,
        );

        // a report that cannot be written must not change the exit code
        const reports: [string | undefined, () => string][] = [
          [opts.report, () => buildJsonReport(result)],
          [opts.junit, () => buildJUnitReport(result, path.basename(opts.config))],
        ];
        for (const [file, build] of reports) {
          if (file === undefined) {
            continue;
          }
          try {
            await writeReportFile(file, build());
            console.log(`[waf] Wrote ${path.resolve(file)}`);
          } catch (err) {
            console.error(
              `[waf] Could not write ${file}: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }

        if (result.status === 'failed') {
          process.exit(1);
        }
      } catch (err) {
        console.error(`[waf] Fatal error: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      }
    },
  );

program.parse(process.argv);
