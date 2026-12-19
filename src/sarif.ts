import {
  formatDiffSarif,
  type InventoryDiff,
  type SarifLog,
  type SarifResult,
  type SarifRule,
  type TestChange,
} from 'test-inventory';
import type { RevisionScan } from './scan.ts';
import { diffRevisions, type Sections } from './sections.ts';
import { FIXTURE_PATH } from './statuses.ts';

const FILE_NOT_RUN_RULE: SarifRule = {
  id: 'test-inventory/file-not-run',
  shortDescription: { text: 'Test file is not collected by any runner configuration.' },
  defaultConfiguration: { level: 'warning' },
};

function alignChangeForSarif(
  change: TestChange,
  wontRun: ReadonlySet<string>,
  rewritten: ReadonlySet<string>,
): TestChange | null {
  if (change.match === null) {
    if (change.after) {
      return wontRun.has(change.after.relativeFilePath) || FIXTURE_PATH.test(change.after.relativeFilePath)
        ? null
        : change;
    }
    return rewritten.has(change.before.relativeFilePath) ? null : change;
  }
  const { before: was, after: now } = change;
  if (wontRun.has(now.relativeFilePath) || FIXTURE_PATH.test(now.relativeFilePath)) return null;
  if (
    change.kinds.includes('assertionsWeakened') &&
    now.assertionCount === 0 &&
    now.hasAssertionCall === null &&
    now.weakAssertionCount <= was.weakAssertionCount &&
    now.vacuousAssertionCount <= was.vacuousAssertionCount
  ) {
    return { ...change, kinds: change.kinds.filter((kind) => kind !== 'assertionsWeakened') };
  }
  return change;
}

/** Builds a deterministic SARIF 2.1.0 log combining diff regressions across all runners and uncollected test files. */
export function buildSarif(
  base: RevisionScan,
  head: RevisionScan,
  sections: Sections,
  coreVersion: string,
  diffs: readonly InventoryDiff[] = diffRevisions(base, head),
): SarifLog {
  const wontRun = new Set<string>(sections.wontRun.map((entry) => entry.file));
  for (const [file, status] of head.statuses) {
    if (status === 'wont-run') wontRun.add(file);
  }
  const rewritten = new Set<string>(sections.rewritten.map((entry) => entry.file));

  let rules: SarifRule[] = [];
  const results: SarifResult[] = [];
  for (const diff of diffs) {
    const changes = diff.changes
      .map((change) => alignChangeForSarif(change, wontRun, rewritten))
      .filter((change): change is TestChange => change !== null);
    const log = formatDiffSarif({ ...diff, changes, guardrails: [] });
    if (rules.length === 0) rules = [...log.runs[0].tool.driver.rules];
    results.push(...log.runs[0].results);
  }
  for (const entry of sections.wontRun) {
    const prefix = entry.change === 'new' ? 'New' : 'Previously collected';
    const noun = entry.tests === 1 ? 'test' : 'tests';
    results.push({
      ruleId: FILE_NOT_RUN_RULE.id,
      level: 'warning',
      message: {
        text: `${prefix} test file (${entry.tests} ${noun}) is not collected by any runner configuration: ${entry.file}`,
      },
      locations: [{ physicalLocation: { artifactLocation: { uri: entry.file } } }],
    });
  }
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'test-inventory',
            version: coreVersion,
            informationUri: 'https://huldoser.github.io/test-inventory/',
            rules: [...rules, FILE_NOT_RUN_RULE],
          },
        },
        results,
      },
    ],
  };
}
