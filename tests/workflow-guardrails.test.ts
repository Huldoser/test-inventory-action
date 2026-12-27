import { describe, expect, it } from 'vitest';
import { masksFailure, stripHashComments, testCommands, workflowGuardrails } from '../src/workflow-guardrails.ts';
import { folder, write } from './project.ts';

const FOLDER = '.github/workflows';
/** The CI steps a change to the workflows weakens, one line each: file, line and reason. */
function weakened(base: Record<string, string>, head: Record<string, string>, ignored?: string): string[] {
  const [before, after] = [base, head].map((files) => {
    const root = folder();
    write(root, Object.fromEntries(Object.entries(files).map(([name, text]) => [`${FOLDER}/${name}`, text])));
    return root;
  });
  return workflowGuardrails(before, after, (file) => file === `${FOLDER}/${ignored}`).map(
    ({ file, line, reason }) => `${file.slice(FOLDER.length + 1)}:${line} ${reason}`,
  );
}
const workflow = (...jobs: string[]) => ['name: CI', 'on: pull_request', 'jobs:', ...jobs, ''].join('\n');
const UNIT = [
  '  unit:',
  '    runs-on: ubuntu-latest',
  '    steps:',
  '      - run: npm ci',
  '      - run: npm test',
].join('\n');
const E2E = [
  '  e2e:',
  '    steps:',
  '    - name: Browser tests',
  '      env:',
  '        CI: true',
  '      run: |',
  '        npx playwright install',
  '        npx playwright test --shard 1/2',
].join('\n');

describe('test commands', () => {
  it.each([
    ['npm ci && npm test', ['npm test']],
    ['pnpm -r run test:unit -- --ci', ['pnpm -r run test:unit']],
    ['npx vitest run; npx jest', ['vitest', 'jest']],
    ['node --import tsx --test src', ['node --test']],
    ['npm install -g jest', []],
    ['echo "npm test is off"', []],
    ['npm run test-utils', []],
    ['npx turbo run test', ['turbo run test']],
  ])('%s', (line, commands) => {
    expect(testCommands(line)).toEqual(commands);
  });

  it.each([
    ['npm test || true', true],
    ['npm test && npm run report || exit 0', true],
    ['npm test || :', true],
    ['npm test || true-ish', false],
    ['docker stop broker || true && npm test', false],
    ['npm test; docker stop broker || true', false],
    ['npm test', false],
  ])('%s passes when its tests fail: %s', (command, masks) => {
    expect(masksFailure(command)).toBe(masks);
  });

  it('are read without comments', () => {
    const yaml = '# npm test\nuses: a/b#c # npm test\nname: "#1 \\" # 2"\nrun: \'npm test # all\'\n';
    expect(stripHashComments(yaml)).toBe('\nuses: a/b#c \nname: "#1 \\" # 2"\nrun: \'npm test # all\'\n');
  });
});

describe('GitHub Actions workflows', () => {
  it.each([
    [
      'a job turned off',
      UNIT.replace('    runs-on', '    if: false\n    runs-on'),
      5,
      'is now turned off with if: false',
    ],
    [
      'a job that may fail, set after its steps',
      `${UNIT}\n    continue-on-error: true`,
      9,
      'now runs with continue-on-error: true',
    ],
    [
      'a step turned off',
      UNIT.replace('- run: npm test', '- if: ${{ false }}\n        run: npm test'),
      8,
      'is now turned off with if: false',
    ],
    ['a step that may fail', `${UNIT}\n        continue-on-error: true`, 9, 'now runs with continue-on-error: true'],
    ['a masked command', UNIT.replace('npm test', 'npm test || true'), 8, 'now passes when its tests fail (|| true)'],
    [
      'a command that passes without tests',
      UNIT.replace('npm test', 'npm test -- --passWithNoTests'),
      8,
      'now passes when it finds no tests (--passWithNoTests)',
    ],
    ['a removed step', UNIT.replace('npm test', 'echo "npm test is off"'), 3, 'is no longer run'],
  ])('reports %s', (_, job, line, reason) => {
    expect(weakened({ 'ci.yml': workflow(UNIT, E2E) }, { 'ci.yml': workflow(job, E2E) })).toEqual([
      `ci.yml:${line} "npm test" ${reason}`,
    ]);
  });

  it('reports the tests of a deleted workflow, in the file that ran them', () => {
    const base = { 'ci.yml': workflow(UNIT), 'e2e.yaml': workflow(E2E), 'notes.md': 'npm test\n' };
    expect(weakened(base, { 'ci.yml': workflow(UNIT) })).toEqual(['e2e.yaml:0 "playwright test" is no longer run']);
    expect(weakened(base, {})).toEqual([
      'ci.yml:0 "npm test" is no longer run',
      'e2e.yaml:0 "playwright test" is no longer run',
    ]);
    expect(weakened(base, {}, 'e2e.yaml')).toEqual(['ci.yml:0 "npm test" is no longer run']);
  });

  it('reports each of several steps that were weakened, and not one that was before', () => {
    const steps = (...settings: string[]) =>
      workflow('  unit:', '    steps:', ...settings.map((setting) => `      - run: npm test${setting}`));
    const soft = '\n        continue-on-error: true';
    expect(weakened({ 'ci.yml': steps('', '', soft) }, { 'ci.yml': steps(soft, ' || true', soft) })).toEqual([
      'ci.yml:8 "npm test" now passes when its tests fail (|| true)',
      'ci.yml:10 "npm test" now runs with continue-on-error: true',
    ]);
  });

  it.each([
    ['a command that moves to another job and file', { 'ci.yml': workflow(UNIT), 'browsers.yml': workflow(E2E) }],
    [
      'a new job that may fail',
      { 'ci.yml': workflow(UNIT, E2E, UNIT.replace('unit', 'canary') + '\n    continue-on-error: true') },
    ],
    [
      'a step other than the tests that may fail',
      { 'ci.yml': workflow(UNIT.replace('npm ci', 'npm ci\n        continue-on-error: true'), E2E) },
    ],
    ['a step setting deeper than its keys', { 'ci.yml': workflow(UNIT, `${E2E}\n      with:\n        if: false`) }],
    ['another package manager', { 'ci.yml': workflow(UNIT.replace('npm test', 'pnpm --filter desk test'), E2E) }],
    [
      'a script that runs all tests',
      { 'ci.yml': workflow('  all:', '    steps:', '      - run: |', '          ./scripts/run-tests.sh') },
    ],
    ['a reusable workflow', { 'ci.yml': workflow('  all:', '    uses: ./.github/workflows/shared.yml') }],
    [
      'a check only named in another setting',
      { 'ci.yml': workflow(UNIT, E2E, '  lint:', '    name: Test style', '    needs:', '      - unit') },
    ],
    ['a setting outside the jobs', { 'ci.yml': `env:\n  if: false\n${workflow(UNIT, E2E)}` }],
  ])("doesn't report %s", (_, head: Record<string, string>) => {
    expect(weakened({ 'ci.yml': workflow(UNIT, E2E) }, head)).toEqual([]);
  });
});
