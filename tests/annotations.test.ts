import { describe, expect, it } from 'vitest';
import type { TestRecord } from 'test-inventory';
import { ANNOTATION_LIMIT, buildAnnotations } from '../src/annotations.ts';
import type { RevisionScan } from '../src/scan.ts';
import type { Sections, TestRef } from '../src/section-utils.ts';

const EMPTY: Sections = {
  wontRun: [],
  turnedOff: [],
  removed: [],
  deletedFiles: [],
  assertsNothing: [],
  focused: [],
  vacuousAssertions: [],
  weakenedAssertions: [],
  unawaitedAssertions: [],
  fixedWaits: [],
  copiedBodies: [],
  addedEmpty: [],
  addedWithoutAssertions: [],
  rewritten: [],
  renamed: [],
  helpersChanged: [],
  fewerAssertions: [],
  added: [],
};

const ref = (name: string, file: string, line: number): TestRef => ({ name, file, line });

function headWithLines(entries: { file: string; start: number; end: number }[]): RevisionScan {
  return {
    root: '/workspace',
    statuses: new Map(),
    inventories: {
      vitest: {
        tests: entries.map(
          (entry) =>
            ({
              relativeFilePath: entry.file,
              lineStart: entry.start,
              lineEnd: entry.end,
            }) as TestRecord,
        ),
      } as NonNullable<RevisionScan['inventories']['vitest']>,
    },
  };
}

describe('buildAnnotations', () => {
  it('emits ::error for focused and triggered fail-on gates, ::warning for other findings, and escapes command syntax', () => {
    const sections: Sections = {
      ...EMPTY,
      wontRun: [
        { file: 'tests/orders,v2/uncollected:limit.spec.ts', tests: 1, change: 'new', config: 'vitest.config.ts' },
        { file: 'scripts/orphaned.spec.ts', tests: 2, change: 'stopped', config: null },
      ],
      turnedOff: [
        {
          state: 'skip',
          condition: null,
          reason: 'Broker feed 100%\r\nmaintenance',
          was: null,
          tests: [{ ...ref('quotes › streams L2 book', 'tests/quotes.test.ts', 10), count: 2 }],
        },
        {
          state: 'fixme',
          condition: null,
          reason: null,
          was: null,
          tests: [{ ...ref('orders › cancels stop order', 'tests/orders.test.ts', 22), count: 1 }],
        },
      ],
      removed: [ref('risk › rejects negative margin', 'tests/risk.test.ts', 14)],
      assertsNothing: [
        { ...ref('pnl › calculates realised gain', 'tests/pnl.test.ts', 5), from: 1 },
        { ...ref('pnl › calculates fee rebate', 'tests/pnl.test.ts', 18), from: 3 },
      ],
      focused: [ref('orders › submits market order\n::set-output', 'tests/orders.test.ts', 8)],
      vacuousAssertions: [
        { ...ref('orders › validates price tick', 'tests/orders.test.ts', 30), count: 1 },
        { ...ref('orders › validates lot size', 'tests/orders.test.ts', 40), count: 2 },
      ],
      weakenedAssertions: [
        { ...ref('pricing › quotes spread', 'tests/pricing.test.ts', 12), weak: 1, specificFrom: 2, specificTo: 1 },
      ],
      unawaitedAssertions: [
        { ...ref('stream › awaits ticker snapshot', 'tests/stream.spec.ts', 15), count: 1 },
        { ...ref('stream › awaits order ack', 'tests/stream.spec.ts', 25), count: 2 },
      ],
      fixedWaits: [
        { ...ref('ui › sleeps 250ms', 'tests/ui.spec.ts', 4), perTestMs: 250, hasNonLiteral: false },
        { ...ref('ui › sleeps dynamically', 'tests/ui.spec.ts', 9), perTestMs: 0, hasNonLiteral: true },
        { ...ref('ui › sleeps both ways', 'tests/ui.spec.ts', 14), perTestMs: 500, hasNonLiteral: true },
      ],
      copiedBodies: [
        {
          added: ref('auction › clears close', 'tests/auction.test.ts', 20),
          existing: ref('auction › clears open', 'tests/auction.test.ts', 6),
        },
      ],
      addedEmpty: [ref('auction › settles imbalances', 'tests/auction.test.ts', 29)],
      addedWithoutAssertions: [ref('types › checks order union', 'tests/types.test.ts', 3)],
    };
    const head = headWithLines([
      { file: 'tests/orders.test.ts', start: 8, end: 11 },
      { file: 'tests/orders.test.ts', start: 22, end: 22 },
    ]);

    // Without fail-on: focused is ::error, addedWithoutAssertions is omitted, others are ::warning.
    const defaultCommands = buildAnnotations(sections, head);
    expect(defaultCommands[0]).toBe(
      '::error file=tests/orders.test.ts,line=8,endLine=11,title=Focused test (.only)::orders › submits market order%0A::set-output is marked .only and can skip the rest of the suite in CI.',
    );
    expect(defaultCommands).toContain(
      "::warning file=tests/orders%2Cv2/uncollected%3Alimit.spec.ts,line=1,endLine=1,title=Tests won't run::New test file (1 test) is not collected by vitest.config.ts.",
    );
    expect(defaultCommands).toContain(
      "::warning file=scripts/orphaned.spec.ts,line=1,endLine=1,title=Tests won't run::Previously collected test file (2 tests) is not collected by any runner configuration.",
    );
    expect(defaultCommands).toContain(
      '::warning file=tests/quotes.test.ts,line=10,endLine=10,title=Test turned off::quotes › streams L2 book (2 tests) is now skip: Broker feed 100%25%0D%0Amaintenance.',
    );
    expect(defaultCommands.some((line) => line.includes('Callback without runtime assertions'))).toBe(false);

    // With fail-on gates triggered: gated findings escalate to ::error and sort ahead of warnings.
    const gatedCommands = buildAnnotations(sections, head, ['wont-run', 'added-without-assertions']);
    const errors = gatedCommands.filter((line) => line.startsWith('::error '));
    expect(errors).toHaveLength(4);
    expect(errors.at(-1)).toBe(
      '::error file=tests/types.test.ts,line=3,endLine=3,title=Callback without runtime assertions::types › checks order union has no recognized runtime assertion calls.',
    );
  });

  it('caps emitted annotations at 25 and prioritizes errors ahead of warnings', () => {
    const removed = Array.from({ length: 30 }, (_, index) =>
      ref(`orders › validates tick rule ${index + 1}`, 'tests/orders/ticks.test.ts', index + 1),
    );
    const fixedWaits = [
      { ...ref('orders › sleeps on submit', 'tests/orders/submit.spec.ts', 12), perTestMs: 200, hasNonLiteral: false },
    ];
    const commands = buildAnnotations({ ...EMPTY, removed, fixedWaits }, headWithLines([]), ['fixed-waits']);
    expect(commands).toHaveLength(ANNOTATION_LIMIT);
    expect(commands[0]).toContain('::error file=tests/orders/submit.spec.ts,line=12,endLine=12,title=Fixed wait::');
    expect(commands.slice(1).every((line) => line.startsWith('::warning '))).toBe(true);
  });
});
