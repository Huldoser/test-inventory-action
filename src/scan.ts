import {
  scan,
  type Diagnostic,
  type Framework,
  type Inventory,
  type SuiteRecord,
  type Summary,
  type TestRecord,
} from 'test-inventory';
import type { Discovery } from './discover.ts';
import { fileStatuses, type FileStatus } from './statuses.ts';

/** One revision's scans: each runner's inventory, with each file's tests under one runner only, and file statuses. */
export interface RevisionScan {
  root: string;
  inventories: Partial<Record<Framework, Inventory>>;
  statuses: Map<string, FileStatus>;
}

function countBy(items: readonly string[]): Record<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
  return Object.fromEntries([...counts].sort(([a], [b]) => a.localeCompare(b, 'en')));
}

function summarizeInventory(
  fileCount: number,
  suites: readonly SuiteRecord[],
  tests: readonly TestRecord[],
  diagnostics: readonly Diagnostic[],
): Summary {
  const count = (key: keyof TestRecord) => tests.filter((test) => test[key] === true).length;
  return {
    fileCount,
    suiteCount: suites.length,
    testCount: tests.length,
    activeCount: count('isActive'),
    skipCount: count('isSkipped'),
    fixmeCount: count('isFixme'),
    todoCount: count('isTodo'),
    expectedToFailCount: count('isExpectedToFail'),
    notLoadedCount: count('isNotLoaded'),
    onlyCount: count('isOnly'),
    conditionalCount: count('isConditional'),
    parallelCount: count('isParallel'),
    serialCount: count('isSerial'),
    parameterizedCount: count('isParameterized'),
    inLoopCount: count('isInLoop'),
    inConditionCount: count('isInCondition'),
    inFunctionCount: count('isInFunction'),
    typeTestCount: count('isTypeTest'),
    benchmarkCount: count('isBenchmark'),
    diagnosticCount: diagnostics.length,
    tagCounts: countBy(tests.flatMap((test) => [...new Set(test.tags)])),
    annotationCounts: countBy(tests.flatMap((test) => [...new Set(test.annotations.map((a) => a.type))])),
  };
}

/**
 * Scans a revision's possible test files with every runner it uses. A file several runners read keeps its records under
 * one runner, so a change to it is reported once:
 * - rank 3: collected by an explicit runner config without `file-not-run` or `framework-mismatch`
 * - rank 2: collected by a configless runner (such as `node:test`, `bun:test` or default Mocha) without mismatch
 * - rank 1: refused with `file-not-run` without `framework-mismatch`
 * - rank 0: reported as `framework-mismatch`
 */
export async function scanRevision(
  root: string,
  discovery: Discovery,
  signal: AbortSignal,
  assertionHelpers?: string[],
  testPackages?: string[],
): Promise<RevisionScan> {
  const patterns = discovery.files.map(literalPattern);
  const scans: [Framework, Inventory][] = [];
  if (patterns.length > 0) {
    for (const framework of discovery.runners)
      scans.push([framework, await scan({ root, framework, patterns, assertionHelpers, testPackages, signal })]);
  }
  const statuses = fileStatuses(Object.fromEntries(scans));
  const owners = new Map<string, { framework: Framework; rank: number }>();
  for (const [framework, inventory] of scans) {
    const about = (code: string) =>
      new Set(inventory.diagnostics.filter((d) => d.code === code).map((d) => d.relativeFilePath));
    const refused = about('file-not-run');
    const mismatched = about('framework-mismatch');
    for (const file of inventory.files) {
      if (file.testCount === 0) continue;
      const { relativeFilePath } = file;
      const rank = mismatched.has(relativeFilePath)
        ? 0
        : refused.has(relativeFilePath)
          ? 1
          : file.config === null
            ? 2
            : 3;
      const current = owners.get(relativeFilePath);
      if (!current || rank > current.rank) owners.set(relativeFilePath, { framework, rank });
    }
  }
  const inventories = Object.fromEntries(
    scans.map(([framework, inventory]) => {
      const dropped = new Set<string>();
      for (const [file, owner] of owners) {
        if (owner.framework !== framework) dropped.add(file);
      }
      if (dropped.size === 0) return [framework, inventory];
      const files = inventory.files.filter((file) => !dropped.has(file.relativeFilePath));
      const usedConfigs = new Set(files.map((file) => file.config));
      const configs = inventory.configs.filter((config) => usedConfigs.has(config.relativeFilePath));
      const suites = inventory.suites.filter((suite) => !dropped.has(suite.relativeFilePath));
      const tests = inventory.tests.filter((test) => !dropped.has(test.relativeFilePath));
      const diagnostics = inventory.diagnostics.filter((diagnostic) => !dropped.has(diagnostic.relativeFilePath));
      const summary = summarizeInventory(files.length, suites, tests, diagnostics);
      return [framework, { ...inventory, summary, configs, files, suites, tests, diagnostics }];
    }),
  );
  return { root, inventories, statuses };
}

/**
 * A glob that matches only this file. Each glob character goes in a class of its own, as `[(]`: a backslash escape
 * would be a folder separator on Windows, and a backslash in a Linux or macOS file name needs escaping too.
 */
export function literalPattern(file: string): string {
  return file.replace(/[\\()[\]{}*?!+@]/g, (character) => `[${character === '\\' ? '\\\\' : character}]`);
}
