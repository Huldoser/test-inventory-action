import { stripCodeComments } from './comments.ts';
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

/** Build, cache and dependency folders, which hold no test sources of the repository. */
const BUILD_FOLDERS = [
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
];
/**
 * Folders not searched for test files no config collects. Those are samples and data rather than tests that stopped
 * running; a test file a runner's config does collect there is scanned like any other.
 */
export const SKIPPED_FOLDERS: ReadonlySet<string> = new Set([
  ...BUILD_FOLDERS,
  'examples',
  'fixtures',
  '__fixtures__',
  'templates',
  '__mocks__',
  'benchmarks',
]);
const BUILD_GLOBS = BUILD_FOLDERS.map((folder) => `**/${folder}/**`);
const TEST_PATH =
  /(?:^|\/)(?:__tests__|tests?|specs?|e2e|cypress)\/|[._-](?:test|spec|e2e|cy)\.[cm]?[jt]sx?$|Spec\.js$/;
const SOURCE = /\.[cm]?[jt]sx?$/;
const DECLARES = /\b(?:test|it|describe|suite|specify|context)\b/;
const IMPORTS = /(?:from\s*|require\s*\(\s*|import\s*\(\s*)['"]([^'"]+)['"]/g;

/**
 * The globs every scan leaves out: the build folders, and the `ignore` input's own. A glob that names a folder leaves
 * out what is in it, as in a `.gitignore`.
 */
export function ignoredGlobs(ignore: readonly string[] = []): string[] {
  return [...BUILD_GLOBS, ...expandIgnore(ignore)];
}

function expandIgnore(ignore: readonly string[]): string[] {
  return ignore.flatMap((pattern) => {
    const glob = pattern.replace(/^\.\//, '');
    if (glob.endsWith('/**')) return [glob, glob.slice(0, -3)];
    const plain = glob.endsWith('/') ? glob.slice(0, -1) : glob;
    return [plain, `${plain}/**`];
  });
}

/** Whether the `ignore` input's globs leave a path out, from the scanned folder with `/`. */
export function ignoreMatcher(ignore: readonly string[] = []): (relativePath: string) => boolean {
  const globs = expandIgnore(ignore);
  // As in the scan's own globs, a wildcard matches a name that starts with a dot too, which `matchesGlob` leaves out.
  const undotted = (value: string) => value.replace(/(^|\/)\./g, '$1\u0001');
  return (relativePath) =>
    globs.some(
      (glob) =>
        path.posix.matchesGlob(relativePath, glob) || path.posix.matchesGlob(undotted(relativePath), undotted(glob)),
    );
}

/** The runners a repository uses, and the files, from its root with `/`, that may declare tests. */
export interface Discovery {
  runners: Framework[];
  /** The runners among them that only an import of `node:test` or `bun:test` shows, with no script or config. */
  importedOnly: Framework[];
  files: string[];
}

/**
 * Finds the runners a repository uses via `test-inventory`'s `discoverRunners()` plus direct `node:test`/`bun:test`
 * imports, and collects the files that may declare tests: under a test folder or named like a test, or importing a
 * runner or configured `testPackages` wrapper, and calling a test function. An example importing another runner the
 * repository doesn't install doesn't make it one it uses. Each runner's scan then decides which files it runs.
 */
export function discover(
  root: string,
  testPackages: readonly string[] = [],
  ignore: readonly string[] = [],
): Discovery {
  const options = { root, ignore: ignoredGlobs(ignore), declaredOnly: true };
  const declared = new Set<Framework>(discoverRunners(options));
  const imports = new Set<Framework>();
  const customPackages = new Set(testPackages);
  const isIgnored = ignoreMatcher(ignore);
  const files: string[] = [];
  const walk = (folder: string) => {
    for (const item of readdirSync(folder, { withFileTypes: true })) {
      if (SKIPPED_FOLDERS.has(item.name)) continue;
      const file = path.join(folder, item.name);
      const relative = path.relative(root, file).replaceAll('\\', '/');
      if (isIgnored(relative)) continue;
      if (item.isDirectory()) {
        walk(file);
        continue;
      }
      if (!item.isFile() || !SOURCE.test(item.name)) continue;
      const code = readFileSync(file, 'utf8');
      const specifiers = [...stripCodeComments(code).matchAll(IMPORTS)].map((match) => match[1]);
      const imported = specifiers.flatMap((specifier) => RUNNER_IMPORTS.get(specifier) ?? []);
      for (const runner of imported) if (runner === 'node' || runner === 'bun') imports.add(runner);
      const importsCustom = customPackages.size > 0 && specifiers.some((specifier) => customPackages.has(specifier));
      if ((TEST_PATH.test(relative) || imported.length > 0 || importsCustom) && DECLARES.test(code)) {
        files.push(relative);
      }
    }
  };
  walk(root);
  return {
    runners: [...new Set([...declared, ...imports])].sort(),
    importedOnly: [...imports].filter((runner) => !declared.has(runner)).sort(),
    files: files.sort(),
  };
}
