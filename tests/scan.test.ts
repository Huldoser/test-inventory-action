import { describe, expect, it } from 'vitest';
import { discover } from '../src/discover.ts';
import { literalPattern, scanRevision, type RevisionScan } from '../src/scan.ts';
import { folder, write } from './project.ts';

describe("a revision's scan", () => {
  it("lists each file's tests once, under the runner whose config places it", async () => {
    const root = folder();
    const watchlist = "describe('watchlist', () => {\n  it('adds a symbol', () => {});\n});\n";
    write(root, {
      'package.json': JSON.stringify({ devDependencies: { jest: '30.2.0', cypress: '15.6.0', mocha: '11.7.0' } }),
      'jest.config.js': "module.exports = { testMatch: ['**/unit/**/*.test.js'] };\n",
      'cypress.config.js': "module.exports = { e2e: { specPattern: 'cypress/e2e/**/*.cy.js' } };\n",
      'cypress/e2e/watchlist.cy.js': watchlist,
      'unit/fees.test.js': "describe('fees', () => {\n  it('charges the minimum commission', () => {});\n});\n",
      'tests/notes.test.js': '// describe the fee tiers here once the broker confirms them\n',
    });
    const scan = await scanRevision(root, discover(root), AbortSignal.timeout(60_000));
    const owned = Object.fromEntries(
      Object.entries(scan.inventories).map(([framework, inventory]) => [
        framework,
        inventory.tests.map((test) => test.relativeFilePath),
      ]),
    );
    expect(owned).toEqual({ cypress: ['cypress/e2e/watchlist.cy.js'], jest: ['unit/fees.test.js'], mocha: [] });
  });
});

describe('a revision with a file two runners read', () => {
  it("gives the file to the runner that refuses it over one that reads it as another framework's", async () => {
    const root = folder();
    write(root, {
      'package.json': JSON.stringify({ devDependencies: { vitest: '5.0.5', '@playwright/test': '1.63.0' } }),
      'vitest.config.ts': "export default { test: { include: ['**/*.spec.ts'] } };\n",
      'playwright.config.ts': "export default { testDir: 'tests' };\n",
      // A Playwright test extended with fixtures reads as a Vitest `test.extend` too, so Vitest counts its tests.
      'e2e/checkout.spec.ts': [
        "import { test as base } from '@playwright/test';",
        'const test = base.extend<{ plan: string }>({ plan: async ({}, use) => use("premium") });',
        "test('pays for a watchlist upgrade', async ({ plan }) => {});",
        '',
      ].join('\n'),
    });
    const scan = await scanRevision(root, discover(root), AbortSignal.timeout(60_000));
    expect(scan.inventories.playwright?.tests.map((test) => test.fullName)).toEqual(['pays for a watchlist upgrade']);
    expect(scan.inventories.vitest?.tests).toEqual([]);
    expect(scan.inventories.vitest?.files).toEqual([]);
    expect(scan.inventories.vitest?.diagnostics).toEqual([]);
  });

  it('gives a file to a configless runner that runs it over a configured runner that refuses it, and reconciles summaries', async () => {
    const root = folder();
    write(root, {
      'package.json': JSON.stringify({
        devDependencies: { vitest: '5.0.5', '@playwright/test': '1.63.0' },
        scripts: { 'test:node': 'node --test scripts/*.mjs' },
      }),
      'vitest.config.ts': "export default { test: { include: ['tests/unit/**/*.test.ts'] } };\n",
      'playwright.config.ts': "export default { testDir: 'e2e' };\n",
      'scripts/reconcile-ledger.mjs': [
        "import { describe, it } from 'node:test';",
        "describe('ledger reconciliation', () => {",
        "  it('balances settlement entries', () => {});",
        '});',
        '',
      ].join('\n'),
      'e2e/order-ticket.spec.ts': [
        "import { test } from '@playwright/test';",
        "test('submits a bracket order', { tag: ['@orders', '@margin'], annotation: [{ type: 'desk', description: 'equities' }, { type: 'tier', description: 'critical' }] }, async () => {});",
        "test('amends a bracket order', { tag: ['@orders'], annotation: { type: 'desk', description: 'options' } }, async () => {});",
        '',
      ].join('\n'),
    });
    const scan = await scanRevision(root, discover(root), AbortSignal.timeout(60_000));
    expect(scan.inventories.node?.tests.map((test) => test.fullName)).toEqual([
      'ledger reconciliation > balances settlement entries',
    ]);
    expect(scan.inventories.playwright?.summary.tagCounts).toEqual({ '@margin': 1, '@orders': 2 });
    expect(scan.inventories.playwright?.summary.annotationCounts).toEqual({ desk: 2, tier: 1 });
    expect(scan.inventories.vitest?.tests).toEqual([]);
    expect(scan.inventories.vitest?.configs).toEqual([]);
    expect(scan.inventories.vitest?.summary.testCount).toBe(0);
  });

  it('scans nothing in a revision without possible test files', async () => {
    const root = folder();
    write(root, {
      'package.json': JSON.stringify({ devDependencies: { vitest: '5.0.5' } }),
      'src/fees.ts': 'export const fee = 1;\n',
    });
    const scan = await scanRevision(root, discover(root), AbortSignal.timeout(60_000));
    expect(scan).toEqual({ root, inventories: {}, statuses: new Map() });
  });
});

