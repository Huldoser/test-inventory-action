import {
  diffInventories,
  formatDiffSarif,
  type Framework,
  type Inventory,
  type SarifLog,
  type SarifResult,
  type SarifRule,
} from 'test-inventory';
import type { RevisionScan } from './scan.ts';
import type { Sections } from './sections.ts';

const FILE_NOT_RUN_RULE: SarifRule = {
  id: 'test-inventory/file-not-run',
  shortDescription: { text: 'Test file is not collected by any runner configuration.' },
  defaultConfiguration: { level: 'warning' },
};

function emptyInventory(template: Inventory): Inventory {
  return {
    ...template,
    configs: [],
    files: [],
    suites: [],
    tests: [],
    diagnostics: [],
  };
}

/** Builds a deterministic SARIF 2.1.0 log combining diff regressions across all runners and uncollected test files. */
export function buildSarif(base: RevisionScan, head: RevisionScan, sections: Sections, coreVersion: string): SarifLog {
  const frameworks = [
    ...new Set([...Object.keys(base.inventories), ...Object.keys(head.inventories)]),
  ].sort() as Framework[];
  let rules: SarifRule[] = [];
  const results: SarifResult[] = [];
  for (const framework of frameworks) {
    const before = base.inventories[framework];
    const after = head.inventories[framework];
    const diff = diffInventories(
      before ?? emptyInventory(after as Inventory),
      after ?? emptyInventory(before as Inventory),
    );
    const log = formatDiffSarif(diff);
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
