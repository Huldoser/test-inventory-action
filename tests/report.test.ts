import { describe, expect, it } from 'vitest';
import { parseReport, type Report } from '../src/report.ts';

const HEAD = '36c23aa0f1e2d3c4b5a69788796a5b4c3d2e1f00';
const test = { name: 'orders > fills a market order', file: 'tests/orders.test.ts', line: 4 };
const REPORT: Report = {
  repository: 'trading-desk/strategy-engine',
  number: 42,
  head: HEAD,
  failedOn: ['wont-run', 'focused', 'ineffective-assertions', 'guardrails'],
  sections: {
    wontRun: [{ file: 'tests/strategies/mean-reversion.spec.ts', tests: 3, change: 'new', config: 'vitest.config.ts' }],
    turnedOff: [
      { state: 'skip', condition: "browserName === 'webkit'", reason: null, was: null, tests: [{ ...test, count: 1 }] },
    ],
    removed: [test],
    deletedFiles: [{ file: 'tests/orders/limit-order.test.ts', tests: 2 }],
    copiedBodies: [{ added: test, existing: test }],
    addedEmpty: [test],
    addedWithoutAssertions: [test],
    assertsNothing: [{ ...test, from: 1 }],
    focused: [test],
    vacuousAssertions: [{ ...test, count: 1 }],
    ineffectiveAssertions: [{ ...test, count: 1 }],
    weakenedAssertions: [{ ...test, weak: 1, specificFrom: 2, specificTo: 1 }],
    unawaitedAssertions: [{ ...test, count: 1 }],
    fixedWaits: [
      { ...test, perTestMs: 250, hasNonLiteral: false },
      { ...test, name: 'beforeAll', perTestMs: 0, sharedHookMs: 500, hasNonLiteral: false },
    ],
    guardrails: [
      {
        kind: 'coverage-lowered',
        file: 'vitest.config.ts',
        line: 12,
        reason: 'Lowered lines coverage threshold from 100% to 85%',
      },
    ],
    rewritten: [{ file: 'tests/strategies/crossover.test.ts', removed: 1, added: 2 }],
    renamed: [{ from: test, to: { ...test, name: 'orders > fills a market order at the last trade' } }],
    helpersChanged: [{ file: 'src/pnl/fees.ts', tests: [test] }],
    fewerAssertions: [{ ...test, from: 2, to: 1 }],
    added: [test],
  },
  facts: {
    runners: [{ framework: 'vitest', version: '5.0.5' }],
    base: '794d084a1b2c3d4e5f60718293a4b5c6d7e8f901',
    head: HEAD,
    tests: 412,
    seconds: 3.2,
    core: '0.10.4',
  },
};

