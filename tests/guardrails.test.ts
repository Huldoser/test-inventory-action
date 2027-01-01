import { mkdirSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { discover } from '../src/discover.ts';
import { detectGuardrails, stripCodeComments, type GuardrailOptions } from '../src/guardrails.ts';
import { scanRevision } from '../src/scan.ts';
import { diffRevisions } from '../src/sections.ts';
import { folder, write } from './project.ts';

/** The guardrails a change to the base's files weakens, one line each: file, line, kind and reason. */
async function weakened(
  base: Record<string, string>,
  head: Record<string, string | null>,
  options?: GuardrailOptions,
): Promise<string[]> {
  const [baseRoot, headRoot] = [folder(), folder()];
  write(baseRoot, base);
  write(headRoot, base);
  write(headRoot, head);
  const [before, after] = await Promise.all(
    [baseRoot, headRoot].map((root) => scanRevision(root, discover(root), AbortSignal.timeout(60_000))),
  );
  return detectGuardrails(before, after, diffRevisions(before, after), options).map(
    ({ file, line, kind, reason }) => `${file}:${line} ${kind}: ${reason}`,
  );
}

const scripts = (entries: Record<string, string>) => `${JSON.stringify({ scripts: entries }, null, 2)}\n`;

it('compares visible enabled Bun line and function ratios, leaving LCOV-only settings alone', async () => {
  const change = async (from: string, to: string) => {
    const bun = (threshold: string) => `[test]\ncoverage = true\ncoverageThreshold = ${threshold}\n`;
    return weakened({ 'bunfig.toml': bun(from) }, { 'bunfig.toml': bun(to) });
  };
  expect(await change('0.9', '0.7')).toEqual([
    'bunfig.toml:3 coverage-lowered: Lowered the overall coverage threshold from 90% to 70%',
  ]);
  expect(
    await change(
      '{ functions = 0.9, lines = 0.7, statements = 1 }',
      '{ functions = 0.8, lines = 0.8, statements = 0 }',
    ),
  ).toHaveLength(1);
  for (const after of ['0.7\ncoverageReporter = ["lcov"]', '0.95', '2.0', '{lines = 0.7}'])
    expect(await change('0.9', after)).toEqual([]);
  const jest = (value: number) => `module.exports={coverageThreshold:{global:{lines:${value}}}}`;
  expect(await weakened({ 'jest.config.js': jest(-5) }, { 'jest.config.js': jest(-10) })).toEqual([
    expect.stringContaining('5 uncovered to 10 uncovered'),
  ]);
});

describe('comments in configs', () => {
  it('are removed from code, with strings and line breaks kept', () => {
    const code = [
      'const docs = "https://desk.example/a // b \\" /* c */";',
      "const glob = '**/*.ts'; // forbidOnly: true",
      '/* lines: 100,',
      '   branches: 100 */ const unit = `// ${desk}`;',
    ].join('\n');
    expect(stripCodeComments(code)).toBe(
      [
        'const docs = "https://desk.example/a // b \\" /* c */";',
        "const glob = '**/*.ts'; ",
        '',
        ' const unit = `// ${desk}`;',
      ].join('\n'),
    );
  });
});

describe('coverage thresholds', () => {
  const vitest = (thresholds: string) =>
    `import { defineConfig } from 'vitest/config';\nexport default defineConfig({\n  test: {\n    coverage: { ${thresholds} },\n  },\n});\n`;

  it.each([
    [
      'lowered, commented out and lowered for some files',
      vitest("thresholds: { lines: 95, branches: 90, 'src/risk/**': { lines: 100 } }"),
      vitest("thresholds: { lines: 80, /* branches: 90, */ 'src/risk/**': { lines: 99.5 } }"),
      [
        'vitest.config.ts:4 coverage-lowered: Lowered the lines coverage threshold from 95 to 80',
        'vitest.config.ts:4 coverage-lowered: Lowered the src/risk/**.lines coverage threshold from 100 to 99.5',
        'vitest.config.ts:4 coverage-lowered: Removed the branches coverage threshold of 90',
      ],
    ],
    [
      'spelled out from 100 for each',
      vitest('thresholds: { 100: true }'),
      vitest('thresholds: { lines: 90, functions: 100, branches: 100, statements: 100 }'),
      ['vitest.config.ts:4 coverage-lowered: Lowered the lines coverage threshold from 100 to 90'],
    ],
    [
      'removed with the coverage settings',
      vitest('thresholds: { lines: 95 }'),
      'export default {};\n',
      ['vitest.config.ts:1 coverage-lowered: Removed the lines coverage threshold of 95'],
    ],
    ['raised', vitest('thresholds: { lines: 80 }'), vitest('thresholds: { lines: 95 }'), []],
    ['read from a constant', vitest('thresholds: { lines: 95 }'), vitest('thresholds: { lines: MINIMUM }'), []],
    ['a constant before', vitest('thresholds: { lines: MINIMUM }'), vitest('thresholds: { lines: 10 }'), []],
    ['moved to a shorthand property', vitest('thresholds: { lines: 95 }'), vitest('thresholds'), []],
    ['spread from a preset', vitest('thresholds: { lines: 95 }'), vitest('thresholds: { ...desk }'), []],
    ['a count of uncovered lines', vitest('thresholds: { lines: 95 }'), vitest('thresholds: { lines: -10 }'), []],
    ['an unrelated setting', vitest('lines: 95'), vitest('lines: 10'), []],
  ])('%s', async (_, before, after, expected) => {
    expect(await weakened({ 'vitest.config.ts': before }, { 'vitest.config.ts': after })).toEqual(expected);
  });

  it('are still read quickly from a config made to be slow to read', async () => {
    const hostile = ['{a:'.repeat(60_000), '"\\\\'.repeat(60_000), '`${'.repeat(60_000), '/*'.repeat(60_000)];
    for (const text of hostile) {
      const head = `${vitest('thresholds: { lines: 80 }')}${text}`;
      expect(
        await weakened({ 'vitest.config.ts': vitest('thresholds: { lines: 95 }') }, { 'vitest.config.ts': head }),
      ).toEqual(['vitest.config.ts:4 coverage-lowered: Lowered the lines coverage threshold from 95 to 80']);
    }
  });

  it('are not read from the text of a template', async () => {
    const config = (lines: number) =>
      `const help = \`\n  thresholds: { lines: ${lines} }\n\`; export default { retries: 0 };\n`;
    expect(await weakened({ 'vitest.config.ts': config(95) }, { 'vitest.config.ts': config(80) })).toEqual([]);
  });

  it('are read from Jest, nyc and c8 settings, in package.json too', async () => {
    expect(
      await weakened(
        {
          'jest.config.js': 'module.exports = { coverageThreshold: { global: { functions: 85 } } };\n',
          '.nycrc': '{ "lines": 90 }\n',
          'packages/risk/.nycrc.yml': 'check-coverage: true\nlines: 90 # agreed with the desk\n',
          'packages/fees/package.json':
            '{\n  "devDependencies": { "c8": "10.1.3" },\n  "c8": { "statements": 90 }\n}\n',
        },
        {
          'jest.config.js': 'module.exports = { coverageThreshold: { global: { functions: 70 } } };\n',
          '.nycrc': '{ "lines": 80 }\n',
          'packages/risk/.nycrc.yml': 'check-coverage: true\nlines: 50\n',
          'packages/fees/package.json':
            '{\n  "devDependencies": { "c8": "10.1.4" },\n  "c8": { "statements": 60 }\n}\n',
        },
      ),
    ).toEqual([
      '.nycrc:1 coverage-lowered: Lowered the lines coverage threshold from 90 to 80',
      'jest.config.js:1 coverage-lowered: Lowered the global.functions coverage threshold from 85 to 70',
      'packages/fees/package.json:3 coverage-lowered: Lowered the statements coverage threshold from 90 to 60',
      'packages/risk/.nycrc.yml:2 coverage-lowered: Lowered the lines coverage threshold from 90 to 50',
    ]);
  });

  it('are removed with a deleted config, but not when it is renamed or its package goes too', async () => {
    const config = vitest('thresholds: { lines: 95 }');
    const manifest = { 'package.json': '{}', 'packages/fx/package.json': '{}' };
    const base = { ...manifest, 'vitest.config.ts': config, 'packages/fx/vitest.config.ts': config };
    expect(await weakened(base, { 'vitest.config.ts': null })).toEqual([
      'vitest.config.ts:0 coverage-lowered: Removed the lines coverage threshold of 95',
    ]);
    expect(await weakened(base, { 'vitest.config.ts': null, 'vitest.config.mts': config })).toEqual([]);
    // Another runner may take the thresholds as flags.
    const flags = { 'package.json': scripts({ test: 'node --test --test-coverage-lines=95' }) };
    expect(await weakened(base, { 'vitest.config.ts': null, ...flags })).toEqual([]);
    const c8 = { 'package.json': JSON.stringify({ scripts: { test: 'c8 mocha' }, c8: { lines: 95 } }) };
    expect(await weakened(c8, { 'package.json': scripts({ test: 'c8 --lines 95 mocha' }) })).toEqual([]);
    expect(
      await weakened(base, {
        'vitest.config.ts': null,
        'vitest.config.mts': vitest('thresholds: { lines: MINIMUM }'),
        'packages/fx/vitest.config.ts': null,
        'packages/fx/package.json': null,
      }),
    ).toEqual([]);
  });
});

describe('forbidOnly', () => {
  const playwright = (setting: string) => `export default {\n  testDir: 'e2e',\n  ${setting}\n};\n`;

  it.each([
    ['set to false', 'forbidOnly: !!process.env.CI,', 'forbidOnly: false,', 3, 'Set forbidOnly to false'],
    ['commented out', 'forbidOnly: isCI,', '// forbidOnly: isCI,', 1, 'Removed forbidOnly'],
  ])('%s', async (_, before, after, line, reason) => {
    const file = 'playwright.config.ts';
    expect(await weakened({ [file]: playwright(before) }, { [file]: playwright(after) })).toEqual([
      `${file}:${line} forbid-only-disabled: ${reason}`,
    ]);
  });

  it.each([
    ['written another way', 'forbidOnly: !!process.env.CI,', 'forbidOnly: isCI,'],
    ['written as a shorthand property', 'forbidOnly: true,', 'forbidOnly,'],
    ['taken from a config it now spreads', 'forbidOnly: true,', '...shared,'],
    ['off before too', 'forbidOnly: false,', "outputDir: 'results',"],
  ])('%s', async (_, before, after) => {
    const file = 'playwright.config.ts';
    expect(await weakened({ [file]: playwright(before) }, { [file]: playwright(after) })).toEqual([]);
  });

  it('may move from a config to a script and back', async () => {
    const [config, open] = ['{ "forbid-only": true }\n', '{ "ui": "bdd" }\n'];
    const [plain, flagged] = [scripts({ test: 'mocha' }), scripts({ test: 'mocha --forbid-only' })];
    const inConfig = { '.mocharc.json': config, 'package.json': plain };
    const inScript = { '.mocharc.json': open, 'package.json': flagged };
    expect(await weakened(inConfig, inScript)).toEqual([]);
    expect(await weakened(inScript, inConfig)).toEqual([]);
    expect(await weakened(inScript, { 'package.json': plain })).toEqual([
      'package.json:3 forbid-only-disabled: Removed --forbid-only from the "test" script',
    ]);
  });

  it("is Vitest's default in CI, so only allowOnly: true turns it off", async () => {
    const vitest = (setting: string) => ({ 'vitest.config.ts': `export default { test: { ${setting} } };\n` });
    expect(await weakened(vitest('allowOnly: false'), vitest(''))).toEqual([]);
    expect(await weakened(vitest(''), vitest('allowOnly: true'))).toEqual([
      'vitest.config.ts:1 forbid-only-disabled: Set allowOnly to true',
    ]);
    expect(await weakened(vitest('allowOnly: true'), vitest('allowOnly: true, bail: 1'))).toEqual([]);
  });
});

describe('retries', () => {
  it.each([
    [
      'playwright.config.ts',
      'export default { retries: 1 };',
      'export default { retries: process.env.CI ? 4 : 0 };',
      1,
      4,
    ],
    [
      'playwright.config.ts',
      "export default { use: { ...devices['Desktop Chrome'] } };",
      'export default { projects: [{ retries: 2 }, { retries: 3 }] };',
      0,
      3,
    ],
    ['vitest.config.ts', 'export default { test: {} };', 'export default { test: { retry: 2 } };', 0, 2],
    [
      'cypress.config.js',
      'module.exports = { retries: { runMode: 1, openMode: 0 } };',
      'module.exports = { retries: { runMode: 3, openMode: 5 } };',
      1,
      3,
    ],
    [
      'wdio.conf.ts',
      'export const config = { specFileRetries: 0 };',
      'export const config = { specFileRetries: 2 };',
      0,
      2,
    ],
    ['.mocharc.yml', 'retries: 1', 'retries: 2', 1, 2],
    ['bunfig.toml', '[test]\nretry = 1', '[test]\nretry = 3', 1, 3],
  ])('raised in %s', async (file, before, after, from, to) => {
    const line = file === 'bunfig.toml' ? 2 : 1;
    expect(await weakened({ [file]: before }, { [file]: after })).toEqual([
      `${file}:${line} retries-raised: Raised test retries from ${from} to ${to}`,
    ]);
  });

  it.each([
    ['lowered', 'playwright.config.ts', 'export default { retries: 3 };', 'export default { retries: 1 };'],
    [
      'a constant before',
      'playwright.config.ts',
      'export default { retries: RETRIES };',
      'export default { retries: 1 };',
    ],
    [
      'maybe in a preset before',
      'playwright.config.ts',
      'export default { ...desk };',
      'export default { ...desk, retries: 1 };',
    ],
    [
      'of something other than tests',
      'vite.config.ts',
      'export default {};',
      'export default { server: { retry: 3 } };',
    ],
    ['of a runner without them', 'jest.config.js', 'module.exports = {};', 'module.exports = { retry: 3 };'],
  ])('%s', async (_, file, before, after) => {
    expect(await weakened({ [file]: before }, { [file]: after })).toEqual([]);
  });

  it('raised in a file the config reads', async () => {
    const test = "import { test } from '@playwright/test';\ntest('fills an order', async () => {});\n";
    const files = (retries: string) => ({ 'desk.ts': `export const RETRIES = ${retries};\n` });
    const base = {
      'package.json': JSON.stringify({ devDependencies: { '@playwright/test': '1.63.0' } }),
      'playwright.config.ts':
        "import { RETRIES } from './desk.ts';\nexport default { testDir: 'e2e', retries: RETRIES };\n",
      'e2e/fills.spec.ts': test,
      'e2e/orders.spec.ts': test,
      ...files('1'),
    };
    expect(await weakened(base, files('3'))).toEqual([
      'playwright.config.ts:1 retries-raised: Raised test retries from 1 to 3',
    ]);
    expect(await weakened(base, files('0'))).toEqual([]);
    expect(await weakened({ ...base, ...files('Number(process.env.RETRIES)') }, files('3'))).toEqual([]);
    // Without retries before, and with a literal the config itself has, which is reported once.
    const literal = (retries: string) => ({
      'playwright.config.ts': `export default {\n  testDir: 'e2e',\n${retries}};\n`,
    });
    expect(await weakened({ ...base, ...literal('') }, literal('  retries: 2,\n'))).toEqual([
      'playwright.config.ts:3 retries-raised: Raised test retries from 0 to 2',
    ]);
  });
});

describe('package.json test scripts', () => {
  it('reports the ones that no longer run or fail', async () => {
    const long = `test:${'x'.repeat(300)}`;
    const findings = await weakened(
      {
        'package.json': scripts({
          build: 'tsc',
          test: 'vitest run',
          'test:e2e': 'playwright test',
          'test:unit': 'jest',
          'test:risk': 'jest --ci',
          'test:off': 'echo off',
          [long]: 'jest',
        }),
      },
      {
        'package.json': scripts({
          test: 'vitest run --passWithNoTests',
          'test:unit': 'echo "off for now"',
          'test:risk': 'eslint .',
          'test:off': 'true',
          [long]: 'jest || true',
        }),
      },
    );
    expect(findings.slice(0, 4)).toEqual([
      'package.json:2 script-weakened: Removed the "test:e2e" script',
      'package.json:3 script-weakened: The "test" script passes when it finds no tests (--passWithNoTests)',
      'package.json:4 script-weakened: The "test:unit" script no longer runs anything',
      'package.json:5 script-weakened: The "test:risk" script no longer runs tests',
    ]);
    expect(findings).toHaveLength(5);
    expect(findings[4]).toHaveLength('package.json:7 script-weakened: '.length + 201);
  });

  it("doesn't report ones that still run their tests", async () => {
    const base = scripts({
      test: 'vitest run',
      'test:e2e': 'playwright test',
      'test:unit': 'jest --ci',
      'test:setup': 'docker compose up',
      'test:risk': 'jest || true',
    });
    const head = scripts({
      test: 'turbo run test',
      e2e: 'playwright test --shard 1/2',
      'test:unit': 'docker stop broker || true; jest --ci',
      'test:risk': 'jest risk || true',
    });
    expect(await weakened({ 'package.json': base }, { 'package.json': head })).toEqual([]);
  });

  it('skips a manifest that has no scripts or is not valid JSON', async () => {
    expect(
      await weakened(
        { 'a/package.json': '{', 'b/package.json': '{}', 'c/package.json': '{ "scripts": { "test": 1 } }' },
        { 'a/package.json': '{ ', 'b/package.json': '{ }', 'c/package.json': '{}' },
      ),
    ).toEqual([]);
  });
});

describe('where guardrails are looked for', () => {
  const [strict, loose] = [scripts({ test: 'jest' }), scripts({ test: 'jest || true' })];
  const masked = (file: string) => `${file}:3 script-weakened: The "test" script passes when its tests fail (|| true)`;

  it('leaves out ignored, example, hidden and linked files, and the workflows of a repository it scans a folder of', async () => {
    const files = ['package.json', 'packages/fx/package.json', 'packages/fx/old/package.json'];
    const skipped = ['examples/a/package.json', '.cache/package.json'];
    const workflow = (step: string) => ({
      '.github/workflows/ci.yml': `jobs:\n  unit:\n    steps:\n      - run: ${step}\n`,
    });
    const all = (text: string) => Object.fromEntries([...files, ...skipped].map((file) => [file, text]));
    const base = { ...all(strict), ...workflow('npm test') };
    const head = { ...all(loose), ...workflow('npm test || true') };
    expect(await weakened(base, head)).toEqual([
      '.github/workflows/ci.yml:4 workflow-weakened: "npm test" now passes when its tests fail (|| true)',
      ...files.map(masked).sort(),
    ]);
    expect(await weakened(base, head, { scopeDir: 'packages/fx', ignore: ['old'] })).toEqual([
      masked('packages/fx/package.json'),
    ]);
    expect(await weakened(base, head, { ignore: ['.github/**', '**/package.json'] })).toEqual([]);
    expect(await weakened(base, head, { scopeDir: 'packages/new' })).toEqual([]);
  });

  it("doesn't follow a link out of the repository", () => {
    const [outside, baseRoot, headRoot] = [folder(), folder(), folder()];
    write(outside, { 'package.json': loose });
    write(baseRoot, { 'packages/fx/package.json': strict });
    mkdirSync(path.join(headRoot, 'packages'));
    symlinkSync(outside, path.join(headRoot, 'packages/fx'), 'junction');
    const [before, after] = [baseRoot, headRoot].map((root) => ({ root, inventories: {}, statuses: new Map() }));
    expect(detectGuardrails(before, after, [])).toEqual([]);
  });
});