describe('a revision scanned by what its configs collect first', () => {
  const FEES = "describe('fees', () => {\n  it('charges the minimum commission', () => {});\n});\n";
  const VITEST = "import { it } from 'vitest';\nit('quotes a spread', () => {});\n";
  const scanOf = async (files: Record<string, string>, ignore?: string[]) => {
    const root = folder();
    write(root, files);
    return scanRevision(root, discover(root, [], ignore), AbortSignal.timeout(60_000), undefined, undefined, ignore);
  };
  const testsOf = ({ inventories }: RevisionScan) =>
    Object.fromEntries(
      Object.entries(inventories).map(([framework, inventory]) => [
        framework,
        inventory.tests.map((test) => test.relativeFilePath),
      ]),
    );

  it('reads tests in example folders and under unusual names that a config collects, and not those none does', async () => {
    const scan = await scanOf({
      'package.json': JSON.stringify({ devDependencies: { vitest: '5.0.5' } }),
      'vitest.config.ts': "export default { test: { include: ['examples/maker/*.ts', 'src/**/*.check.ts'] } };\n",
      'examples/maker/spread.test.ts': VITEST,
      'examples/taker/spread.test.ts': VITEST,
      'src/pricing/spread.check.ts': VITEST,
    });
    expect(testsOf(scan)).toEqual({ vitest: ['examples/maker/spread.test.ts', 'src/pricing/spread.check.ts'] });
    expect(scan.statuses).toEqual(new Map());
  });

  it("doesn't call a file with shared cases that a collected test imports not run", async () => {
    const scan = await scanOf({
      'package.json': JSON.stringify({ devDependencies: { vitest: '5.0.5', '@playwright/test': '1.63.0' } }),
      'vitest.config.ts': "export default { test: { include: ['tests/**/*.test.ts'] } };\n",
      'playwright.config.ts': "export default { testDir: 'e2e' };\n",
      'tests/orders.test.ts': `import './shared/order-cases.ts';\n${VITEST}`,
      'tests/shared/order-cases.ts': VITEST,
      'tests/shared/unused-cases.ts': VITEST,
    });
    expect(testsOf(scan).vitest).toEqual([
      'tests/orders.test.ts',
      'tests/shared/order-cases.ts',
      'tests/shared/unused-cases.ts',
    ]);
    expect(scan.statuses).toEqual(new Map([['tests/shared/unused-cases.ts', 'wont-run']]));
  });

  it("reports a file no config collects although another file's import shows a runner that would read it", async () => {
    const files = {
      'package.json': JSON.stringify({ devDependencies: { vitest: '5.0.5' } }),
      'vitest.config.ts': "export default { test: { globals: true, include: ['tests/**/*.test.ts'] } };\n",
      'tests/fees.test.ts': FEES,
      'packages/pricing/fees.test.ts': FEES,
      'scripts/settle.test.ts': "import { it } from 'bun:test';\nit('settles a trade', () => {});\n",
      'scripts/reconcile.test.mjs': "import { it } from 'node:test';\nit('reconciles a ledger', () => {});\n",
    };
    const scan = await scanOf(files);
    expect(testsOf(scan)).toEqual({
      bun: ['scripts/settle.test.ts'],
      node: ['scripts/reconcile.test.mjs'],
      vitest: ['packages/pricing/fees.test.ts', 'tests/fees.test.ts'],
    });
    expect(scan.statuses).toEqual(new Map([['packages/pricing/fees.test.ts', 'wont-run']]));
    // A script that runs Bun shows that it may run the file.
    const scripts = { settle: 'bun test' };
    const withScript = await scanOf({
      ...files,
      'package.json': JSON.stringify({ scripts, devDependencies: { vitest: '5.0.5' } }),
    });
    expect(withScript.statuses.get('packages/pricing/fees.test.ts')).toBe('runner-without-config');
  });

  it('gives the files a Vitest config collects to Vitest, although Bun has a bunfig.toml and could read them', async () => {
    const scan = await scanOf({
      'package.json': JSON.stringify({
        scripts: { test: 'vitest run', 'test:bun': 'bun test runtime' },
        devDependencies: { vitest: '5.0.5' },
      }),
      'bunfig.toml': '[test]\ncoverage = true\n',
      'vitest.config.ts': "export default { test: { globals: true, include: ['src/**/*.test.ts'] } };\n",
      'src/fees.test.ts': FEES,
      'runtime/fees.test.ts': FEES,
    });
    expect(testsOf(scan)).toEqual({ bun: ['runtime/fees.test.ts'], vitest: ['src/fees.test.ts'] });
    expect([...scan.statuses.values()]).not.toContain('wont-run');
  });

  it('reads a repository whose tests only import node:test', async () => {
    const scan = await scanOf({
      'package.json': '{}',
      'test/ledger.js': "import { it } from 'node:test';\nit('reconciles a ledger', () => {});\n",
    });
    expect(testsOf(scan)).toEqual({ node: ['test/ledger.js'] });
    expect(scan.statuses).toEqual(new Map());
  });

  it("doesn't report a file as not run when it can't tell which files a config runs", async () => {
    const scan = await scanOf({
      'package.json': JSON.stringify({ devDependencies: { vitest: '5.0.5', jest: '30.2.0' } }),
      'vitest.config.ts':
        "import { filesOf } from '@desk/presets';\nexport default { test: { include: filesOf('pricing') } };\n",
      'packages/pricing/spread.test.ts': VITEST,
    });
    expect(testsOf(scan).vitest).toEqual(['packages/pricing/spread.test.ts']);
    expect(scan.statuses.get('packages/pricing/spread.test.ts')).not.toBe('wont-run');
  });

  it('leaves out ignored files, collected or not', async () => {
    const files = {
      'package.json': JSON.stringify({ devDependencies: { vitest: '5.0.5' } }),
      'vitest.config.ts': "export default { test: { include: ['tests/**/*.test.ts'] } };\n",
      'tests/spread.test.ts': VITEST,
      'tests/legacy/spread.test.ts': VITEST,
      'manual/spread.test.ts': VITEST,
    };
    expect((await scanOf(files)).statuses).toEqual(new Map([['manual/spread.test.ts', 'wont-run']]));
    const scan = await scanOf(files, ['tests/legacy', 'manual/']);
    expect(testsOf(scan)).toEqual({ vitest: ['tests/spread.test.ts'] });
    expect(scan.statuses).toEqual(new Map());
  });
});

