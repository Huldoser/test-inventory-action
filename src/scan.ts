import {
  scan,
  scanWorkspace,
  type Diagnostic,
  type Framework,
  type Inventory,
  type SuiteRecord,
  type Summary,
  type TestRecord,
} from 'test-inventory';
import { ignoredGlobs, type Discovery } from './discover.ts';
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

/** The runners that come with a runtime. No config places their files, so they are only asked about those left over. */
const BUILT_IN: ReadonlySet<Framework> = new Set(['node', 'bun']);

const filesWith = (inventory: Inventory, code: Diagnostic['code']) =>
  new Set(inventory.diagnostics.filter((d) => d.code === code).map((d) => d.relativeFilePath));

/**
 * Adds a runner's scan of the files left over to its scan of those its configs collect, whose records of the same files
 * it replaces. A file left over that a collected test imports isn't refused: its tests run in the importing file.
 */
function withLeftover(collected: Inventory | undefined, leftover: Inventory): Inventory {
  if (!collected) return leftover;
  const again = new Set(leftover.files.map((file) => file.relativeFilePath));
  const imported = new Set(collected.tests.flatMap((test) => test.dependencies));
  const merge = <T extends { relativeFilePath: string }>(before: T[], after: T[]): T[] =>
    [...before.filter((item) => !again.has(item.relativeFilePath)), ...after].sort((a, b) =>
      a.relativeFilePath < b.relativeFilePath ? -1 : a.relativeFilePath > b.relativeFilePath ? 1 : 0,
    );
  const known = new Set(collected.configs.map((config) => config.relativeFilePath));
  const configs = merge(
    collected.configs,
    leftover.configs.filter((config) => !known.has(config.relativeFilePath)),
  );
  const files = merge(collected.files, leftover.files);
  const suites = merge(collected.suites, leftover.suites);
  const tests = merge(collected.tests, leftover.tests);
  const diagnostics = merge(
    collected.diagnostics,
    leftover.diagnostics.filter(
      (d) => again.has(d.relativeFilePath) && !(d.code === 'file-not-run' && imported.has(d.relativeFilePath)),
    ),
  );
  const summary = summarizeInventory(files.length, suites, tests, diagnostics);
  return { ...collected, summary, configs, files, suites, tests, diagnostics };
}

/**
 * Scans a revision's tests with every runner it uses: first the files each runner's configs collect, in one scan that
 * shares the modules it reads, then with every runner the possible test files no config collected. A file several
 * runners read keeps its records under one runner, so a change to it is reported once:
 * - rank 4: collected by an explicit runner config without `file-not-run` or `framework-mismatch`
 * - rank 3: collected by a configless runner (such as `node:test`, `bun:test` or default Mocha) without mismatch
 * - rank 2: refused with `file-not-run` without `framework-mismatch`
 * - rank 1: read by a runner only an import elsewhere shows, without mismatch
 * - rank 0: reported as `framework-mismatch`
 */
export async function scanRevision(
  root: string,
  discovery: Discovery,
  signal: AbortSignal,
  assertionHelpers?: string[],
  testPackages?: string[],
  ignore?: string[],
): Promise<RevisionScan> {
  const { runners, importedOnly } = discovery;
  const options = { root, ignore: ignoredGlobs(ignore), assertionHelpers, testPackages, signal };
  const found = new Map<Framework, Inventory>();
  const placed = new Set<string>();
  const configured = runners.filter((framework) => !BUILT_IN.has(framework));
  if (configured.length > 0) {
    const { inventories } = await scanWorkspace({ ...options, frameworks: configured });
    for (const inventory of inventories) {
      found.set(inventory.framework, inventory);
      const mismatched = filesWith(inventory, 'framework-mismatch');
      for (const { config, relativeFilePath, testCount } of inventory.files)
        if (config !== null && testCount > 0 && !mismatched.has(relativeFilePath)) placed.add(relativeFilePath);
    }
  }
  const leftover = discovery.files.filter((file) => !placed.has(file)).map(literalPattern);
  if (leftover.length > 0) {
    for (const framework of runners) {
      const inventory = await scan({ ...options, framework, patterns: leftover });
      found.set(framework, withLeftover(found.get(framework), inventory));
    }
  }
  const scans = runners.flatMap((framework): [Framework, Inventory][] => {
    const inventory = found.get(framework);
    return inventory ? [[framework, inventory]] : [];
  });
  // A revision without possible test files reports no runners, rather than runners without tests.
  if (discovery.files.length === 0 && scans.every(([, inventory]) => inventory.tests.length === 0)) scans.length = 0;
  const statuses = fileStatuses(Object.fromEntries(scans), importedOnly);
  const owners = new Map<string, { framework: Framework; rank: number }>();
  for (const [framework, inventory] of scans) {
    const refused = filesWith(inventory, 'file-not-run');
    const mismatched = filesWith(inventory, 'framework-mismatch');
    for (const file of inventory.files) {
      if (file.testCount === 0) continue;
      const { relativeFilePath } = file;
      const rank = mismatched.has(relativeFilePath)
        ? 0
        : importedOnly.includes(framework)
          ? 1
          : refused.has(relativeFilePath)
            ? 2
            : file.config === null
              ? 3
              : 4;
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
