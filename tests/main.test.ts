import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { GitHub } from '../src/github.ts';
import {
  commentOnPullRequest,
  main,
  parseIgnoreGlobs,
  resolveWorkingDirectory,
  scanAndComment,
  scanPullRequest,
  type Context,
} from '../src/main.ts';
import { MARKER } from '../src/render.ts';
import { scanRevision } from '../src/scan.ts';
import { folder, git as commit, pullRequest, VITEST_PACKAGE, write } from './project.ts';
import { buildTestZip } from './zip.test.ts';

let stdoutLines: string[] = [];
beforeEach(() => {
  stdoutLines = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    stdoutLines.push(...text.split('\n').filter(Boolean));
    return true;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

const CONFIG = "export default { test: { include: ['tests/**/*.test.ts'] } };\n";
const LIMIT_ORDER =
  "import { expect, it } from 'vitest';\nit('rejects a zero quantity', () => {\n  expect(0 > 0).toBe(false);\n});\n";
const STOP_ORDER = (call: string) =>
  `import { expect, it } from 'vitest';\n${call}('triggers below the stop price', () => {\n  expect(189 < 190).toBe(true);\n});\n`;
const MEAN_REVERSION =
  "import { expect, it } from 'vitest';\nit('buys below the lower band', () => {\n  expect(94 < 95).toBe(true);\n});\n";

/** A runner's files for one step: the event, the summary and outputs, and where the report goes. */
function runner(event: unknown) {
  const temp = folder();
  const files = {
    event: path.join(temp, 'event.json'),
    summary: path.join(temp, 'summary.md'),
    output: path.join(temp, 'output.txt'),
    reportDir: path.join(temp, 'report'),
  };
  writeFileSync(files.event, JSON.stringify(event));
  writeFileSync(files.summary, '');
  writeFileSync(files.output, '');
  const env = {
    GITHUB_EVENT_PATH: files.event,
    GITHUB_STEP_SUMMARY: files.summary,
    GITHUB_OUTPUT: files.output,
    REPORT_DIR: files.reportDir,
    RUNNER_TEMP: temp,
    GITHUB_REPOSITORY: 'trading-desk/strategy-engine',
    GITHUB_SERVER_URL: 'https://github.com',
  };
  return { env, files, read: (file: string) => readFileSync(file, 'utf8') };
}

const git = (args: string[], cwd: string) => execFileSync('git', args, { cwd, encoding: 'utf8' });

function context(env: Context['env'], overrides: Partial<Context> = {}): Context {
  return { env, git, github: (token, apiUrl) => new GitHub(token, apiUrl), scan: scanRevision, ...overrides };
}

/** A pull request that adds a strategy whose tests no config collects and removes a test file. */
function strategyPullRequest() {
  return pullRequest(
    {
      'package.json': VITEST_PACKAGE,
      'vitest.config.ts': CONFIG,
      'tests/orders/limit-order.test.ts': LIMIT_ORDER,
      'tests/orders/stop-order.test.ts': STOP_ORDER('it'),
    },
    {
      'tests/orders/limit-order.test.ts': null,
      'tests/orders/stop-order.test.ts': STOP_ORDER('it.skip'),
      'tests/strategies/mean-reversion.spec.ts': MEAN_REVERSION,
    },
  );
}

describe('scan mode, in a pull_request workflow', () => {
  it('writes the report to the job summary and report.json, sets the outputs and removes the base worktree', async () => {
    const pr = strategyPullRequest();
    const { env, files, read } = runner({
      pull_request: { number: 42, base: { sha: pr.base }, head: { sha: pr.head } },
    });
    expect(await main({ ...env, GITHUB_WORKSPACE: pr.root, MODE: 'scan' })).toBe('Scanned the pull request.');
    expect(read(files.summary)).toContain(
      "> **3 findings need a look before this merges:** 1 won't run, 1 is turned off and 1 was in a deleted file.",
    );
    expect(read(files.output)).toBe(
      `wont-run=1\nturned-off=1\nremoved=0\nasserts-nothing=0\nfocused=0\nvacuous-assertions=0\nineffective-assertions=0\nweakened-assertions=0\nunawaited-assertions=0\nfixed-waits=0\nguardrails=0\ncopied-bodies=0\nadded-without-assertions=0\nadded-empty=0\nreport-dir=${files.reportDir}\nsarif-file=${path.join(files.reportDir, 'test-inventory.sarif')}\n`,
    );
    const sarif = JSON.parse(read(path.join(files.reportDir, 'test-inventory.sarif'))) as {
      version: string;
      runs: { results: { ruleId: string }[] }[];
    };
    expect(sarif.version).toBe('2.1.0');
    expect(sarif.runs[0].results.map((result) => result.ruleId)).toEqual(
      expect.arrayContaining(['test-inventory/diff-newly-skipped', 'test-inventory/file-not-run']),
    );
    const report = JSON.parse(read(path.join(files.reportDir, 'report.json'))) as {
      number: number;
      head: string;
      failedOn: string[];
    };
    expect(report).toMatchObject({
      number: 42,
      head: pr.head,
      failedOn: [],
      repository: 'trading-desk/strategy-engine',
    });
    expect(stdoutLines).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          "::warning file=tests/strategies/mean-reversion.spec.ts,line=1,endLine=1,title=Tests won't run::",
        ),
        expect.stringContaining(
          '::warning file=tests/orders/stop-order.test.ts,line=2,endLine=4,title=Test turned off::',
        ),
      ]),
    );
    expect(git(['worktree', 'list'], pr.root).trim().split('\n')).toHaveLength(1);
  });

  /** The strategy pull request, after main deleted the limit order tests it never touched. */
  function afterMainMoved() {
    return pullRequest(
      {
        'package.json': VITEST_PACKAGE,
        'vitest.config.ts': CONFIG,
        'tests/orders/limit-order.test.ts': LIMIT_ORDER,
        'tests/orders/stop-order.test.ts': STOP_ORDER('it'),
      },
      { 'tests/orders/stop-order.test.ts': STOP_ORDER('it.skip') },
      { 'tests/orders/limit-order.test.ts': null },
    );
  }

  it("measures the pull request from main as it is now, not from its event's older base.sha", async () => {
    const pr = afterMainMoved();
    const { env, files, read } = runner({
      pull_request: { number: 42, base: { sha: pr.base, ref: 'main' }, head: { sha: pr.head } },
    });
    await scanPullRequest(context({ ...env, GITHUB_WORKSPACE: pr.root }));
    expect(read(files.output)).toContain('turned-off=1\nremoved=0\n');
    expect(read(files.summary)).toContain('> **1 finding needs a look before this merges:** 1 is turned off.');
    expect(read(files.summary)).toContain(
      `base [\`${pr.main.slice(0, 7)}\`](https://github.com/trading-desk/strategy-engine/commit/${pr.main}) → head`,
    );
  });

  it('asks GitHub where a checked-out head that merged main itself last met main', async () => {
    const pr = afterMainMoved();
    commit(pr.root, 'checkout', '-q', 'pr');
    commit(pr.root, 'merge', '-q', '--no-ff', '-m', 'merge main into pr', 'main');
    const head = commit(pr.root, 'rev-parse', 'HEAD');
    const { env, files, read } = runner({
      pull_request: { number: 42, base: { sha: pr.base, ref: 'main' }, head: { sha: head } },
    });
    const routes: string[] = [];
    const github = (token: string, apiUrl: string) =>
      new GitHub(token, apiUrl, (url) => {
        routes.push(url as string);
        return Promise.resolve(Response.json({ merge_base_commit: { sha: pr.main } }));
      });
    await scanPullRequest(context({ ...env, GITHUB_WORKSPACE: pr.root, GITHUB_TOKEN: 'ghs_EXAMPLE' }, { github }));
    expect(routes).toEqual([
      `https://api.github.com/repos/trading-desk/strategy-engine/compare/main...${head}?per_page=1`,
    ]);
    expect(read(files.summary)).toContain('> **1 finding needs a look before this merges:** 1 is turned off.');
  });

  // A private repository's checkout keeps no credentials when `persist-credentials` is false, as the README has it.
  it("fetches the base commit the checkout lacks with the job's token, outside the command line", async () => {
    const pr = strategyPullRequest();
    const { env } = runner({ pull_request: { number: 42, base: { sha: pr.base }, head: { sha: pr.head } } });
    const fetches: { args: string[]; env?: Record<string, string> }[] = [];
    const lacking = (args: string[], cwd: string, extra?: Record<string, string>) => {
      if (args[0] === 'cat-file' && args[1] === '-e') throw new Error('fatal: Not a valid object name');
      if (args[0] !== 'fetch') return git(args, cwd);
      fetches.push({ args, env: extra });
      return '';
    };
    const steps = {
      ...env,
      GITHUB_WORKSPACE: pr.root,
      GITHUB_TOKEN: 'ghs_EXAMPLE',
      GITHUB_SERVER_URL: 'https://github.com',
    };
    await scanPullRequest(context(steps, { git: lacking }));
    expect(fetches).toEqual([
      {
        args: ['fetch', '--no-tags', '--depth=1', 'origin', pr.base],
        env: {
          GIT_CONFIG_COUNT: '1',
          GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
          GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from('x-access-token:ghs_EXAMPLE').toString('base64')}`,
        },
      },
    ]);
  });

  it('writes no report on timeout (exiting 0 without fail-on, failing closed when fail-on is set) and propagates non-timeout errors', async () => {
    const pr = strategyPullRequest();
    const { env, files, read } = runner({
      pull_request: { number: 42, base: { sha: pr.base }, head: { sha: pr.head } },
    });
    await scanPullRequest(context({ ...env, GITHUB_WORKSPACE: pr.root, TIMEOUT_MINUTES: '0' }));
    expect(read(files.summary)).toBe('test-inventory stopped scanning after 0 minutes, the time limit; no report.\n');
    expect(read(files.output)).toContain('wont-run=0\n');

    // A gate that never got its findings must not pass.
    const gatedTimeout = runner({
      pull_request: { number: 42, base: { sha: pr.base }, head: { sha: pr.head } },
    });
    await expect(
      main({
        ...gatedTimeout.env,
        GITHUB_WORKSPACE: pr.root,
        MODE: 'scan',
        TIMEOUT_MINUTES: '0',
        FAIL_ON: 'focused',
      }),
    ).rejects.toThrow('test-inventory stopped scanning after 0 minutes, the time limit, while fail-on is configured.');
    expect(gatedTimeout.read(gatedTimeout.files.summary)).toBe(
      'test-inventory stopped scanning after 0 minutes, the time limit; no report.\n',
    );
    expect(gatedTimeout.read(gatedTimeout.files.output)).toContain('focused=0\n');

    const broken = () => Promise.reject(new Error('EIO: i/o error, read'));
    await expect(scanPullRequest(context({ ...env, GITHUB_WORKSPACE: pr.root }, { scan: broken }))).rejects.toThrow(
      'EIO',
    );
    expect(git(['worktree', 'list'], pr.root).trim().split('\n')).toHaveLength(1);
  });

  it('says it reports on pull requests on another event', async () => {
    const { env, files, read } = runner({ ref: 'refs/heads/main' });
    await scanPullRequest(context(env));
    expect(read(files.summary)).toBe(
      'test-inventory reports on `pull_request` events; this run had none to compare.\n',
    );
    expect(read(files.output)).toBe(
      'wont-run=0\nturned-off=0\nremoved=0\nasserts-nothing=0\nfocused=0\nvacuous-assertions=0\nineffective-assertions=0\nweakened-assertions=0\nunawaited-assertions=0\nfixed-waits=0\nguardrails=0\ncopied-bodies=0\nadded-without-assertions=0\nadded-empty=0\nreport-dir=\nsarif-file=\n',
    );
  });

  it('needs the variables GitHub Actions sets, and scans when no mode is given', async () => {
    await expect(main({})).rejects.toThrow(
      'GITHUB_EVENT_PATH is not set; the action runs in a GitHub Actions workflow.',
    );
  });
});

/** A local stand-in for the GitHub API: a pull request at a commit, its comments, and optional run artifacts. */
async function api(head: string, artifactZip?: Buffer, artifactName = 'test-inventory-report') {
  const comments: { id: number; body: string; user: { login: string; type: string } }[] = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      const route = `${request.method as string} ${(request.url as string).split('?')[0]}`;
      if (route === 'GET /repos/trading-desk/strategy-engine/actions/artifacts/501/zip' && artifactZip) {
        response.setHeader('content-type', 'application/zip');
        response.end(artifactZip);
        return;
      }
      response.setHeader('content-type', 'application/json');
      if (route === 'GET /repos/trading-desk/strategy-engine/pulls/42')
        response.end(JSON.stringify({ head: { sha: head } }));
      else if (route === 'GET /repos/trading-desk/strategy-engine/actions/runs/77/artifacts')
        response.end(
          JSON.stringify({
            artifacts: artifactZip
              ? [{ id: 501, name: artifactName, expired: false, size_in_bytes: artifactZip.byteLength }]
              : [],
          }),
        );
      else if (route === 'GET /repos/trading-desk/strategy-engine/issues/42/comments')
        response.end(JSON.stringify(comments));
      else if (route === 'POST /repos/trading-desk/strategy-engine/issues/42/comments') {
        comments.push({
          id: comments.length + 1,
          body: (JSON.parse(body) as { body: string }).body,
          user: { login: 'github-actions[bot]', type: 'Bot' },
        });
        response.statusCode = 201;
        response.end('{}');
      } else if (route.startsWith('PATCH /repos/trading-desk/strategy-engine/issues/comments/')) {
        const id = Number(route.split('/').at(-1));
        const target = comments.find((item) => item.id === id);
        if (target) target.body = (JSON.parse(body) as { body: string }).body;
        response.end('{}');
      } else {
        response.statusCode = 404;
        response.end('{}');
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  );
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}`, comments };
}

describe('comment mode, in a workflow_run workflow', () => {
  /** The scan's report for a pull request, as scan mode writes it. */
  async function scanned() {
    const pr = strategyPullRequest();
    const scan = runner({ pull_request: { number: 42, base: { sha: pr.base }, head: { sha: pr.head } } });
    await scanPullRequest(context({ ...scan.env, GITHUB_WORKSPACE: pr.root }));
    return { pr, reportDir: scan.files.reportDir };
  }

  it("posts the report on the pull request the scan ran on, as the action's one comment", async () => {
    const { pr, reportDir } = await scanned();
    const github = await api(pr.head);
    const { env } = runner({ workflow_run: { id: 77, head_sha: pr.head } });
    const steps = {
      ...env,
      REPORT_DIR: reportDir,
      GITHUB_TOKEN: 'ghs_EXAMPLE',
      GITHUB_API_URL: github.url,
      MODE: 'comment',
    };
    expect(await main(steps)).toBe('Comment on #42: created.');
    expect(github.comments).toHaveLength(1);
    expect(github.comments[0].body.startsWith(MARKER)).toBe(true);
    expect(github.comments[0].body).toContain(
      `| [\`tests/strategies/mean-reversion.spec.ts\`](https://github.com/trading-desk/strategy-engine/blob/${pr.head}/tests/strategies/mean-reversion.spec.ts) | 1 | New file: [\`vitest.config.ts\`](https://github.com/trading-desk/strategy-engine/blob/${pr.head}/vitest.config.ts) doesn't collect it |`,
    );
  });

  it('posts nothing when the pull request moved on from the commit the scan ran on', async () => {
    const { pr, reportDir } = await scanned();
    const moved = await api('0123456789abcdef0123456789abcdef01234567');
    const { env } = runner({ workflow_run: { id: 77, head_sha: pr.head } });
    const steps = context({ ...env, REPORT_DIR: reportDir, GITHUB_TOKEN: 'ghs_EXAMPLE', GITHUB_API_URL: moved.url });
    expect(await commentOnPullRequest(steps)).toBe(
      'Pull request #42 is no longer at the commit the scan ran on; a newer scan will post.',
    );
    const other = runner({ workflow_run: { id: 78, head_sha: '0123456789abcdef0123456789abcdef01234567' } });
    const forged = context({
      ...other.env,
      REPORT_DIR: reportDir,
      GITHUB_TOKEN: 'ghs_EXAMPLE',
      GITHUB_API_URL: moved.url,
    });
    expect(await commentOnPullRequest(forged)).toContain('is no longer at the commit the scan ran on');
    expect(moved.comments).toEqual([]);
  });

  it('refuses a report for another repository, and needs a workflow_run event', async () => {
    const { pr, reportDir } = await scanned();
    const { env } = runner({ workflow_run: { id: 77, head_sha: pr.head } });
    await expect(
      commentOnPullRequest(context({ ...env, REPORT_DIR: reportDir, GITHUB_REPOSITORY: 'trading-desk/risk-engine' })),
    ).rejects.toThrow('The report is for trading-desk/strategy-engine, not trading-desk/risk-engine.');
    const push = runner({ ref: 'refs/heads/main' });
    await expect(main({ ...push.env, MODE: 'comment' })).rejects.toThrow(
      'Comment mode runs in a workflow_run workflow, after the workflow that scans.',
    );
  });

  it('downloads the report ZIP artifact over the GitHub API when not on disk, and posts nothing when absent', async () => {
    const pr = strategyPullRequest();
    const scan = runner({ pull_request: { number: 42, base: { sha: pr.base }, head: { sha: pr.head } } });
    const logged: string[] = [];
    await scanPullRequest(
      context({ ...scan.env, GITHUB_WORKSPACE: pr.root, FAIL_ON: 'wont-run' }, { log: (l) => logged.push(l) }),
    );
    expect(logged[0]).toContain(
      "::error file=tests/strategies/mean-reversion.spec.ts,line=1,endLine=1,title=Tests won't run::",
    );

    const reportJson = readFileSync(path.join(scan.files.reportDir, 'report.json'));
    const zip = buildTestZip([{ name: 'report.json', data: reportJson }], '');
    const github = await api(pr.head, zip, 'custom-report');
    const commentStep = runner({ workflow_run: { head_sha: pr.head } });
    expect(
      await main({
        ...commentStep.env,
        RUN_ID: '77',
        ARTIFACT_NAME: 'custom-report',
        GITHUB_TOKEN: 'ghs_EXAMPLE',
        GITHUB_API_URL: github.url,
        MODE: 'comment',
      }),
    ).toBe('Comment on #42: created.');
    expect(github.comments[0].body).toContain('> Check failed on `fail-on` (`wont-run`); updates on every push.');

    const noArtifactApi = await api('36c23aa0f1e2d3c4b5a69788796a5b4c3d2e1f00');
    const { env } = runner({ workflow_run: { id: 77, head_sha: '36c23aa0f1e2d3c4b5a69788796a5b4c3d2e1f00' } });
    mkdirSync(env.REPORT_DIR, { recursive: true });
    expect(
      await commentOnPullRequest(
        context({ ...env, ARTIFACT_NAME: '  ', GITHUB_TOKEN: 'ghs_EXAMPLE', GITHUB_API_URL: noArtifactApi.url }),
      ),
    ).toBe('The scan wrote no report, as on a run that was not for a pull request; nothing to post.');

    const missingRunId = runner({ workflow_run: { head_sha: pr.head } });
    await expect(commentOnPullRequest(context({ ...missingRunId.env, GITHUB_TOKEN: 'ghs_EXAMPLE' }))).rejects.toThrow(
      'RUN_ID is not set',
    );
  });
});

describe('the API the comment step calls', () => {
  it("is GitHub's unless the runner names another", async () => {
    const { pr, reportDir } = await (async () => {
      const pullRequest = strategyPullRequest();
      const scan = runner({
        pull_request: { number: 42, base: { sha: pullRequest.base }, head: { sha: pullRequest.head } },
      });
      await scanPullRequest(context({ ...scan.env, GITHUB_WORKSPACE: pullRequest.root }));
      return { pr: pullRequest, reportDir: scan.files.reportDir };
    })();
    const { env } = runner({ workflow_run: { id: 77, head_sha: pr.head } });
    const urls: string[] = [];
    const github = (token: string, apiUrl: string) => {
      urls.push(apiUrl);
      return new GitHub(token, apiUrl, () => Promise.resolve(new Response('{"message":"stop here"}', { status: 418 })));
    };
    await expect(
      commentOnPullRequest(context({ ...env, REPORT_DIR: reportDir, GITHUB_TOKEN: 'ghs_EXAMPLE' }, { github })),
    ).rejects.toThrow('418');
    expect(urls).toEqual(['https://api.github.com']);
  });
});

describe('scan-and-comment mode and fail-on gating', () => {
  it('scans and immediately posts the PR comment in one step, and supports fail-on gates', async () => {
    const pr = strategyPullRequest();
    const github = await api(pr.head);
    const { env, files, read } = runner({
      pull_request: { number: 42, base: { sha: pr.base }, head: { sha: pr.head } },
    });
    const outcome = await main({
      ...env,
      GITHUB_WORKSPACE: pr.root,
      GITHUB_TOKEN: 'ghs_EXAMPLE',
      GITHUB_API_URL: github.url,
      MODE: 'scan-and-comment',
    });
    expect(outcome).toBe('Comment on #42: created.');
    expect(github.comments).toHaveLength(1);
    expect(read(files.output)).toContain('wont-run=1\nturned-off=1\n');

    // Non-PR event in scan-and-comment mode exits quietly.
    const push = runner({ ref: 'refs/heads/main' });
    expect(await main({ ...push.env, MODE: 'scan-and-comment' })).toBe('Scanned the pull request.');

    // fail-on triggers after writing outputs and posting the comment.
    const gated = runner({
      pull_request: { number: 42, base: { sha: pr.base }, head: { sha: pr.head } },
    });
    await expect(
      main({
        ...gated.env,
        GITHUB_WORKSPACE: pr.root,
        GITHUB_TOKEN: 'ghs_EXAMPLE',
        GITHUB_API_URL: github.url,
        MODE: 'scan-and-comment',
        FAIL_ON: 'wont-run, focused',
      }),
    ).rejects.toThrow('test-inventory fail-on gate triggered: wont-run=1.');

    // fail-on: any works in scan mode too; unknown token throws clearly.
    const scanGated = runner({
      pull_request: { number: 42, base: { sha: pr.base }, head: { sha: pr.head } },
    });
    await expect(main({ ...scanGated.env, GITHUB_WORKSPACE: pr.root, MODE: 'scan', FAIL_ON: 'any' })).rejects.toThrow(
      'test-inventory fail-on gate triggered:',
    );

    const invalidGate = runner({
      pull_request: { number: 42, base: { sha: pr.base }, head: { sha: pr.head } },
    });
    await expect(
      main({ ...invalidGate.env, GITHUB_WORKSPACE: pr.root, MODE: 'scan', FAIL_ON: 'unknown-gate' }),
    ).rejects.toThrow('Unknown fail-on value "unknown-gate"');

    // Default API URL fallback in scanAndComment.
    const defaultApi = runner({
      pull_request: { number: 42, base: { sha: pr.base }, head: { sha: pr.head } },
    });
    const urls: string[] = [];
    const customGithub = (token: string, apiUrl: string) => {
      urls.push(apiUrl);
      return new GitHub(token, apiUrl, () => Promise.resolve(new Response('[]', { status: 200 })));
    };
    await expect(
      scanAndComment(
        context(
          { ...defaultApi.env, GITHUB_WORKSPACE: pr.root, GITHUB_TOKEN: 'ghs_EXAMPLE' },
          { github: customGithub },
        ),
      ),
    ).resolves.toBe('Comment on #42: created.');
    expect(urls).toEqual(['https://api.github.com']);
  });
});

describe('assertion-helpers, test-packages, working-directory, ignore and guardrail gates', () => {
  it('avoids false positives on unlisted helpers and counts configured custom assertion helpers across base and head', async () => {
    const refactoredToHelper = pullRequest(
      {
        'package.json': VITEST_PACKAGE,
        'vitest.config.ts': CONFIG,
        'tests/orders/limit-order.test.ts': LIMIT_ORDER,
      },
      {
        'tests/orders/limit-order.test.ts':
          "import { it } from 'vitest';\nit('rejects a zero quantity', () => {\n  assertOrderRejected(order);\n});\n",
      },
    );
    const refactoredRun = runner({
      pull_request: { number: 42, base: { sha: refactoredToHelper.base }, head: { sha: refactoredToHelper.head } },
    });
    await main({ ...refactoredRun.env, GITHUB_WORKSPACE: refactoredToHelper.root, MODE: 'scan' });
    expect(refactoredRun.read(refactoredRun.files.output)).toContain('asserts-nothing=0\n');

    const droppedHelper = pullRequest(
      {
        'package.json': VITEST_PACKAGE,
        'vitest.config.ts': CONFIG,
        'tests/orders/limit-order.test.ts':
          "import { it } from 'vitest';\nit('rejects a zero quantity', () => {\n  assertOrderRejected(order);\n});\n",
      },
      {
        'tests/orders/limit-order.test.ts':
          "import { it } from 'vitest';\nit('rejects a zero quantity', () => {\n  const skippedCheck = order;\n});\n",
      },
    );
    const withoutHelpers = runner({
      pull_request: { number: 42, base: { sha: droppedHelper.base }, head: { sha: droppedHelper.head } },
    });
    await main({ ...withoutHelpers.env, GITHUB_WORKSPACE: droppedHelper.root, MODE: 'scan' });
    expect(withoutHelpers.read(withoutHelpers.files.output)).toContain('asserts-nothing=0\n');

    const withHelpers = runner({
      pull_request: { number: 42, base: { sha: droppedHelper.base }, head: { sha: droppedHelper.head } },
    });
    await main({
      ...withHelpers.env,
      GITHUB_WORKSPACE: droppedHelper.root,
      MODE: 'scan',
      ASSERTION_HELPERS: 'assertOrderRejected,\n*.expectFilled',
    });
    expect(withHelpers.read(withHelpers.files.output)).toContain('asserts-nothing=1\n');
  });

  it('forwards test-packages input to discovery and scan, and gates on fixed-waits when configured', async () => {
    const pr = pullRequest(
      {
        'package.json': VITEST_PACKAGE,
        'vitest.config.ts': "export default { test: { include: ['packages/**/*.ts'] } };\n",
        'packages/orders/wrapped-check.ts': [
          "import { expect, it } from '@trading/test-kit';",
          "it('submits wrapped order', async () => { expect(order.status).toBe('filled'); });",
          '',
        ].join('\n'),
      },
      {
        'packages/orders/wrapped-check.ts': [
          "import { expect, it } from '@trading/test-kit';",
          "import { setTimeout as delay } from 'node:timers/promises';",
          "it('submits wrapped order', async () => { await delay(300); expect(order.status).toBe('filled'); });",
          '',
        ].join('\n'),
      },
    );
    const withPkg = runner({
      pull_request: { number: 42, base: { sha: pr.base }, head: { sha: pr.head } },
    });
    await expect(
      main({
        ...withPkg.env,
        GITHUB_WORKSPACE: pr.root,
        MODE: 'scan',
        TEST_PACKAGES: '@trading/test-kit',
        FAIL_ON: 'fixed-waits',
      }),
    ).rejects.toThrow('test-inventory fail-on gate triggered: fixed-waits=1.');
    expect(withPkg.read(withPkg.files.output)).toContain('fixed-waits=1\n');
  });

  it("gates on assertions that can't fail, as weakened ones too, and on guardrails", async () => {
    const suite = (body: string) => `import { expect, it } from 'vitest';\nit('fills an order', () => { ${body} });\n`;
    const manifest = (test: string) => JSON.stringify({ devDependencies: { vitest: '5.0.5' }, scripts: { test } });
    const pr = pullRequest(
      {
        'package.json': manifest('vitest run'),
        'vitest.config.ts': CONFIG,
        'tests/fills.test.ts': suite("expect(order.status).toBe('filled');"),
      },
      {
        'package.json': manifest('vitest run --passWithNoTests'),
        'tests/fills.test.ts': suite("return; expect(order.status).toBe('filled');"),
      },
    );
    const gated = async (failOn: string) => {
      const { env } = runner({ pull_request: { number: 42, base: { sha: pr.base }, head: { sha: pr.head } } });
      return main({ ...env, GITHUB_WORKSPACE: pr.root, MODE: 'scan', FAIL_ON: failOn });
    };
    await expect(gated('ineffective-assertions, guardrails')).rejects.toThrow(
      'test-inventory fail-on gate triggered: ineffective-assertions=1, guardrails=1.',
    );
    // The gate that caught such a test before it had a section of its own still does.
    await expect(gated('weakened-assertions')).rejects.toThrow('gate triggered: weakened-assertions=1.');
    await expect(gated('fixed-waits')).resolves.toBe('Scanned the pull request.');
  });

  it('scopes monorepo scans via working-directory and ignore globs, rebasing report links onto the repository root', async () => {
    const monorepo = pullRequest(
      {
        'packages/engine/package.json': VITEST_PACKAGE,
        'packages/engine/vitest.base.ts': 'export default { test: {} };\n',
        'packages/engine/vitest.config.ts':
          "import base from './vitest.base.ts';\nexport default { ...base, test: { include: ['tests/**/*.test.ts'] } };\n",
        'packages/engine/src/fees.ts': 'export const fee = 1;\n',
        'packages/engine/scripts/settle.test.mjs':
          "import { it } from 'node:test';\nit('settles a trade', () => {});\n",
        'packages/engine/tests/shared.ts':
          "import { describe, expect, it } from 'vitest';\nexport function registerShared() {\n  describe('shared contract', () => {\n    it('checks tick size', () => { expect(1).toBe(1); });\n  });\n}\n",
        'packages/engine/tests/fees.test.ts':
          "import { describe, expect, it } from 'vitest';\nimport { fee } from '../src/fees.ts';\nimport { registerShared } from './shared.ts';\nregisterShared();\ndescribe('fees', () => {\n  it('applies maker fee', () => { expect(fee).toBe(1); });\n});\n",
        'packages/other/package.json': VITEST_PACKAGE,
        'packages/other/vitest.config.ts': CONFIG,
        'packages/other/tests/uncollected.spec.ts': MEAN_REVERSION,
      },
      {
        'packages/engine/src/fees.ts': 'export const fee = 2;\n',
        'packages/engine/tests/uncollected.spec.ts': MEAN_REVERSION,
        'packages/engine/tests/legacy.manual.spec.ts': MEAN_REVERSION,
        'packages/added-desk/package.json': VITEST_PACKAGE,
        'packages/added-desk/vitest.config.ts': "export default { test: { projects: [{ test: { dir: '' } }] } };\n",
        'packages/added-desk/orders.test.ts':
          "import { expect, it } from 'vitest';\nit('routes new desk order', () => { expect(2).toBe(2); });\n",
      },
    );

    const engineRun = runner({
      pull_request: { number: 42, base: { sha: monorepo.base }, head: { sha: monorepo.head } },
    });
    await main({
      ...engineRun.env,
      GITHUB_WORKSPACE: monorepo.root,
      WORKING_DIRECTORY: 'packages/engine',
      IGNORE: 'tests/{*.manual.spec.ts,*.snap.ts},\nlegacy/**',
      MODE: 'scan',
    });
    expect(engineRun.read(engineRun.files.output)).toContain('wont-run=1\n');
    expect(engineRun.read(engineRun.files.summary)).toContain('packages/engine/tests/uncollected.spec.ts');
    expect(engineRun.read(engineRun.files.summary)).toContain('packages/engine/vitest.config.ts');
    expect(engineRun.read(engineRun.files.summary)).toContain('packages/engine/src/fees.ts');
    expect(engineRun.read(engineRun.files.summary)).not.toContain('legacy.manual.spec.ts');
    expect(engineRun.read(engineRun.files.summary)).not.toContain('packages/other');

    // Newly added package directory (did not exist on base) scans cleanly without crashing
    const addedDeskRun = runner({
      pull_request: { number: 42, base: { sha: monorepo.base }, head: { sha: monorepo.head } },
    });
    await main({
      ...addedDeskRun.env,
      GITHUB_WORKSPACE: monorepo.root,
      WORKING_DIRECTORY: 'packages/added-desk',
      MODE: 'scan',
    });
    expect(addedDeskRun.read(addedDeskRun.files.output)).toContain('wont-run=0\n');

    // Missing working-directory in both base and head throws a clear error
    const missingDirRun = runner({
      pull_request: { number: 42, base: { sha: monorepo.base }, head: { sha: monorepo.head } },
    });
    await expect(
      main({
        ...missingDirRun.env,
        GITHUB_WORKSPACE: monorepo.root,
        WORKING_DIRECTORY: 'packages/nonexistent-desk',
        MODE: 'scan',
      }),
    ).rejects.toThrow('directory does not exist in base or head');

    // Empty / dot working-directory resolves to repo root
    expect(resolveWorkingDirectory(monorepo.root, undefined)).toBe('');
    expect(resolveWorkingDirectory(monorepo.root, ' . ')).toBe('');
    expect(resolveWorkingDirectory(monorepo.root, 'packages/..')).toBe('');
  });

  // Git on Windows checks a link out as a text file unless core.symlinks is on, so there is none to follow.
  it.skipIf(process.platform === 'win32')(
    'refuses a working-directory that the base has as a link out of the repository',
    async () => {
      const linked = folder();
      commit(linked, 'init', '-q', '-b', 'main');
      mkdirSync(path.join(linked, 'packages'));
      symlinkSync(folder(), path.join(linked, 'packages/desk'), 'junction');
      commit(linked, 'add', '-A');
      commit(linked, 'commit', '-q', '-m', 'base');
      const linkedBase = commit(linked, 'rev-parse', 'HEAD');
      commit(linked, 'rm', '-q', 'packages/desk');
      write(linked, { 'packages/desk/package.json': VITEST_PACKAGE });
      commit(linked, 'add', '-A');
      commit(linked, 'commit', '-q', '-m', 'head');
      const linkedHead = commit(linked, 'rev-parse', 'HEAD');
      const linkedRun = runner({ pull_request: { number: 42, base: { sha: linkedBase }, head: { sha: linkedHead } } });
      await expect(
        scanPullRequest(
          context(
            {
              ...linkedRun.env,
              GITHUB_TOKEN: 'job-token',
              GITHUB_WORKSPACE: linked,
              WORKING_DIRECTORY: 'packages/desk',
            },
            { github: () => ({ mergeBase: () => Promise.resolve(linkedBase) }) as unknown as GitHub },
          ),
        ),
      ).rejects.toThrow('path escapes GITHUB_WORKSPACE');
    },
  );

  it('rejects unsafe working-directory inputs and parses brace-aware ignore globs', () => {
    const ws = folder();
    const outside = folder();
    write(ws, { 'README.md': '# Strategy Engine\n', 'packages/desk/index.ts': 'export {};\n' });
    symlinkSync(outside, path.join(ws, 'packages/escaped-link'));

    expect(() => resolveWorkingDirectory(ws, '/etc')).toThrow('must be a relative path');
    expect(() => resolveWorkingDirectory(ws, 'C:/Windows')).toThrow('must be a relative path');
    expect(() => resolveWorkingDirectory(ws, '..\\outside')).toThrow('path escapes GITHUB_WORKSPACE');
    expect(() => resolveWorkingDirectory(ws, '../outside')).toThrow('path escapes GITHUB_WORKSPACE');
    expect(() => resolveWorkingDirectory(ws, 'README.md')).toThrow('is not a directory');
    expect(() => resolveWorkingDirectory(ws, 'packages/escaped-link')).toThrow('path escapes GITHUB_WORKSPACE');

    expect(parseIgnoreGlobs(undefined)).toBeUndefined();
    expect(parseIgnoreGlobs('  , \n ')).toBeUndefined();
    expect(parseIgnoreGlobs('packages/{legacy,sandbox}/**, **/*.manual.spec.ts\nfixtures/**')).toEqual([
      'packages/{legacy,sandbox}/**',
      '**/*.manual.spec.ts',
      'fixtures/**',
    ]);
  });
});

describe('the mode input', () => {
  it('is scan, comment or scan-and-comment', async () => {
    await expect(main({ MODE: 'review' })).rejects.toThrow(
      'The mode input is scan, comment or scan-and-comment, not review.',
    );
  });
});
