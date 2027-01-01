import {
  formatDiffSarif,
  type ChangeKind,
  type GuardrailChange,
  type InventoryDiff,
  type SarifLog,
  type SarifResult,
  type SarifRule,
  type TestChange,
  type WorkspaceDiff,
} from 'test-inventory';
import type { RevisionScan } from './scan.ts';
import { checksLess } from './section-utils.ts';
import { diffRevisions, type Sections } from './sections.ts';
import { FIXTURE_PATH } from './statuses.ts';

const FILE_NOT_RUN_RULE: SarifRule = {
  id: 'test-inventory/file-not-run',
  shortDescription: { text: 'Test file is not collected by any runner configuration.' },
  defaultConfiguration: { level: 'warning' },
};

const EMPTY_SUMMARY: Record<ChangeKind | 'changed' | 'unchanged', number> = {
  added: 0,
  removed: 0,
  moved: 0,
  renamed: 0,
  bodyChanged: 0,
  dependenciesChanged: 0,
  newlySkipped: 0,
  reEnabled: 0,
  stateChanged: 0,
  tagsChanged: 0,
  assertionsWeakened: 0,
  metadataChanged: 0,
  changed: 0,
  unchanged: 0,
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
  const { after: now } = change;
  if (wontRun.has(now.relativeFilePath) || FIXTURE_PATH.test(now.relativeFilePath)) return null;
  if (!checksLess(change)) {
    return { ...change, kinds: change.kinds.filter((kind) => kind !== 'assertionsWeakened') };
  }
  return change;
}

/** Builds a deterministic SARIF 2.1.0 log combining diff regressions, guardrails, and uncollected test files. */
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

  const coreGuardrails: GuardrailChange[] = sections.guardrails
    .filter((item): item is typeof item & { kind: GuardrailChange['kind'] } => item.kind !== 'retries-raised')
    .map((item) => ({
      kind: item.kind,
      relativeFilePath: item.file,
      lineStart: item.line > 0 ? item.line : null,
      message: item.reason,
    }));
  const configRetries = sections.guardrails.filter((item) => item.kind === 'retries-raised');

  const alignedDiffs = diffs.map((diff) => ({
    ...diff,
    // Shared hooks come from the same reviewed rows as the PR comment.
    sharedHookWaits: [],
    changes: diff.changes
      .map((change) => alignChangeForSarif(change, wontRun, rewritten))
      .filter((change): change is TestChange => change !== null),
    guardrails: [] as GuardrailChange[],
  }));

  let rules: SarifRule[] = [];
  const results: SarifResult[] = [];
  if (alignedDiffs.length > 0 || coreGuardrails.length > 0 || configRetries.length > 0) {
    const workspaceDiff: WorkspaceDiff = {
      schemaVersion: 1,
      tool: { name: 'test-inventory', version: coreVersion },
      frameworks: alignedDiffs.map((diff) => diff.framework),
      beforeToolVersion: alignedDiffs[0]?.beforeToolVersion ?? coreVersion,
      afterToolVersion: alignedDiffs[0]?.afterToolVersion ?? coreVersion,
      hashesComparable: alignedDiffs.every((diff) => diff.hashesComparable),
      summary: EMPTY_SUMMARY,
      diffs: alignedDiffs,
      guardrails: coreGuardrails,
      warnings: [],
    };
    const log = formatDiffSarif(workspaceDiff);
    rules = [...log.runs[0].tool.driver.rules];
    results.push(...log.runs[0].results);

    const hasTestLevelRetries = results.some((result) => result.ruleId === 'test-inventory/diff-retries-raised');
    if (!hasTestLevelRetries) {
      for (const item of configRetries) {
        results.push({
          ruleId: 'test-inventory/diff-retries-raised',
          level: 'note',
          message: { text: `${item.reason}: ${item.file}` },
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: item.file },
                region: { startLine: item.line },
              },
            },
          ],
        });
      }
    }
  }

  for (const item of sections.fixedWaits) {
    if (item.sharedHookMs === undefined) continue;
    results.push({
      ruleId: 'test-inventory/diff-fixed-wait',
      level: 'note',
      message: { text: `${item.name} added or increased shared waits (${item.sharedHookMs}ms).` },
      locations: [{ physicalLocation: { artifactLocation: { uri: item.file }, region: { startLine: item.line } } }],
    });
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
