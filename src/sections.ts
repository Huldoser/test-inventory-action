import { stripCodeComments } from './comments.ts';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { diffInventories, type Framework, type Inventory, type InventoryDiff, type TestRecord } from 'test-inventory';
import { detectGuardrails, type GuardrailOptions } from './guardrails.ts';
import type { RevisionScan } from './scan.ts';
import { checksLess, type Sections, type TestRef } from './section-utils.ts';
import { FIXTURE_PATH } from './statuses.ts';

export {
  isQuiet,
  turnedOffCount,
  VISIBLE,
  type GuardrailSectionKind,
  type SectionGuardrail,
  type Sections,
  type TestRef,
} from './section-utils.ts';

const ref = (test: TestRecord): TestRef => ({
  name: [...test.suitePath, test.title].join(' › '),
  file: test.relativeFilePath,
  line: test.lineStart,
});
/** Orders tests as a reader meets them: by file, then line. */
const byLocation = (a: TestRef, b: TestRef) => a.file.localeCompare(b.file, 'en') || a.line - b.line;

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

/** Computes one `InventoryDiff` per runner present in either `base` or `head`, in canonical framework order. */
export function diffRevisions(base: RevisionScan, head: RevisionScan): InventoryDiff[] {
  const frameworks = [
    ...new Set([...Object.keys(base.inventories), ...Object.keys(head.inventories)]),
  ].sort() as Framework[];
  return frameworks.map((framework) => {
    const before = base.inventories[framework];
    const after = head.inventories[framework];
    return diffInventories(before ?? emptyInventory(after as Inventory), after ?? emptyInventory(before as Inventory));
  });
}

interface HookWait {
  relativeFilePath: string;
  lineStart: number;
  fullName: string;
  ms: number;
  hasNonLiteral: boolean;
}

/** Core 0.21 records only the shared time inherited by each test. Compare the maximum in each
 * file once, so an unchanged hook does not become a new wait when a child test is added. */
function sharedByFile(inventory: Inventory | undefined) {
  const waits = new Map<string, number>();
  for (const test of inventory?.tests ?? []) {
    const file = test.relativeFilePath;
    waits.set(file, Math.max(waits.get(file) ?? 0, test.fixedWaits?.sharedHookMs ?? 0));
  }
  return waits;
}