describe("the scan's report, as the comment step reads it", () => {
  it('reads back what the scan writes', () => {
    expect(parseReport(JSON.parse(JSON.stringify(REPORT)))).toEqual(REPORT);
    const outsideConfigs: Report = {
      ...REPORT,
      sections: {
        ...REPORT.sections,
        wontRun: [{ file: 'scripts/replay-feed.test.ts', tests: 2, change: 'new', config: null }],
      },
    };
    expect(parseReport(JSON.parse(JSON.stringify(outsideConfigs)))).toEqual(outsideConfigs);
  });

  it('reads reports written before added-body, assertion-quality and guardrail checks', () => {
    const {
      copiedBodies,
      addedEmpty,
      addedWithoutAssertions,
      focused,
      vacuousAssertions,
      ineffectiveAssertions,
      weakenedAssertions,
      unawaitedAssertions,
      fixedWaits,
      guardrails,
      ...older
    } = REPORT.sections;
    expect(copiedBodies).toHaveLength(1);
    expect(addedEmpty).toHaveLength(1);
    expect(addedWithoutAssertions).toHaveLength(1);
    expect(focused).toHaveLength(1);
    expect(vacuousAssertions).toHaveLength(1);
    expect(ineffectiveAssertions).toHaveLength(1);
    expect(weakenedAssertions).toHaveLength(1);
    expect(unawaitedAssertions).toHaveLength(1);
    expect(fixedWaits).toHaveLength(2);
    expect(guardrails).toHaveLength(1);
    const { failedOn, ...withoutFailedOn } = REPORT;
    expect(failedOn).toEqual(['wont-run', 'focused', 'ineffective-assertions', 'guardrails']);
    expect(parseReport({ ...withoutFailedOn, sections: older })).toMatchObject({
      failedOn: [],
      sections: {
        ...older,
        copiedBodies: [],
        addedEmpty: [],
        addedWithoutAssertions: [],
        focused: [],
        vacuousAssertions: [],
        ineffectiveAssertions: [],
        weakenedAssertions: [],
        unawaitedAssertions: [],
        fixedWaits: [],
        guardrails: [],
      },
    });
  });

  // A pull request from a fork runs its own copy of the workflow that writes the report.
  it.each([
    ['the report', null],
    ['repository', { ...REPORT, repository: 'trading-desk/strategy-engine/../other' }],
    ['head', { ...REPORT, head: 'main' }],
    ['failedOn', { ...REPORT, failedOn: 'wont-run' }],
    ['failedOn[0]', { ...REPORT, failedOn: ['unknown-gate'] }],
    ['failedOn[0]', { ...REPORT, failedOn: [42] }],
    ['number', { ...REPORT, number: -1 }],
    ['sections', { ...REPORT, sections: 'none' }],
    ['wontRun', { ...REPORT, sections: { ...REPORT.sections, wontRun: {} } }],
    [
      'wontRun[0].config',
      {
        ...REPORT,
        sections: {
          ...REPORT.sections,
          wontRun: [{ file: 'a.spec.ts', tests: 1, change: 'new', config: ['vitest.config.ts'] }],
        },
      },
    ],
    [
      'wontRun[0].change',
      { ...REPORT, sections: { ...REPORT.sections, wontRun: [{ file: 'a.spec.ts', tests: 1, change: '**now**' }] } },
    ],
    [
      'ineffectiveAssertions[0].count',
      {
        ...REPORT,
        sections: { ...REPORT.sections, ineffectiveAssertions: [{ ...test, count: 'one' }] },
      },
    ],
    [
      'fixedWaits[0].hasNonLiteral',
      {
        ...REPORT,
        sections: { ...REPORT.sections, fixedWaits: [{ ...test, perTestMs: 100, hasNonLiteral: 'yes' }] },
      },
    ],
    [
      'guardrails[0].kind',
      {
        ...REPORT,
        sections: {
          ...REPORT.sections,
          guardrails: [{ kind: 'custom-kind', file: 'vitest.config.ts', line: 1, reason: 'custom' }],
        },
      },
    ],
    [
      'guardrails[0].file',
      {
        ...REPORT,
        sections: {
          ...REPORT.sections,
          guardrails: [{ kind: 'coverage-lowered', file: '../vitest.config.ts', line: 1, reason: 'lowered' }],
        },
      },
    ],
    [
      'guardrails[0].reason',
      {
        ...REPORT,
        sections: {
          ...REPORT.sections,
          guardrails: [{ kind: 'coverage-lowered', file: 'vitest.config.ts', line: 1, reason: 42 }],
        },
      },
    ],
    [
      'turnedOff[0].state',
      { ...REPORT, sections: { ...REPORT.sections, turnedOff: [{ ...REPORT.sections.turnedOff[0], state: 'off' }] } },
    ],
    [
      'turnedOff[0].reason',
      { ...REPORT, sections: { ...REPORT.sections, turnedOff: [{ ...REPORT.sections.turnedOff[0], reason: 7 }] } },
    ],
    [
      'turnedOff[0].tests[0].count',
      {
        ...REPORT,
        sections: {
          ...REPORT.sections,
          turnedOff: [{ ...REPORT.sections.turnedOff[0], tests: [{ ...test, count: 'all' }] }],
        },
      },
    ],
    [
      'facts.runners[0].framework',
      { ...REPORT, facts: { ...REPORT.facts, runners: [{ framework: 'karma', version: '6.4.4' }] } },
    ],
    [
      'turnedOff[0].was',
      { ...REPORT, sections: { ...REPORT.sections, turnedOff: [{ ...REPORT.sections.turnedOff[0], was: ['ci'] }] } },
    ],
    ['removed[0].line', { ...REPORT, sections: { ...REPORT.sections, removed: [{ ...test, line: '4' }] } }],
    ['facts.tests', { ...REPORT, facts: { ...REPORT.facts, tests: '<b>412</b>' } }],
    ['facts.seconds', { ...REPORT, facts: { ...REPORT.facts, seconds: -1 } }],
    [
      'facts.runners[0].version',
      { ...REPORT, facts: { ...REPORT.facts, runners: [{ framework: 'vitest', version: 5 }] } },
    ],
    [
      'wontRun[0].config',
      {
        ...REPORT,
        sections: {
          ...REPORT.sections,
          wontRun: [{ file: 'a.spec.ts', tests: 1, change: 'new', config: '../../vitest.config.ts' }],
        },
      },
    ],
    // Links to the files are built from facts.head, so it must be the commit the comment step checks.
    ['facts.head', { ...REPORT, facts: { ...REPORT.facts, head: '0123456789abcdef0123456789abcdef01234567' } }],
    [
      'removed[0].name',
      { ...REPORT, sections: { ...REPORT.sections, removed: [{ ...test, name: 'x'.repeat(2_001) }] } },
    ],
    ['facts.core', { ...REPORT, facts: { ...REPORT.facts, core: '0.10.4'.repeat(20) } }],
    ['added', { ...REPORT, sections: { ...REPORT.sections, added: Array.from({ length: 100_001 }, () => test) } }],
  ])('refuses a report whose %s is not what the scan writes', (where, value) => {
    expect(() => parseReport(value)).toThrow(
      `The scan's report.json isn't one this version of the action writes: ${where} is not valid.`,
    );
  });

  // A path becomes a link to the repository and a code span in a table, so it may only be a plain relative path.
  it.each([
    '../../../../evil-org/repo/blob/main/orders.test.ts',
    '/etc/hosts',
    'tests/orders\\|<b>@desk-team</b>.test.ts',
    'tests/orders\u0007.test.ts',
    'tests//orders.test.ts',
    'tests/./orders.test.ts',
    '',
  ])('refuses the path %j', (file) => {
    const value = { ...REPORT, sections: { ...REPORT.sections, removed: [{ ...test, file }] } };
    expect(() => parseReport(value)).toThrow('removed[0].file is not valid');
  });
});