describe('a revision whose file names hold glob characters', () => {
  it('scans test files in route groups and dynamic segments', async () => {
    const root = folder();
    write(root, {
      'package.json': JSON.stringify({ devDependencies: { vitest: '5.0.5' } }),
      'app/(desk)/watchlist.test.ts':
        "import { test } from 'vitest';\ntest('adds a symbol to the watchlist', () => {});\n",
      'app/orders/[orderId]/fill.test.ts': "import { test } from 'vitest';\ntest('fills a limit order', () => {});\n",
    });
    const scan = await scanRevision(root, discover(root), AbortSignal.timeout(60_000));
    expect(scan.inventories.vitest?.tests.map((test) => [test.relativeFilePath, test.fullName])).toEqual([
      ['app/(desk)/watchlist.test.ts', 'adds a symbol to the watchlist'],
      ['app/orders/[orderId]/fill.test.ts', 'fills a limit order'],
    ]);
  });

  it('writes each glob character, a backslash too, as a class that matches only itself on every system', () => {
    expect(literalPattern('app/(desk)/orders/[orderId]/{fx}*?!+@ \\fill.test.ts')).toBe(
      'app/[(]desk[)]/orders/[[]orderId[]]/[{]fx[}][*][?][!][+][@] [\\\\]fill.test.ts',
    );
  });
});
