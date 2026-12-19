import { describe, expect, it } from 'vitest';
import { discover } from '../src/discover.ts';
import { literalPattern, scanRevision } from '../src/scan.ts';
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
