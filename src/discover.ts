import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { discoverRunners, type Framework } from 'test-inventory';

/** The packages whose imports mark a file as a test file; `node:test` and `bun:test` also mark the runner. */
const RUNNER_IMPORTS = new Map<string, Framework>([
  ['@playwright/test', 'playwright'],
  ['playwright', 'playwright'],
  ['playwright/test', 'playwright'],
  ['vitest', 'vitest'],
  ['@effect/vitest', 'vitest'],
  ['jest', 'jest'],
  ['@jest/globals', 'jest'],
  ['@fast-check/jest', 'jest'],
  ['mocha', 'mocha'],
  ['jasmine', 'jasmine'],
  ['jasmine-core', 'jasmine'],
  ['cypress', 'cypress'],
  ['webdriverio', 'webdriverio'],
  ['@wdio/cli', 'webdriverio'],
  ['node:test', 'node'],
  ['bun:test', 'bun'],
]);
const SKIPPED_FOLDERS = new Set([
  'node_modules',
  '.git',
  'vendor',
  'dist',
  'build',
  'coverage',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.turbo',
  'out',
]);
const IGNORED_GLOBS = [...SKIPPED_FOLDERS].map((folder) => `**/${folder}/**`);
const TEST_PATH =
  /(?:^|\/)(?:__tests__|tests?|specs?|e2e|cypress)\/|[._-](?:test|spec|e2e|cy)\.[cm]?[jt]sx?$|Spec\.js$/;
const SOURCE = /\.[cm]?[jt]sx?$/;
const DECLARES = /\b(?:test|it|describe|suite|specify|context)\b/;
const IMPORTS = /(?:from\s*|require\s*\(\s*|import\s*\(\s*)['"]([^'"]+)['"]/g;

/** The runners a repository uses, and the files, from its root with `/`, that may declare tests. */
export interface Discovery {
  runners: Framework[];
  files: string[];
}

/**
 * Finds the runners a repository uses via `test-inventory`'s `discoverRunners()` plus direct `node:test`/`bun:test`
 * imports, and collects the files that may declare tests: under a test folder or named like a test, or importing a
 * runner or configured `testPackages` wrapper, and calling a test function. An example importing another runner the
 * repository doesn't install doesn't make it one it uses. Each runner's scan then decides which files it runs.
 */
export function discover(root: string, testPackages: readonly string[] = []): Discovery {
  const runners = new Set<Framework>(discoverRunners({ root, ignore: IGNORED_GLOBS }));
  const customPackages = new Set(testPackages);
  const files: string[] = [];
  const walk = (folder: string) => {
    for (const item of readdirSync(folder, { withFileTypes: true })) {
      if (SKIPPED_FOLDERS.has(item.name)) continue;
      const file = path.join(folder, item.name);
      if (item.isDirectory()) {
        walk(file);
        continue;
      }
      if (!item.isFile() || !SOURCE.test(item.name)) continue;
      const relative = path.relative(root, file).replaceAll('\\', '/');
      const code = readFileSync(file, 'utf8');
      const specifiers = [...code.matchAll(IMPORTS)].map((match) => match[1]);
      const imported = specifiers.flatMap((specifier) => RUNNER_IMPORTS.get(specifier) ?? []);
      for (const runner of imported) if (runner === 'node' || runner === 'bun') runners.add(runner);
      const importsCustom = customPackages.size > 0 && specifiers.some((specifier) => customPackages.has(specifier));
      if ((TEST_PATH.test(relative) || imported.length > 0 || importsCustom) && DECLARES.test(code)) {
        files.push(relative);
      }
    }
  };
  walk(root);
  return { runners: [...runners].sort(), files: files.sort() };
}
