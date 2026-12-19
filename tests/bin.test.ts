import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { folder, pullRequest, VITEST_PACKAGE } from './project.ts';

describe('the step the action runs', () => {
  it('writes what it did to the log', async () => {
    const temp = folder();
    for (const name of ['event.json', 'summary.md', 'output.txt'])
      writeFileSync(path.join(temp, name), name === 'event.json' ? '{}' : '');
    vi.stubEnv('MODE', 'scan');
    vi.stubEnv('GITHUB_EVENT_PATH', path.join(temp, 'event.json'));
    vi.stubEnv('GITHUB_STEP_SUMMARY', path.join(temp, 'summary.md'));
    vi.stubEnv('GITHUB_OUTPUT', path.join(temp, 'output.txt'));
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await import('../src/bin.ts');
    expect(write).toHaveBeenCalledWith('Scanned the pull request.\n');
    write.mockRestore();
    vi.unstubAllEnvs();
  });

  it('runs the bundled WASM dist/bin.js from an isolated folder with no node_modules', () => {
    const isolated = folder();
    const distDir = path.resolve(import.meta.dirname, '..', 'dist');
    const actionDir = path.join(isolated, 'action');
    mkdirSync(actionDir);
    cpSync(path.join(distDir, 'bin.js'), path.join(actionDir, 'bin.js'));
    cpSync(path.join(distDir, 'parser.wasm32-wasip1.wasm'), path.join(actionDir, 'parser.wasm32-wasip1.wasm'));

    const pr = pullRequest(
      {
        'package.json': VITEST_PACKAGE,
        'vitest.config.ts': "export default { test: { include: ['tests/**/*.test.ts'] } };\n",
        'tests/orders.test.ts':
          "import { expect, it } from 'vitest';\nit('fills a limit order', () => { expect(price).toBe(100); });\n",
      },
      {
        'tests/orders.test.ts':
          "import { expect, it } from 'vitest';\nit.only('fills a limit order', () => { expect(price).toBeDefined(); });\n",
      },
    );

    const eventPath = path.join(isolated, 'event.json');
    const summaryPath = path.join(isolated, 'summary.md');
    const outputPath = path.join(isolated, 'output.txt');
    const reportDir = path.join(isolated, 'report');
    const runnerTemp = path.join(isolated, 'runner-temp');
    mkdirSync(runnerTemp);
    writeFileSync(
      eventPath,
      JSON.stringify({ pull_request: { number: 7, base: { sha: pr.base, ref: 'main' }, head: { sha: pr.head } } }),
    );
    writeFileSync(summaryPath, '');
    writeFileSync(outputPath, '');

    const result = spawnSync(process.execPath, [path.join(actionDir, 'bin.js')], {
      cwd: pr.root,
      encoding: 'utf8',
      env: {
        ...process.env,
        MODE: 'scan',
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_STEP_SUMMARY: summaryPath,
        GITHUB_OUTPUT: outputPath,
        GITHUB_WORKSPACE: pr.root,
        GITHUB_REPOSITORY: 'trading-desk/strategy-engine',
        GITHUB_SERVER_URL: 'https://github.com',
        REPORT_DIR: reportDir,
        RUNNER_TEMP: runnerTemp,
      },
    });
    expect(result.status).toBe(0);
    expect(result.stderr).not.toContain('ExperimentalWarning');
    expect(result.stdout).toContain('::error file=tests/orders.test.ts,line=2,endLine=2,title=Focused test (.only)::');
    expect(result.stdout).toContain('::warning file=tests/orders.test.ts,line=2,endLine=2,title=Weakened assertions::');
    expect(result.stdout).toContain('Scanned the pull request.\n');
    const report = JSON.parse(readFileSync(path.join(reportDir, 'report.json'), 'utf8')) as {
      facts: { core: string };
    };
    const pkg = JSON.parse(readFileSync(path.resolve(import.meta.dirname, '..', 'package.json'), 'utf8')) as {
      dependencies: { 'test-inventory': string };
    };
    expect(report.facts.core).toBe(pkg.dependencies['test-inventory']);
  });
});
