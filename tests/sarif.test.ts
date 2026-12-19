import { describe, expect, it } from 'vitest';
import { discover } from '../src/discover.ts';
import { buildSarif } from '../src/sarif.ts';
import { scanRevision, type RevisionScan } from '../src/scan.ts';
import { compareRevisions, sectionsOf } from '../src/sections.ts';
import { folder, VITEST_PACKAGE, write } from './project.ts';

describe('buildSarif', () => {
  it('combines diff findings across runners, handles added/removed runners, and includes wont-run files', async () => {
    const baseRoot = folder();
    write(baseRoot, {
      'package.json': JSON.stringify({ devDependencies: { vitest: '5.0.5', jest: '30.2.0' } }),
      'vitest.config.ts': "export default { test: { include: ['tests/vitest/**/*.test.ts'] } };\n",
      'jest.config.js': "module.exports = { testMatch: ['**/tests/jest/**/*.test.js'] };\n",
      'tests/vitest/orders.test.ts':
        "import { expect, it } from 'vitest';\nit('prices limit order', () => { expect(price).toBe(100); });\n",
      'tests/jest/fees.test.js':
        "describe('fees', () => {\n  it('calculates fee', () => { expect(fee).toBe(1); });\n});\n",
    });
    const headRoot = folder();
    write(headRoot, {
      'package.json': JSON.stringify({ devDependencies: { vitest: '5.0.5', mocha: '11.7.0' } }),
      'vitest.config.ts': "export default { test: { include: ['tests/vitest/**/*.test.ts'] } };\n",
      '.mocharc.json': JSON.stringify({ spec: 'tests/mocha/**/*.spec.js' }),
      'tests/vitest/orders.test.ts':
        "import { expect, it } from 'vitest';\nit.only('prices limit order', () => { expect(price).toBeDefined(); });\n",
      'tests/mocha/alerts.spec.js': "it('sends alert', () => {});\n",
      'tests/vitest/uncollected.spec.ts':
        "import { expect, it } from 'vitest';\nit('uncollected', () => { expect(1).toBe(1); });\n",
    });

    const signal = AbortSignal.timeout(60_000);
    const base = await scanRevision(baseRoot, discover(baseRoot), signal);
    const head = await scanRevision(headRoot, discover(headRoot), signal);
    const sections = sectionsOf(base, head, []);
    sections.wontRun.push({
      file: 'tests/vitest/stopped.test.ts',
      tests: 2,
      change: 'stopped',
      config: 'vitest.config.ts',
    });

    const log = buildSarif(base, head, sections, '0.15.0');
    expect(log.version).toBe('2.1.0');
    expect(log.runs[0].tool.driver.version).toBe('0.15.0');
    const ruleIds = log.runs[0].results.map((result) => result.ruleId);
    expect(ruleIds).toContain('test-inventory/diff-newly-focused');
    expect(ruleIds).toContain('test-inventory/diff-assertions-weakened');
    expect(ruleIds).toContain('test-inventory/diff-removed-test');
    expect(ruleIds).toContain('test-inventory/diff-added-empty-test');
    expect(ruleIds).toContain('test-inventory/file-not-run');
    expect(
      log.runs[0].results
        .filter((result) => result.ruleId === 'test-inventory/file-not-run')
        .map((r) => r.message.text),
    ).toEqual([
      'New test file (1 test) is not collected by any runner configuration: tests/vitest/uncollected.spec.ts',
      'Previously collected test file (2 tests) is not collected by any runner configuration: tests/vitest/stopped.test.ts',
    ]);
  });

  it('reuses single-pass diffs and omits fixture files, rewritten removals, wont-run test rules and helper extractions', async () => {
    const config = "export default { test: { include: ['tests/**/*.test.ts'] } };\n";
    const baseRoot = folder();
    write(baseRoot, {
      'package.json': VITEST_PACKAGE,
      'vitest.config.ts': config,
      'tests/strategies/crossover.test.ts':
        "import { expect, it } from 'vitest';\nit('buys on golden cross', () => { expect(signal).toBe('buy'); });\n",
      'tests/orders/helper-refactor.test.ts':
        "import { expect, it } from 'vitest';\nit('rejects zero quantity', () => { expect(rejected).toBe(true); });\n",
      'tests/fixtures/sample-order.test.ts':
        "import { expect, it } from 'vitest';\nit('replays fixture order', () => { expect(fill).toBe(100); });\n",
    });
    const headRoot = folder();
    write(headRoot, {
      'package.json': VITEST_PACKAGE,
      'vitest.config.ts': config,
      'tests/strategies/crossover.test.ts':
        "import { expect, it } from 'vitest';\nit('enters long position on EMA crossover', () => { expect(enterLong()).toBe(true); });\n",
      'tests/orders/helper-refactor.test.ts':
        "import { it } from 'vitest';\nit('rejects zero quantity', () => { assertOrderRejected(order); });\n",
      'tests/fixtures/sample-order.test.ts':
        "import { it } from 'vitest';\nit.skip('replays fixture order', () => {});\nit('adds empty fixture stub', () => {});\n",
      'tests/uncollected/orphan.spec.ts':
        "import { it } from 'vitest';\nit.only('orphan empty focused test', () => {});\n",
    });
    const signal = AbortSignal.timeout(60_000);
    const base = await scanRevision(baseRoot, discover(baseRoot), signal);
    const head = await scanRevision(headRoot, discover(headRoot), signal);
    const { sections, diffs } = compareRevisions(base, head, []);
    const log = buildSarif(base, head, sections, '0.18.0', diffs);
    expect(log.runs[0].results.map((result) => result.ruleId)).toEqual(['test-inventory/file-not-run']);
  });

  it('produces an empty valid SARIF 2.1.0 log when no runners are discovered', () => {
    const empty: RevisionScan = { root: folder(), inventories: {}, statuses: new Map() };
    const sections = sectionsOf(empty, empty, []);
    const log = buildSarif(empty, empty, sections, '0.15.0');
    expect(log.version).toBe('2.1.0');
    expect(log.runs[0].results).toEqual([]);
    expect(log.runs[0].tool.driver.rules.map((rule) => rule.id)).toEqual(['test-inventory/file-not-run']);
  });

  it('scans with Vitest package constant helper smoke check', async () => {
    const root = folder();
    write(root, { 'package.json': VITEST_PACKAGE });
    const scan = await scanRevision(root, discover(root), AbortSignal.timeout(60_000), ['assertOrderFilled']);
    expect(scan.inventories).toEqual({});
  });
});
