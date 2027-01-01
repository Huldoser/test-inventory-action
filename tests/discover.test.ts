import { symlinkSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { discover, ignoreMatcher } from '../src/discover.ts';
import { folder, write } from './project.ts';

describe('the runners and possible test files of a repository', () => {
  it('finds runners by package.json, config and import, and test files by path or runner import', () => {
    const root = folder();
    write(root, {
      'package.json': JSON.stringify({
        dependencies: { zod: '4.1.12' },
        devDependencies: { vitest: '5.0.5' },
        peerDependencies: { '@wdio/cli': '9.20.0' },
      }),
      'apps/admin/package.json': '{ "devDependencies": ',
      'apps/web/.mocharc.yml': 'spec: test/**/*.spec.js\n',
      'apps/web/playwright.config.ts': 'export default {};\n',
      'src/fees.ts': 'export const commission = (quantity: number) => Math.max(quantity * 0.005, 1);\n',
      'src/fees.unit.ts': "import { test } from 'node:test';\ntest('charges the minimum commission', () => {});\n",
      'scripts/replay.ts': "import { describe } from 'bun:test';\ndescribe('replay', () => {});\n",
      'tests/fees.test.ts': "it('charges per share above the minimum', () => {});\n",
      'tests/helpers/market-hours.ts': 'export const isMarketClosed = () => false;\n',
      'node_modules/vitest/index.test.js': "it('is not the project', () => {});\n",
      'dist/fees.test.js': "it('is built output', () => {});\n",
    });
    symlinkSync(path.join(root, 'tests/fees.test.ts'), path.join(root, 'tests/fees-link.test.ts'));
    expect(discover(root)).toEqual({
      runners: ['bun', 'mocha', 'node', 'playwright', 'vitest', 'webdriverio'],
      importedOnly: ['bun', 'node'],
      files: ['scripts/replay.ts', 'src/fees.unit.ts', 'tests/fees.test.ts'],
    });
  });

  it("doesn't take a runner from an example that imports it, or a test or source file named after it", () => {
    const root = folder();
    write(root, {
      'package.json': JSON.stringify({ devDependencies: { mocha: '11.7.0' } }),
      'test/jest_results.spec.js':
        "describe('Jest results import', () => {\n  it('reads a failed fill', () => {});\n});\n",
      'docs/examples/cypress_watchlist.cy.js': "describe('watchlist', () => {\n  it('adds a symbol', () => {});\n});\n",
      'src/orders.test.ts': "// import {test} from 'node:test';\n/* require('bun:test') */",
      'src/importers/jasmine.js': 'export function importJasmineResults(report) {\n  return report.suites;\n}\n',
      'docs/examples/place-order.ts':
        "import { test } from '@playwright/test';\ntest('places a limit order', async () => {});\n",
    });
    expect(discover(root).runners).toEqual(['mocha']);
  });

  it.each([
    ['vitest.config.e2e.ts', 'vitest'],
    ['vitest.workspace.ts', 'vitest'],
    ['playwright-ct.config.ts', 'playwright'],
    ['jest.config.base.cjs', 'jest'],
    ['wdio.local.conf.ts', 'webdriverio'],
    ['cypress.json', 'cypress'],
    ['.mocharc.jsonc', 'mocha'],
    ['jasmine.json', 'jasmine'],
    ['spec/support/jasmine.mjs', 'jasmine'],
    ['node.config.json', 'node'],
  ])('takes %s for a %s config', (name, runner) => {
    const root = folder();
    write(root, { [name]: 'export default {};\n' });
    expect(discover(root).runners).toEqual([runner]);
  });

  it('delegates manifest keys, scripts and bunfig.toml discovery to core discoverRunners()', () => {
    const root = folder();
    write(root, {
      'package.json': JSON.stringify({
        jest: { testEnvironment: 'node' },
        scripts: { 'test:node': 'node --test', 'test:bun': 'bun test' },
      }),
      'bunfig.toml': '[test]\nroot = "tests"\n',
      'tests/orders.test.js': "test('fills a market order', () => {});\n",
    });
    expect(discover(root).runners).toEqual(['bun', 'jest', 'node']);
  });

  it('discovers files importing configured test-packages outside test folders and skips framework build directories', () => {
    const root = folder();
    write(root, {
      'package.json': JSON.stringify({ devDependencies: { vitest: '5.0.5' } }),
      'packages/orders/verify-fill.ts':
        "import { it } from '@trading/test-kit';\nit('verifies partial fill settlement', () => {});\n",
      'packages/orders/quote-math.ts': "import { Decimal } from 'decimal.js';\nexport const tick = new Decimal(1);\n",
      '.next/server/orders.test.js': "it('ignores Next build output', () => {});\n",
      '.nuxt/orders.test.js': "it('ignores Nuxt build output', () => {});\n",
      '.svelte-kit/output/orders.test.js': "it('ignores SvelteKit build output', () => {});\n",
      '.turbo/cache/orders.test.js': "it('ignores Turborepo cache', () => {});\n",
      'out/orders.test.js': "it('ignores static export output', () => {});\n",
    });
    expect(discover(root).files).toEqual([]);
    expect(discover(root, ['@trading/test-kit']).files).toEqual(['packages/orders/verify-fill.ts']);
  });

  it('leaves out test files in example, fixture, template, mock and benchmark folders, unless it starts in one', () => {
    const root = folder();
    const test = "it('routes an order', () => {});\n";
    write(root, {
      'package.json': JSON.stringify({ devDependencies: { mocha: '11.7.0' } }),
      'test/route.test.js': test,
      'examples/router/test/route.test.js': test,
      'fixtures/fills/market.test.js': test,
      '__fixtures__/quotes/book.test.js': test,
      'packages/desk/templates/strategy/entry.test.js': test,
      '__mocks__/gateway.test.js': test,
      'benchmarks/matching.test.js': test,
    });
    expect(discover(root).files).toEqual(['test/route.test.js']);
    expect(discover(path.join(root, 'examples/router')).files).toEqual(['test/route.test.js']);
  });

  it('leaves out what the ignore globs name, runners included', () => {
    const root = folder();
    const test = "it('routes an order', () => {});\n";
    write(root, {
      'package.json': JSON.stringify({ devDependencies: { vitest: '5.0.5' } }),
      'packages/legacy/playwright.config.ts': 'export default {};\n',
      'packages/legacy/orders.test.ts': test,
      'packages/orders/orders.test.ts': test,
      'packages/orders/orders.manual.spec.ts': test,
      'packages/orders/.sandbox/orders.manual.spec.ts': test,
    });
    expect(discover(root, [], ['./packages/legacy/', '**/*.manual.spec.ts'])).toEqual({
      runners: ['vitest'],
      importedOnly: [],
      files: ['packages/orders/orders.test.ts'],
    });
  });

  it.each([
    ['packages/legacy', 'packages/legacy/tests/a.test.ts', true],
    ['packages/legacy/**', 'packages/legacy', true],
    ['packages/legacy', 'packages/legacy-orders/a.test.ts', false],
    ['**/*.spec.ts', 'e2e/.auth/login.spec.ts', true],
    ['.github/**', '.github/workflows/ci.yml', true],
    ['{.github,docs}/**', '.github/workflows/ci.yml', true],
    ['*.ts', 'tests/a.ts', false],
  ])('matches the ignore glob %s against %s: %s', (glob, file, matches) => {
    expect(ignoreMatcher([glob])(file)).toBe(matches);
    expect(ignoreMatcher()(file)).toBe(false);
  });
});