export function sharedIncreases(
  diff: InventoryDiff & { sharedHookWaits?: HookWait[] },
  base: RevisionScan,
  head: RevisionScan,
): HookWait[] {
  if (diff.sharedHookWaits) return diff.sharedHookWaits;
  const before = sharedByFile(base.inventories[diff.framework]);
  const hooks: HookWait[] = [];
  for (const [file, ms] of sharedByFile(head.inventories[diff.framework])) {
    if (ms <= (before.get(file) ?? 0)) continue;
    const code = stripCodeComments(readFileSync(path.join(head.root, file), 'utf8'));
    const locations = [...code.matchAll(/\b(beforeAll|afterAll|aroundAll|before|after)\s*\(/g)];
    const single = locations.length === 1 ? locations[0] : null;
    hooks.push({
      relativeFilePath: file,
      ms,
      hasNonLiteral: false,
      fullName: single ? single[1] : 'Shared hooks',
      lineStart: single ? code.slice(0, single.index).split('\n').length : 1,
    });
  }
  return hooks;
}

/** The turned-off tests as rows: one for each describe that turns off two or more of them, one for each other test. */
function rowsOf(tests: TestRecord[]): Sections['turnedOff'][number]['tests'] {
  const rows: Sections['turnedOff'][number]['tests'] = [];
  const bySuite = new Map<string, TestRecord[]>();
  for (const test of tests.sort((a, b) => byLocation(ref(a), ref(b)))) {
    if (test.stateSource !== 'suite') rows.push({ ...ref(test), count: 1 });
    else {
      const key = `${test.relativeFilePath}\0${test.stateLine}`;
      bySuite.set(key, [...(bySuite.get(key) ?? []), test]);
    }
  }
  for (const [first, ...others] of bySuite.values()) {
    if (others.length === 0) {
      rows.push({ ...ref(first), count: 1 });
      continue;
    }
    const shared = others.reduce((prefix, test) => {
      const differs = prefix.findIndex((suite, index) => test.suitePath[index] !== suite);
      return differs === -1 ? prefix : prefix.slice(0, differs);
    }, first.suitePath);
    // A test whose state comes from its suite has the line of the describe that sets it.
    const line = first.stateLine as number;
    rows.push({ name: shared.join(' › '), file: first.relativeFilePath, line, count: others.length + 1 });
  }
  return rows.sort(byLocation);
}

export interface RevisionComparison {
  sections: Sections;
  diffs: InventoryDiff[];
  /**
   * How many tests check less than before, as `weakened-assertions` counts them: those listed as weakened, and those
   * listed only under the assertions that can't fail.
   */
  weakened: number;
}

/**
 * Compares the scans of a pull request's base and head in a single diff pass per runner, returning both the comment's
 * sections and the underlying runner diffs for SARIF generation.
 */
export function compareRevisions(
  base: RevisionScan,
  head: RevisionScan,
  changedFiles: string[],
  options?: GuardrailOptions,
): RevisionComparison {
  const changed = new Set(changedFiles);
  const testFiles = (scan: RevisionScan) =>
    new Set(
      Object.values(scan.inventories).flatMap((inventory) => inventory.tests.map((test) => test.relativeFilePath)),
    );
  const baseFiles = testFiles(base);
  const testsIn = (scan: RevisionScan, file: string) =>
    Object.values(scan.inventories).reduce(
      (sum, inventory) => sum + inventory.tests.filter((t) => t.relativeFilePath === file).length,
      0,
    );

  const sections: Sections = {
    wontRun: [],
    turnedOff: [],
    removed: [],
    deletedFiles: [],
    assertsNothing: [],
    focused: [],
    vacuousAssertions: [],
    ineffectiveAssertions: [],
    weakenedAssertions: [],
    unawaitedAssertions: [],
    fixedWaits: [],
    guardrails: [],
    copiedBodies: [],
    addedEmpty: [],
    addedWithoutAssertions: [],
    rewritten: [],
    renamed: [],
    helpersChanged: [],
    fewerAssertions: [],
    added: [],
  };
  // The config each refused file falls under, from the runner that refused it, for the comment to point to.
  const configs = new Map<string, string | null>();
  for (const inventory of Object.values(head.inventories)) {
    const refused = new Set(
      inventory.diagnostics.filter((d) => d.code === 'file-not-run').map((d) => d.relativeFilePath),
    );
    for (const file of inventory.files)
      if (refused.has(file.relativeFilePath) && !configs.has(file.relativeFilePath))
        configs.set(file.relativeFilePath, file.config);
  }
  const wontRun = new Set<string>();
  for (const [file, status] of head.statuses) {
    if (status !== 'wont-run') continue;
    wontRun.add(file);
    if (base.statuses.get(file) === 'wont-run') continue;
    sections.wontRun.push({
      file,
      tests: testsIn(head, file),
      change: baseFiles.has(file) ? 'stopped' : 'new',
      config: configs.get(file) as string | null,
    });
  }

  const removed: TestRecord[] = [];
  const added: TestRecord[] = [];
  const reviewable = (test: TestRecord) =>
    !wontRun.has(test.relativeFilePath) && !FIXTURE_PATH.test(test.relativeFilePath);
  const recordAddition = (test: TestRecord) => {
    added.push(test);
    if (!reviewable(test)) return;
    if (test.isOnly) sections.focused.push(ref(test));
    if (test.vacuousAssertionCount > 0)
      sections.vacuousAssertions.push({ ...ref(test), count: test.vacuousAssertionCount });
    if (test.ineffectiveAssertionCount > 0)
      sections.ineffectiveAssertions.push({ ...ref(test), count: test.ineffectiveAssertionCount });
    if (test.unawaitedAssertionCount > 0)
      sections.unawaitedAssertions.push({ ...ref(test), count: test.unawaitedAssertionCount });
    if (test.fixedWaits !== null && (test.fixedWaits.perTestMs > 0 || test.fixedWaits.hasNonLiteral)) {
      sections.fixedWaits.push({
        ...ref(test),
        perTestMs: test.fixedWaits.perTestMs,
        hasNonLiteral: test.fixedWaits.hasNonLiteral,
      });
    }
    if (!test.isActive || test.isBenchmark || test.isTypeTest) return;
    if (test.hasEmptyBody) sections.addedEmpty.push(ref(test));
    else if (test.hasAssertionCall === false) sections.addedWithoutAssertions.push(ref(test));
  };
  const turnedOff = new Map<string, Omit<Sections['turnedOff'][number], 'tests'> & { tests: TestRecord[] }>();
  const helpers = new Map<string, TestRef[]>();
  let weakenedElsewhere = 0;
  const diffs = diffRevisions(base, head);
  for (const diff of diffs) {
    for (const hook of sharedIncreases(diff, base, head)) {
      const file = hook.relativeFilePath;
      if (!wontRun.has(file) && !FIXTURE_PATH.test(file))
        sections.fixedWaits.push({
          file,
          line: hook.lineStart,
          name: hook.fullName,
          perTestMs: 0,
          sharedHookMs: hook.ms,
          hasNonLiteral: hook.hasNonLiteral,
        });
    }
    const beforeTests = base.inventories[diff.framework]?.tests ?? [];
    const afterTests = head.inventories[diff.framework]?.tests ?? [];
    const previousBodies = new Map(beforeTests.map((test) => [test.id, test.bodyHash]));
    const retained = new Map<string, TestRef>();
    for (const test of afterTests) {
      if (
        test.bodyHash &&
        !test.hasEmptyBody &&
        reviewable(test) &&
        test.declaredAt === null &&
        previousBodies.get(test.id) === test.bodyHash &&
        !retained.has(test.bodyHash)
      )
        retained.set(test.bodyHash, ref(test));
    }
    for (const change of diff.changes) {
      if (change.match === null) {
        if (change.after) {
          const test = change.after;
          recordAddition(test);
          const original = test.bodyHash && retained.get(test.bodyHash);
          if (original && test.declaredAt === null && reviewable(test))
            sections.copiedBodies.push({ added: ref(test), existing: original });
        } else removed.push(change.before);
        continue;
      }
      const { kinds, before: was, after: now } = change;
      if (wontRun.has(now.relativeFilePath)) continue;
      // A test that skipped only on a condition, such as a missing secret, ran wherever the condition was false:
      // skipping it always turns it off there, though the diff sees only its condition change. Marking an active test
      // expectedToFail (`test.fail()` / `it.failing()`) also stops failures from failing CI.
      const always = was.isConditional && !now.isConditional && !now.isActive;
      const newlyExpectedToFail = was.isActive && now.isExpectedToFail;
      if (kinds.includes('newlySkipped') || newlyExpectedToFail || always) {
        const before = always ? was.condition : null;
        const key = `${now.state}\0${now.condition ?? ''}\0${now.reason ?? ''}\0${before ?? ''}`;
        const group = turnedOff.get(key) ?? {
          state: now.state,
          condition: now.condition,
          reason: now.reason,
          was: before,
          tests: [],
        };
        group.tests.push(now);
        turnedOff.set(key, group);
      }
      if (!was.isOnly && now.isOnly && reviewable(now)) sections.focused.push(ref(now));
      const assertsNothing = was.assertionCount > 0 && now.assertionCount === 0 && now.hasAssertionCall === false;
      const moreVacuous = now.vacuousAssertionCount > was.vacuousAssertionCount && reviewable(now);
      const moreIneffective = now.ineffectiveAssertionCount > was.ineffectiveAssertionCount && reviewable(now);
      const moreUnawaited = now.unawaitedAssertionCount > was.unawaitedAssertionCount && reviewable(now);
      if (assertsNothing) sections.assertsNothing.push({ ...ref(now), from: was.assertionCount });
      if (moreVacuous) sections.vacuousAssertions.push({ ...ref(now), count: now.vacuousAssertionCount });
      if (moreIneffective) sections.ineffectiveAssertions.push({ ...ref(now), count: now.ineffectiveAssertionCount });
      if (moreIneffective && !assertsNothing && !moreVacuous && !moreUnawaited && checksLess(change))
        weakenedElsewhere++;
      if (moreUnawaited) sections.unawaitedAssertions.push({ ...ref(now), count: now.unawaitedAssertionCount });
      // Those four sections say what is wrong with the test, so it isn't listed as weakened too.
      if (!assertsNothing && !moreVacuous && !moreIneffective && !moreUnawaited) {
        if (checksLess(change) && reviewable(now)) {
          sections.weakenedAssertions.push({
            ...ref(now),
            weak: now.weakAssertionCount,
            specificFrom: was.specificAssertions.length,
            specificTo: now.specificAssertions.length,
          });
        } else if (now.assertionCount > 0 && now.assertionCount < was.assertionCount) {
          sections.fewerAssertions.push({ ...ref(now), from: was.assertionCount, to: now.assertionCount });
        }
      }
      const prevMs = was.fixedWaits?.perTestMs ?? 0;
      const prevNonLiteral = was.fixedWaits?.hasNonLiteral ?? false;
      if (
        now.fixedWaits !== null &&
        (now.fixedWaits.perTestMs > prevMs || (now.fixedWaits.hasNonLiteral && !prevNonLiteral)) &&
        reviewable(now)
      ) {
        sections.fixedWaits.push({
          ...ref(now),
          perTestMs: now.fixedWaits.perTestMs,
          hasNonLiteral: now.fixedWaits.hasNonLiteral,
        });
      }
      if (kinds.includes('renamed') || kinds.includes('moved')) sections.renamed.push({ from: ref(was), to: ref(now) });
      if (kinds.includes('dependenciesChanged') && !change.changedFields.includes('bodyHash')) {
        for (const file of now.dependencies) {
          if (file === now.relativeFilePath || !changed.has(file)) continue;
          helpers.set(file, [...(helpers.get(file) ?? []), ref(now)]);
        }
      }
    }
  }
  sections.turnedOff = [...turnedOff.values()].map((group) => ({ ...group, tests: rowsOf(group.tests) }));
  sections.helpersChanged = [...helpers].map(([file, tests]) => ({ file, tests }));
  sections.guardrails = detectGuardrails(base, head, diffs, options);

  // A file that lost tests and gained others was rewritten, or its tests renamed and edited, or replaced: the diff
  // can't tell these apart, so the comment groups them rather than call the old tests removed.
  const addedIn = new Map<string, number>();
  for (const test of added) {
    if (wontRun.has(test.relativeFilePath)) continue;
    addedIn.set(test.relativeFilePath, (addedIn.get(test.relativeFilePath) ?? 0) + 1);
  }
  const rewritten = new Map<string, number>();
  const deleted = new Map<string, number>();
  const headFiles = new Set(Object.values(head.inventories).flatMap((i) => i.files.map((f) => f.relativeFilePath)));
  for (const test of removed) {
    const file = test.relativeFilePath;
    // Uncollected files in example and fixture folders aren't scanned, so one whose tests are gone may still have them.
    if (FIXTURE_PATH.test(file) && !headFiles.has(file) && existsSync(path.join(head.root, file))) continue;
    if (addedIn.has(file)) rewritten.set(file, (rewritten.get(file) ?? 0) + 1);
    else if (!existsSync(path.join(head.root, file))) deleted.set(file, (deleted.get(file) ?? 0) + 1);
    else sections.removed.push(ref(test));
  }
  sections.rewritten = [...rewritten].map(([file, count]) => ({
    file,
    removed: count,
    added: addedIn.get(file) as number,
  }));
  sections.deletedFiles = [...deleted].map(([file, tests]) => ({ file, tests }));
  sections.added = added
    .filter((test) => !wontRun.has(test.relativeFilePath) && !rewritten.has(test.relativeFilePath))
    .map(ref)
    .sort(byLocation);
  sections.copiedBodies.sort((a, b) => byLocation(a.added, b.added));
  sections.addedEmpty.sort(byLocation);
  sections.addedWithoutAssertions.sort(byLocation);
  sections.removed.sort(byLocation);
  sections.assertsNothing.sort(byLocation);
  sections.focused.sort(byLocation);
  sections.vacuousAssertions.sort(byLocation);
  sections.ineffectiveAssertions.sort(byLocation);
  sections.weakenedAssertions.sort(byLocation);
  sections.unawaitedAssertions.sort(byLocation);
  sections.fixedWaits.sort(byLocation);
  sections.fewerAssertions.sort(byLocation);
  return { sections, diffs, weakened: sections.weakenedAssertions.length + weakenedElsewhere };
}

/**
 * Compares the scans of a pull request's base and head, runner by runner, and sorts what changed into sections. Tests
 * in files that won't run are reported there only, and `changedFiles` says which files a dependency change came from.
 */
export function sectionsOf(
  base: RevisionScan,
  head: RevisionScan,
  changedFiles: string[],
  options?: GuardrailOptions,
): Sections {
  return compareRevisions(base, head, changedFiles, options).sections;
}
