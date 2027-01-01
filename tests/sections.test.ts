import { describe, expect, it } from 'vitest';
import { discover } from '../src/discover.ts';
import { scanRevision } from '../src/scan.ts';
import { buildSarif } from '../src/sarif.ts';
import { diffRevisions, sharedIncreases, compareRevisions, isQuiet, sectionsOf } from '../src/sections.ts';
import { folder, VITEST_PACKAGE, write } from './project.ts';

const CONFIG = "export default { test: { include: ['tests/**/*.test.ts'] } };\n";
const FEES =
  'export function commission(quantity: number, minimum = 1): number {\n  return Math.max(quantity * 0.005, minimum);\n}\n';
const FEES_TEST = (secAssertions: string) =>
  [
    "import { describe, expect, it } from 'vitest';",
    "import { commission } from '../../src/pnl/fees.ts';",
    '',
    "describe('fees', () => {",
    "  it('charges the minimum commission on a small order', () => {",
    '    expect(commission(10)).toBe(1);',
    '  });',
    '',
    "  it('adds the SEC fee only to sales', () => {",
    secAssertions,
    '  });',
    '});',
    '',
  ].join('\n');
const STOP_LOSS_TEST = (longStop: string, shortStop: string) =>
  [
    "import { describe, expect, it } from 'vitest';",
    '',
    "describe('stop-loss', () => {",
    `  ${longStop}('never lowers a long stop', () => {`,
    '    expect(Math.max(190, 185)).toBe(190);',
    '  });',
    '',
    `  ${shortStop}('places a short stop above the entry', () => {`,
    '    expect(200 * 1.05).toBe(210);',
    '  });',
    '});',
    '',
  ].join('\n');

/** Scans two revisions as the action does. */
async function scans(base: Record<string, string>, head: Record<string, string | null>) {
  const baseRoot = folder();
  const headRoot = folder();
  write(baseRoot, base);
  write(headRoot, { ...base });
  write(headRoot, head);
  const signal = AbortSignal.timeout(60_000);
  return [
    await scanRevision(baseRoot, discover(baseRoot), signal),
    await scanRevision(headRoot, discover(headRoot), signal),
  ] as const;
}

/** Scans two revisions as the action does and sorts their changes. */
async function compare(base: Record<string, string>, head: Record<string, string | null>, changed: string[]) {
  return sectionsOf(...(await scans(base, head)), changed);
}

