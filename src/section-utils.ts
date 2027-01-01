import type { TestChange, TestState } from 'test-inventory';

/** A test, as the comment names it. */
export interface TestRef {
  name: string;
  file: string;
  line: number;
}

/** Categories of test runner config, manifest script, or CI workflow guardrail weakenings. */
export type GuardrailSectionKind =
  'retries-raised' | 'coverage-lowered' | 'forbid-only-disabled' | 'script-weakened' | 'workflow-weakened';

/** One weakened test or CI guardrail (`line` is `0` when the file itself was deleted at head). */
export interface SectionGuardrail {
  kind: GuardrailSectionKind;
  file: string;
  line: number;
  reason: string;
}

/** What a pull request does to the tests, sorted into the comment's sections. */
export interface Sections {
  /** Test files no runner collects, new ones and ones a change stopped collecting, with the nearest config. */
  wontRun: { file: string; tests: number; change: 'new' | 'stopped'; config: string | null }[];
  /**
   * Existing tests that now skip or are expected to fail, grouped by what turns them off. Tests a describe turns off
   * together are one entry, named by the suites they share and placed where the describe sets the state, with `count`
   * tests; a test on its own counts 1. `was` is the condition they skipped on before, for tests that skipped only
   * sometimes and now always do; null for tests that ran before.
   */
  turnedOff: {
    state: TestState;
    condition: string | null;
    reason: string | null;
    was: string | null;
    tests: (TestRef & { count: number })[];
  }[];
  /** Tests removed from a file that gained none. */
  removed: TestRef[];
  /** Test files the change deletes. */
  deletedFiles: { file: string; tests: number }[];
  /** Tests that had assertions and now have none. */
  assertsNothing: (TestRef & { from: number })[];
  /** Tests newly marked `.only`. */
  focused: TestRef[];
  /** Tests that added or introduced assertions that always pass regardless of runtime behavior. */
  vacuousAssertions: (TestRef & { count: number })[];
  /** Tests that added or introduced assertions that can't fail the test (after return/throw, in if (false), or swallowed by try/catch). */
  ineffectiveAssertions: (TestRef & { count: number })[];
  /** Tests that check less than they did: specific assertions deleted or replaced with broad checks. */
  weakenedAssertions: (TestRef & { weak: number; specificFrom: number; specificTo: number })[];
  /** Tests that added or introduced unawaited async assertions. */
  unawaitedAssertions: (TestRef & { count: number })[];
  /** Tests that added or increased fixed waits or sleeps. */
  fixedWaits: (TestRef & { perTestMs: number; sharedHookMs?: number; hasNonLiteral: boolean })[];
  /** Runner config, package.json test script, or CI workflow test guardrails weakened in this pull request. */
  guardrails: SectionGuardrail[];
  copiedBodies: { added: TestRef; existing: TestRef }[];
  addedEmpty: TestRef[];
  addedWithoutAssertions: TestRef[];
  /** Files where tests were removed and others added: rewritten, renamed and edited, or replaced. */
  rewritten: { file: string; removed: number; added: number }[];
  renamed: { from: TestRef; to: TestRef }[];
  /** Tests whose own code is unchanged but that run a changed file, by that file. */
  helpersChanged: { file: string; tests: TestRef[] }[];
  fewerAssertions: (TestRef & { from: number; to: number })[];
  added: TestRef[];
}

/**
 * Whether a changed test checks less than it did. The core says so for a test left without assertions too, but when it
 * calls a helper the scan can't follow, such as one from a package, its assertions may be there.
 */
export function checksLess({ kinds, before: was, after: now }: TestChange): boolean {
  if (was === null || now === null || !kinds.includes('assertionsWeakened')) return false;
  const mayAssertInHelper = now.assertionCount === 0 && now.hasAssertionCall === null;
  return (
    !mayAssertInHelper ||
    now.vacuousAssertionCount > was.vacuousAssertionCount ||
    now.unawaitedAssertionCount > was.unawaitedAssertionCount ||
    now.ineffectiveAssertionCount > was.ineffectiveAssertionCount
  );
}

/** The sections the comment shows; the others are collapsed. */
export const VISIBLE = [
  'wontRun',
  'turnedOff',
  'removed',
  'deletedFiles',
  'assertsNothing',
  'focused',
  'vacuousAssertions',
  'ineffectiveAssertions',
  'weakenedAssertions',
  'unawaitedAssertions',
  'fixedWaits',
  'guardrails',
  'copiedBodies',
  'addedEmpty',
  'addedWithoutAssertions',
] as const;

export const ZERO_COUNTS = {
  'wont-run': 0,
  'turned-off': 0,
  removed: 0,
  'asserts-nothing': 0,
  focused: 0,
  'vacuous-assertions': 0,
  'ineffective-assertions': 0,
  'weakened-assertions': 0,
  'unawaited-assertions': 0,
  'fixed-waits': 0,
  guardrails: 0,
  'copied-bodies': 0,
  'added-without-assertions': 0,
  'added-empty': 0,
} as const;

export type GateKey = keyof typeof ZERO_COUNTS;
export const GATE_KEYS: ReadonlySet<string> = new Set(Object.keys(ZERO_COUNTS));

export function isGateKey(value: string): value is GateKey {
  return GATE_KEYS.has(value);
}

/** How many tests a pull request turns off. */
export function turnedOffCount(sections: Sections): number {
  return sections.turnedOff.reduce((sum, group) => sum + group.tests.reduce((tests, row) => tests + row.count, 0), 0);
}

/** Whether the comment has nothing to show outside its collapsed sections. */
export function isQuiet(sections: Sections): boolean {
  return VISIBLE.every((key) => sections[key].length === 0);
}