describe("a pull request's test changes, by section", () => {
  it('sorts what a strategy change does to the tests into the sections the comment shows', async () => {
    const sections = await compare(
      {
        'package.json': VITEST_PACKAGE,
        'vitest.config.ts': CONFIG,
        'src/pnl/fees.ts': FEES,
        'tests/pnl/fees.test.ts': FEES_TEST('    expect(1).toBe(1);\n    expect(1.52).toBe(1.52);'),
        'tests/risk/stop-loss.test.ts': STOP_LOSS_TEST('it', 'it'),
        'tests/indicators/rsi.test.ts': [
          "import { expect, it } from 'vitest';",
          "it('is 0 when prices only fall', () => {\n  expect([5, 4, 3].length).toBe(3);\n});",
          "it('is 100 when prices only rise', () => {\n  expect([3, 4, 5].length).toBe(3);\n});",
          '',
        ].join('\n'),
        'tests/orders/limit-order.test.ts':
          "import { expect, it } from 'vitest';\nit('rejects a zero quantity', () => {\n  expect(0 > 0).toBe(false);\n});\n",
        'tests/strategies/crossover.test.ts': [
          "import { expect, it } from 'vitest';",
          "it('holds when there is no data at all', () => {\n  expect([].length).toBe(0);\n});",
          "it('buys on a golden cross', () => {\n  expect('buy').toBe('buy');\n});",
          '',
        ].join('\n'),
        'tests/portfolio/pnl.test.ts':
          "import { expect, it } from 'vitest';\nit('reports unrealised P&L', () => {\n  expect(1250 - 1000).toBe(250);\n});\n",
      },
      {
        'src/pnl/fees.ts': FEES.replace('minimum = 1', 'minimum = 1.5'),
        'tests/pnl/fees.test.ts': FEES_TEST('    expect(1).toBe(1);'),
        'tests/risk/stop-loss.test.ts': STOP_LOSS_TEST("it.skipIf(process.env.MARKET === 'closed')", 'it.skip'),
        'tests/indicators/rsi.test.ts':
          "import { expect, it } from 'vitest';\nit('is 100 when prices only rise', () => {\n  expect([3, 4, 5].length).toBe(3);\n});\n",
        'tests/orders/limit-order.test.ts': null,
        'tests/strategies/crossover.test.ts': [
          "import { expect, it } from 'vitest';",
          "it('holds when the data client returns no candles', () => {\n  expect([].length).toBe(0);\n});",
          "it('buys when the fast average crosses above the slow one', () => {\n  expect(['buy'].at(0)).toBe('buy');\n});",
          '',
        ].join('\n'),
        'tests/portfolio/pnl.test.ts':
          "import { it } from 'vitest';\nit('reports unrealised P&L', () => {\n  const unrealised = 250;\n});\n",
        'tests/strategies/mean-reversion.spec.ts':
          "import { expect, it } from 'vitest';\nit('buys below the lower band', () => {\n  expect(94 < 95).toBe(true);\n});\n",
        'tests/orders/market-order.test.ts':
          "import { expect, it } from 'vitest';\nit('fills at the last trade', () => {\n  expect(187.5).toBe(187.5);\n});\n",
      },
      ['src/pnl/fees.ts'],
    );
    expect(sections).toMatchInlineSnapshot(`
      {
        "added": [
          {
            "file": "tests/orders/market-order.test.ts",
            "line": 2,
            "name": "fills at the last trade",
          },
        ],
        "addedEmpty": [],
        "addedWithoutAssertions": [],
        "assertsNothing": [
          {
            "file": "tests/portfolio/pnl.test.ts",
            "from": 1,
            "line": 2,
            "name": "reports unrealised P&L",
          },
        ],
        "copiedBodies": [],
        "deletedFiles": [
          {
            "file": "tests/orders/limit-order.test.ts",
            "tests": 1,
          },
        ],
        "fewerAssertions": [
          {
            "file": "tests/pnl/fees.test.ts",
            "from": 2,
            "line": 9,
            "name": "fees › adds the SEC fee only to sales",
            "to": 1,
          },
        ],
        "fixedWaits": [],
        "focused": [],
        "guardrails": [],
        "helpersChanged": [
          {
            "file": "src/pnl/fees.ts",
            "tests": [
              {
                "file": "tests/pnl/fees.test.ts",
                "line": 5,
                "name": "fees › charges the minimum commission on a small order",
              },
            ],
          },
        ],
        "ineffectiveAssertions": [],
        "removed": [
          {
            "file": "tests/indicators/rsi.test.ts",
            "line": 2,
            "name": "is 0 when prices only fall",
          },
        ],
        "renamed": [
          {
            "from": {
              "file": "tests/strategies/crossover.test.ts",
              "line": 2,
              "name": "holds when there is no data at all",
            },
            "to": {
              "file": "tests/strategies/crossover.test.ts",
              "line": 2,
              "name": "holds when the data client returns no candles",
            },
          },
        ],
        "rewritten": [
          {
            "added": 1,
            "file": "tests/strategies/crossover.test.ts",
            "removed": 1,
          },
        ],
        "turnedOff": [
          {
            "condition": "process.env.MARKET === 'closed'",
            "reason": null,
            "state": "skip",
            "tests": [
              {
                "count": 1,
                "file": "tests/risk/stop-loss.test.ts",
                "line": 4,
                "name": "stop-loss › never lowers a long stop",
              },
            ],
            "was": null,
          },
          {
            "condition": null,
            "reason": null,
            "state": "skip",
            "tests": [
              {
                "count": 1,
                "file": "tests/risk/stop-loss.test.ts",
                "line": 8,
                "name": "stop-loss › places a short stop above the entry",
              },
            ],
            "was": null,
          },
        ],
        "unawaitedAssertions": [],
        "vacuousAssertions": [
          {
            "count": 1,
            "file": "tests/orders/market-order.test.ts",
            "line": 2,
            "name": "fills at the last trade",
          },
        ],
        "weakenedAssertions": [],
        "wontRun": [
          {
            "change": "new",
            "config": "vitest.config.ts",
            "file": "tests/strategies/mean-reversion.spec.ts",
            "tests": 1,
          },
        ],
      }
    `);
    expect(isQuiet(sections)).toBe(false);
  });

  it('reports tests a config change stops collecting, but not a file that never ran, a fixture, or a runner on one side', async () => {
    const unit = (title: string) =>
      `import { expect, it } from 'vitest';\nit('${title}', () => {\n  expect(1).toBe(1);\n});\n`;
    const sections = await compare(
      {
        'package.json': JSON.stringify({ devDependencies: { vitest: '5.0.5', mocha: '11.7.0' } }),
        'vitest.config.ts': CONFIG,
        '.mocharc.yml': 'spec: test/**/*.spec.js\n',
        'tests/indicators/sma.test.ts': unit('averages the last five closes'),
        'tests/pnl/fees.test.ts': unit('charges the minimum commission'),
        'tests/fixtures/broker-fill.test.ts': unit('is a recorded broker fill'),
        'scripts/replay-feed.test.ts': unit('replays a recorded feed'),
        'test/feed.spec.js': "describe('feed', () => {\n  it('reconnects after a drop', () => {});\n});\n",
      },
      {
        'package.json': JSON.stringify({ devDependencies: { vitest: '5.0.5', '@playwright/test': '1.63.0' } }),
        'vitest.config.ts': "export default { test: { include: ['tests/indicators/**/*.test.ts'] } };\n",
        '.mocharc.yml': null,
        'test/feed.spec.js': null,
        'playwright.config.ts': "export default { testDir: 'e2e' };\n",
        'e2e/place-order.spec.ts':
          "import { test } from '@playwright/test';\ntest('places a limit order', async () => {});\n",
      },
      ['vitest.config.ts'],
    );
    expect(sections.wontRun).toEqual([
      { file: 'tests/pnl/fees.test.ts', tests: 1, change: 'stopped', config: 'vitest.config.ts' },
    ]);
    expect(sections.deletedFiles).toEqual([{ file: 'test/feed.spec.js', tests: 1 }]);
    expect(sections.added).toEqual([{ name: 'places a limit order', file: 'e2e/place-order.spec.ts', line: 2 }]);
  });

  it('reports tests that skipped only without a broker key and now always skip, one row for each suite', async () => {
    const broker = (declare: string) =>
      [
        "import { describe, expect, it } from 'vitest';",
        '',
        `${declare}('broker sandbox', () => {`,
        "  describe('paper orders', () => {",
        "    it('places a paper order', () => {\n      expect('accepted').toBe('accepted');\n    });",
        '  });',
        "  it('cancels a paper order', () => {\n    expect('cancelled').toBe('cancelled');\n  });",
        '});',
        '',
        `${declare}('market data', () => {`,
        "  it('streams quotes for a watchlist', () => {\n    expect(['AAPL'].length).toBe(1);\n  });",
        "  it('reconnects after a dropped feed', () => {\n    expect('connected').toBe('connected');\n  });",
        '});',
        '',
        `${declare}('order book', () => {`,
        "  it('shows the best bid and ask', () => {\n    expect(187.49 < 187.51).toBe(true);\n  });",
        '});',
        '',
      ].join('\n');
    const sections = await compare(
      {
        'package.json': VITEST_PACKAGE,
        'vitest.config.ts': CONFIG,
        'tests/broker/sandbox.test.ts': broker('describe.runIf(process.env.BROKER_API_KEY)'),
      },
      { 'tests/broker/sandbox.test.ts': broker('describe.runIf(process.env.BROKER_API_KEY).skip') },
      ['tests/broker/sandbox.test.ts'],
    );
    expect(sections.turnedOff).toEqual([
      {
        state: 'skip',
        condition: null,
        reason: null,
        was: '!(process.env.BROKER_API_KEY)',
        tests: [
          { name: 'broker sandbox', file: 'tests/broker/sandbox.test.ts', line: 3, count: 2 },
          { name: 'market data', file: 'tests/broker/sandbox.test.ts', line: 14, count: 2 },
          { name: 'order book › shows the best bid and ask', file: 'tests/broker/sandbox.test.ts', line: 24, count: 1 },
        ],
      },
    ]);
  });

  it('identifies added tests that repeat a retained body or have an empty callback', async () => {
    const file = 'tests/orders/quotes.test.ts';
    const existing = [
      "import { expect, it } from 'vitest';",
      "it('quotes the closing price', () => { expect(quote()).toBe(100); });",
      "it('opens the book', () => {});",
    ].join('\n');
    const updated = [
      existing,
      "it('quotes the opening price', () => { expect(quote()).toBe(100); });",
      "it('rejects a crossed quote', () => { /* add the regression here */ });",
      "it.skip('waits for the auction', () => {});",
      "it('uses the broker assertion helper', () => checkQuote());",
      "it('quotes the intraday price', () => { expect(quote()).toBe(100); });",
    ].join('\n');
    const sections = await compare(
      { 'package.json': VITEST_PACKAGE, 'vitest.config.ts': CONFIG, [file]: existing },
      { [file]: updated },
      [file],
    );
    expect(sections.copiedBodies).toEqual([
      {
        added: { name: 'quotes the opening price', file, line: 4 },
        existing: { name: 'quotes the closing price', file, line: 2 },
      },
      {
        added: { name: 'quotes the intraday price', file, line: 8 },
        existing: { name: 'quotes the closing price', file, line: 2 },
      },
    ]);
    expect(sections.addedEmpty).toEqual([{ name: 'rejects a crossed quote', file, line: 5 }]);
    expect(isQuiet(sections)).toBe(false);
  });

  it('leaves out tests registered by a shared contract when a second spec invokes that contract', async () => {
    const contract =
      "import { it, expect } from 'vitest'; export function fees() { it('charges commission', () => expect(commission()).toBe(1)); }";
    const first = 'tests/orders/paper.test.ts';
    const second = 'tests/orders/live.test.ts';
    const registration = (title: string) =>
      `import { it, expect } from 'vitest'; import { fees } from './fees'; fees(); it('${title}', () => expect('${title}').toBeTruthy());`;
    const sections = await compare(
      {
        'package.json': VITEST_PACKAGE,
        'vitest.config.ts': CONFIG,
        'tests/orders/fees.ts': contract,
        [first]: registration('paper quote'),
      },
      { [second]: registration('live quote') },
      [second],
    );
    expect(sections.added.map((test) => test.file)).toContain(second);
    expect(sections.copiedBodies).toEqual([]);
  });

  it('leaves example callbacks out of added body findings even when the runner collects them', async () => {
    const file = 'tests/orders/quotes.test.ts';
    const sample = 'tests/fixtures/trading/quotes.test.ts';
    const callback = "import { it, expect } from 'vitest'; it('quotes a spread', () => expect(2).toBe(2));";
    const sections = await compare(
      { 'package.json': VITEST_PACKAGE, 'vitest.config.ts': CONFIG, [file]: callback },
      { [sample]: callback + "\nit('opens a sample order', () => {});" },
      [sample],
    );
    expect(sections.added).toHaveLength(2);
    expect(sections.addedEmpty).toEqual([]);
    expect(sections.copiedBodies).toEqual([]);
  });

  it('reports only callbacks a scanner with assertion analysis has proved free of calls to assertions', async () => {
    const root = folder();
    write(root, {
      'package.json': VITEST_PACKAGE,
      'vitest.config.ts': CONFIG,
      'tests/pnl/fees.test.ts': FEES_TEST('    void 1.52;'),
    });
    const scan = await scanRevision(root, discover(root), AbortSignal.timeout(60_000));
    const inventory = scan.inventories.vitest;
    if (!inventory) throw new Error('The quote fixture should produce a Vitest inventory');
    const base = { root, inventories: {}, statuses: new Map() };
    const compareAssertion = (hasAssertionCall: boolean | null) =>
      sectionsOf(
        base,
        {
          ...scan,
          inventories: {
            vitest: {
              ...inventory,
              tests: [{ ...inventory.tests[1], hasAssertionCall }],
            },
          },
        },
        [],
      );
    expect(compareAssertion(false).addedWithoutAssertions).toHaveLength(1);
    expect(compareAssertion(null).addedWithoutAssertions).toEqual([]);
    expect(compareAssertion(true).addedWithoutAssertions).toEqual([]);
  });

  it('reports newly focused tests, vacuous assertions and weakened assertions', async () => {
    const file = 'tests/orders/integrity.test.ts';
    const before = [
      "import { expect, it } from 'vitest';",
      "it('checks market fill', () => { expect(order.price).toBe(100); });",
      "it('checks stop trigger', () => { expect(order.price).toBe(100); expect(order.qty).toBe(10); });",
      "it('checks guard addition', () => { expect(order.price).toBe(100); });",
      "it('checks slippage cap', () => { expect(order.slippage).toBe(0.01); });",
      "it('checks async quote', async () => { await expect(fetchQuote()).resolves.toBe(100); });",
    ].join('\n');
    const after = [
      "import { expect, it } from 'vitest';",
      "it.only('checks market fill', () => { expect(order.price).toBe(100); });",
      "it('checks stop trigger', () => { expect(order.price).toBeDefined(); expect(order.qty).toBe(10); });",
      "it('checks guard addition', () => { expect(order).toBeDefined(); expect(order.price).toBe(100); });",
      "it('checks slippage cap', () => { expect(order.slippage).toBe(order.slippage); });",
      "it('checks async quote', async () => { expect(fetchQuote()).resolves.toBe(100); });",
      "it('adds vacuous check', () => { expect(true).toBe(true); });",
      "it.only('adds focused test', () => { expect(order.qty).toBe(10); });",
      "it('adds unawaited async check', async () => { expect(fetchQuote()).rejects.toThrow(); });",
    ].join('\n');
    const sections = await compare(
      { 'package.json': VITEST_PACKAGE, 'vitest.config.ts': CONFIG, [file]: before },
      { [file]: after },
      [file],
    );
    expect(sections.focused.map((item) => item.name)).toEqual(['checks market fill', 'adds focused test']);
    expect(sections.vacuousAssertions).toEqual([
      { name: 'checks slippage cap', file, line: 5, count: 1 },
      { name: 'adds vacuous check', file, line: 7, count: 1 },
    ]);
    expect(sections.weakenedAssertions).toEqual([
      { name: 'checks stop trigger', file, line: 3, weak: 1, specificFrom: 2, specificTo: 1 },
    ]);
    expect(sections.unawaitedAssertions).toEqual([
      { name: 'checks async quote', file, line: 6, count: 1 },
      { name: 'adds unawaited async check', file, line: 9, count: 1 },
    ]);
  });

  it('reports the tests that check less, and not the ones that check the same in another way', async () => {
    const file = 'tests/orders/blotter.test.ts';
    const suite = (...tests: string[]) =>
      ["import { expect, it } from 'vitest';", "import { expectFilled } from '@desk/testing';", ...tests].join('\n');
    const price = 'expect(order.price).toBe(100);';
    const side = "expect(order.side).toBe('buy');";
    const sections = await compare(
      {
        'package.json': VITEST_PACKAGE,
        'vitest.config.ts': CONFIG,
        [file]: suite(
          `it('loses a check', () => { ${price} ${side} });`,
          `it('returns early', () => { ${price} });`,
          `it('merges its checks', () => { ${price} ${side} });`,
          `it('calls a helper of a package', () => { ${price} });`,
          `it('may check in what it calls', () => { ${price} });`,
        ),
      },
      {
        [file]: suite(
          `it('loses a check', () => { ${price} });`,
          `it('returns early', () => { return; ${price} });`,
          "it('merges its checks', () => { expect(order).toEqual({ price: 100, side: 'buy' }); });",
          "it('calls a helper of a package', () => { expectFilled(order); });",
          "it('may check in what it calls', () => { place(order); });",
        ),
      },
      [file],
    );
    expect(sections.weakenedAssertions).toEqual([
      { name: 'loses a check', file, line: 3, weak: 0, specificFrom: 2, specificTo: 1 },
    ]);
    // An assertion after a return can't fail, so the test is listed for that rather than as weakened too.
    expect(sections.ineffectiveAssertions).toEqual([{ name: 'returns early', file, line: 4, count: 1 }]);
    expect(sections.fewerAssertions).toEqual([{ name: 'merges its checks', file, line: 5, from: 2, to: 1 }]);
    expect(sections.assertsNothing).toEqual([]);
  });

  it('reports an increased shared wait once at its hook, independent of new tests', async () => {
    const file = 'tests/orders.test.ts';
    const code = (ms: number) =>
      `import { beforeAll, it } from 'vitest';\nbeforeAll(async()=>{await new Promise(resolve=>setTimeout(resolve,${ms}));});\nit('matches the bid',()=>{});\nit('matches the ask',()=>{});`;
    const files = { 'package.json': VITEST_PACKAGE, 'vitest.config.ts': CONFIG, [file]: code(50) };
    const [base, head] = await scans(files, { [file]: code(500) });
    const sections = sectionsOf(base, head, [file]);
    expect(sections.fixedWaits).toEqual([
      { file, line: 2, name: 'beforeAll', perTestMs: 0, sharedHookMs: 500, hasNonLiteral: false },
    ]);
    expect(
      buildSarif(base, head, sections, '0.21.0').runs[0].results.filter((r) => r.ruleId.endsWith('fixed-wait')),
    ).toHaveLength(1);
    expect(
      (await compare(files, { [file]: code(50) + "\nit('matches a limit order',()=>{});" }, [file])).fixedWaits,
    ).toEqual([]);
    const ignored = 'tests/fixtures/quotes.test.ts';
    expect((await compare(files, { [ignored]: code(500) }, [ignored])).fixedWaits).toEqual([]);
    const [diff] = diffRevisions(base, head);
    expect(sharedIncreases({ ...diff, sharedHookWaits: [] }, base, head)).toEqual([]);
    const both = code(500) + '\nbeforeAll(()=>{});';
    const [multiBase, multiHead] = await scans(files, { [file]: both });
    const legacy = { ...diffRevisions(multiBase, multiHead)[0] };
    Reflect.deleteProperty(legacy, 'sharedHookWaits');
    expect(sharedIncreases(legacy, multiBase, multiHead)).toMatchObject([{ fullName: 'Shared hooks' }]);
  });
  it('reports added and increased fixed waits (literal and dynamic)', async () => {
    const file = 'tests/orders/waits.test.ts';
    const before = [
      "import { expect, it } from 'vitest';",
      "import { setTimeout as delay } from 'node:timers/promises';",
      "it('waits briefly before fill', async () => { await delay(100); expect(order.price).toBe(100); });",
      "it('waits dynamically on retry', async () => { await delay(100); expect(order.qty).toBe(10); });",
    ].join('\n');
    const after = [
      "import { expect, it } from 'vitest';",
      "import { setTimeout as delay } from 'node:timers/promises';",
      "it('waits briefly before fill', async () => { await delay(400); expect(order.price).toBe(100); });",
      "it('waits dynamically on retry', async () => { await delay(backoffMs); expect(order.qty).toBe(10); });",
      "it('adds a fixed sleep', async () => { await delay(250); expect(order.status).toBe('open'); });",
      "it('adds a dynamic sleep', async () => { await delay(backoffMs); expect(order.status).toBe('open'); });",
    ].join('\n');
    const sections = await compare(
      { 'package.json': VITEST_PACKAGE, 'vitest.config.ts': CONFIG, [file]: before },
      { [file]: after },
      [file],
    );
    expect(sections.fixedWaits).toEqual([
      { name: 'waits briefly before fill', file, line: 3, perTestMs: 400, hasNonLiteral: false },
      { name: 'waits dynamically on retry', file, line: 4, perTestMs: 0, hasNonLiteral: true },
      { name: 'adds a fixed sleep', file, line: 5, perTestMs: 250, hasNonLiteral: false },
      { name: 'adds a dynamic sleep', file, line: 6, perTestMs: 0, hasNonLiteral: true },
    ]);
  });

  it('reports active tests now expected to fail as turned off, always or under a condition', async () => {
    const file = 'e2e/margin.spec.ts';
    const margin = (first: string, second: string) =>
      [
        "import { expect, test } from '@playwright/test';",
        `test('settles an intraday margin call', async () => { ${first}expect(call.settled).toBe(true); });`,
        `test('shows the margin ratio', async ({ browserName }) => { ${second}expect(ratio).toBe(2); });`,
        "test('waits for the clearing house', async () => { test.fail(); expect(cleared).toBe(true); });",
        '',
      ].join('\n');
    const sections = await compare(
      {
        'package.json': JSON.stringify({ devDependencies: { '@playwright/test': '1.63.0' } }),
        'playwright.config.ts': "export default { testDir: 'e2e' };\n",
        [file]: margin('', ''),
      },
      { [file]: margin('test.fail(); ', "test.fail(browserName === 'webkit', 'No ratio in WebKit'); ") },
      [file],
    );
    expect(sections.turnedOff).toEqual([
      {
        state: 'expectedToFail',
        condition: null,
        reason: null,
        was: null,
        tests: [{ name: 'settles an intraday margin call', file, line: 2, count: 1 }],
      },
      {
        state: 'expectedToFail',
        condition: "browserName === 'webkit'",
        reason: 'No ratio in WebKit',
        was: null,
        tests: [{ name: 'shows the margin ratio', file, line: 3, count: 1 }],
      },
    ]);
  });

  it("reports added and changed tests with assertions that can't fail, still counted as weakened when they check less", async () => {
    const file = 'tests/orders/fills.test.ts';
    const suite = (...tests: string[]) => ["import { expect, it } from 'vitest';", ...tests].join('\n');
    const price = 'expect(order.price).toBe(100);';
    const [base, head] = await scans(
      {
        'package.json': VITEST_PACKAGE,
        'vitest.config.ts': CONFIG,
        [file]: suite(
          `it('returns early', () => { ${price} });`,
          `it('gains a dead check', () => { ${price} });`,
          `it('returns early and passes always', () => { ${price} });`,
        ),
      },
      {
        [file]: suite(
          `it('returns early', () => { return; ${price} });`,
          `it('gains a dead check', () => { ${price} return; expect(order.side).toBe('buy'); });`,
          `it('returns early and passes always', () => { expect(1).toBe(1); return; ${price} });`,
          `it('swallows a failed check', () => { try { ${price} } catch {} });`,
        ),
      },
    );
    const { sections, weakened } = compareRevisions(base, head, [file]);
    expect(sections.ineffectiveAssertions).toEqual([
      { name: 'returns early', file, line: 2, count: 1 },
      { name: 'gains a dead check', file, line: 3, count: 1 },
      { name: 'returns early and passes always', file, line: 4, count: 1 },
      { name: 'swallows a failed check', file, line: 5, count: 1 },
    ]);
    expect(sections.weakenedAssertions).toEqual([]);
    // The two that check less without being vacuous, which 0.10.0 listed as weakened.
    expect(weakened).toBe(2);
  });

  it("reports a file that won't run once, in the change that adds it", async () => {
    const tests = "import { expect, it } from 'vitest';\nit('quotes a spread', () => { expect(1).toBe(1); });\n";
    const base = { 'package.json': VITEST_PACKAGE, 'vitest.config.ts': CONFIG, 'src/spread.spec.ts': tests };
    expect((await compare(base, { 'src/fees.spec.ts': tests }, [])).wontRun).toEqual([
      { file: 'src/fees.spec.ts', tests: 1, change: 'new', config: 'vitest.config.ts' },
    ]);
  });

  it('reports a fixed wait in a test whose earlier record has no count of them', async () => {
    const file = 'tests/orders/waits.test.ts';
    const suite = (wait: string) =>
      [
        "import { expect, it } from 'vitest';",
        "import { setTimeout as delay } from 'node:timers/promises';",
        `it('submits an order', async () => { ${wait}expect(order.price).toBe(100); });`,
      ].join('\n');
    const [base, head] = await scans(
      { 'package.json': VITEST_PACKAGE, 'vitest.config.ts': CONFIG, [file]: suite('') },
      { [file]: suite('await delay(5000); ') },
    );
    const waits = [{ name: 'submits an order', file, line: 3, perTestMs: 5000, hasNonLiteral: false }];
    expect(sectionsOf(base, head, [file]).fixedWaits).toEqual(waits);
    for (const test of base.inventories.vitest?.tests ?? []) test.fixedWaits = null;
    expect(sectionsOf(base, head, [file]).fixedWaits).toEqual(waits);
  });

  it("doesn't call tests removed when a config stops collecting them in an example folder, unlike tests taken out", async () => {
    const tests = "import { expect, it } from 'vitest';\nit('quotes a spread', () => { expect(1).toBe(1); });\n";
    const sections = await compare(
      {
        'package.json': VITEST_PACKAGE,
        'vitest.config.ts': "export default { test: { include: ['examples/**/*.test.ts'] } };\n",
        'examples/maker/spread.test.ts': tests,
        'examples/taker/spread.test.ts': tests,
        'examples/taker/fees.test.ts': tests,
      },
      {
        'vitest.config.ts': "export default { test: { include: ['examples/taker/*.test.ts'] } };\n",
        'examples/taker/fees.test.ts': 'export {};\n',
      },
      [],
    );
    expect(sections.wontRun).toEqual([]);
    expect(sections.removed).toEqual([{ name: 'quotes a spread', file: 'examples/taker/fees.test.ts', line: 2 }]);
  });

  it('does not falsely report no assertions left when inline assertions are extracted into an unlisted helper', async () => {
    const file = 'tests/orders/limit-order.test.ts';
    const sections = await compare(
      {
        'package.json': VITEST_PACKAGE,
        'vitest.config.ts': CONFIG,
        [file]:
          "import { expect, it } from 'vitest';\nit('rejects a zero quantity', () => {\n  expect(order.rejected).toBe(true);\n});\n",
      },
      {
        [file]:
          "import { it } from 'vitest';\nit('rejects a zero quantity', () => {\n  assertOrderRejected(order);\n});\n",
      },
      [file],
    );
    expect(sections.assertsNothing).toEqual([]);
    expect(sections.fewerAssertions).toEqual([]);
    expect(isQuiet(sections)).toBe(true);
  });

  it('is quiet when no test changed', async () => {
    const files = {
      'package.json': VITEST_PACKAGE,
      'vitest.config.ts': CONFIG,
      'tests/pnl/fees.test.ts': FEES_TEST('    expect(1).toBe(1);'),
    };
    expect(isQuiet(await compare(files, {}, []))).toBe(true);
  });
});
