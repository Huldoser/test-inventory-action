import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Framework, Inventory } from 'test-inventory';
import corePackage from 'test-inventory/package.json' with { type: 'json' };
import { buildAnnotations } from './annotations.ts';
import { GitHub } from './github.ts';
import { COMMENT_LIMIT, renderReport, SUMMARY_LIMIT, type ScanFacts, type Source } from './render.ts';
import { parseReport, type Report } from './report.ts';
import type { RevisionScan, scanRevision } from './scan.ts';
import { GATE_KEYS, isGateKey, isQuiet, turnedOffCount, ZERO_COUNTS, type GateKey } from './section-utils.ts';

export type { GateKey } from './section-utils.ts';

/** What a step of the action reads from its environment, as GitHub Actions and `action.yml` set it. */
export interface Context {
  env: Record<string, string | undefined>;
  /** Runs git in a folder, with more environment variables if given, and gives its output. */
  git: (args: string[], cwd: string, env?: Record<string, string>) => string;
  /** The GitHub API client. */
  github: (token: string, apiUrl: string) => GitHub;
  /** Scans one revision. */
  scan: typeof scanRevision;
  /** Writes a workflow command line to standard output. */
  log?: (line: string) => void;
}

function required(env: Context['env'], name: string): string {
  const value = env[name];
  if (!value) throw new Error(`${name} is not set; the action runs in a GitHub Actions workflow.`);
  return value;
}

function optional(env: Context['env'], name: string): string | undefined {
  const trimmed = env[name]?.trim();
  return trimmed === '' ? undefined : trimmed;
}

/** Appends `name=value` lines to the step's outputs. */
function setOutputs(env: Context['env'], outputs: Record<string, string | number>): void {
  const file = required(env, 'GITHUB_OUTPUT');
  appendFileSync(
    file,
    Object.entries(outputs)
      .map(([name, value]) => `${name}=${value}\n`)
      .join(''),
  );
}

/**
 * Git settings that make a fetch from GitHub send the job's token, as `actions/checkout` does: a private repository's
 * checkout without persisted credentials can't fetch otherwise. They go in the environment, never the command line.
 */
function withToken(env: Context['env']): Record<string, string> {
  const credentials = Buffer.from(`x-access-token:${required(env, 'GITHUB_TOKEN')}`).toString('base64');
  return {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `http.${required(env, 'GITHUB_SERVER_URL')}/.extraheader`,
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${credentials}`,
  };
}

/** Where the report links to, from the step's own run, never from a report a pull request's workflow wrote. */
function sourceOf(env: Context['env']): Source {
  return { server: required(env, 'GITHUB_SERVER_URL'), repository: required(env, 'GITHUB_REPOSITORY') };
}

/** The parts of a `pull_request` event's pull request the scan reads. */
interface PullRequestEvent {
  number: number;
  base: { sha: string; ref: string };
  head: { sha: string };
}

/**
 * The commit a pull request's changes are measured from. A `pull_request` run checks out the pull request merged into
 * its base branch as it is now, so that is the merge's first parent: the event's base.sha doesn't move as the base
 * branch gains commits, and measuring from it would credit the pull request with them. A checkout of the pull
 * request's own head is measured from where it last met the base branch, which GitHub works out without the history
 * a shallow checkout lacks.
 */
async function baseOf(context: Context, pull: PullRequestEvent, workspace: string): Promise<string> {
  const { env, git } = context;
  const parents = [...git(['cat-file', '-p', 'HEAD'], workspace).matchAll(/^parent (\w+)$/gm)].map((match) => match[1]);
  if (parents.length === 2 && parents[1] === pull.head.sha) return parents[0];
  const github = context.github(required(env, 'GITHUB_TOKEN'), env.GITHUB_API_URL ?? 'https://api.github.com');
  return github.mergeBase(required(env, 'GITHUB_REPOSITORY'), pull.base.ref, pull.head.sha);
}

function parseFailOnTokens(failOn: string | undefined): string[] {
  return (failOn ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

/** Parses `fail-on` and returns any configured finding gates with nonzero counts. */
export function evaluateFailOn(failOn: string | undefined, counts: Record<GateKey, number>): GateKey[] {
  const tokens = parseFailOnTokens(failOn);
  if (tokens.length === 0) return [];
  const selected = new Set<GateKey>();
  for (const token of tokens) {
    if (token === 'any') {
      for (const key of GATE_KEYS) selected.add(key as GateKey);
    } else if (isGateKey(token)) {
      selected.add(token);
    } else {
      throw new Error(`Unknown fail-on value "${token}". Allowed values: any, ${[...GATE_KEYS].join(', ')}.`);
    }
  }
  return [...selected].filter((key) => counts[key] > 0);
}

/** Parses `assertion-helpers` (comma- or newline-separated helper names) into an array, or `undefined` when empty. */
export function parseAssertionHelpers(value: string | undefined): string[] | undefined {
  const helpers = (value ?? '')
    .split(/[,\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
  return helpers.length > 0 ? helpers : undefined;
}

/**
 * Parses `ignore` (comma- or newline-separated glob patterns, preserving commas inside `{a,b}` brace expansions) into
 * an array, or `undefined` when empty.
 */
export function parseIgnoreGlobs(value: string | undefined): string[] | undefined {
  const raw = value ?? '';
  const patterns: string[] = [];
  let current = '';
  let braceDepth = 0;
  for (const ch of raw) {
    if (ch === '{') braceDepth++;
    else if (ch === '}' && braceDepth > 0) braceDepth--;
    if (ch === '\n' || (ch === ',' && braceDepth === 0)) {
      const trimmed = current.trim();
      if (trimmed !== '') patterns.push(trimmed);
      current = '';
      if (ch === '\n') braceDepth = 0;
    } else {
      current += ch;
    }
  }
  const last = current.trim();
  if (last !== '') patterns.push(last);
  return patterns.length > 0 ? patterns : undefined;
}

function assertContainedDirectory(root: string, subdir: string, label: string): void {
  const target = path.resolve(root, subdir);
  if (!existsSync(target)) return;
  if (!statSync(target).isDirectory()) {
    throw new Error(`Invalid working-directory "${label}": "${subdir}" is not a directory.`);
  }
  const realRoot = realpathSync(root);
  const realTarget = realpathSync(target);
  const rel = path.relative(realRoot, realTarget);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Invalid working-directory "${label}": path escapes GITHUB_WORKSPACE.`);
  }
}

/**
 * Validates `working-directory` as a clean POSIX relative path inside `workspace` (`''` when empty or `.`). Rejects
 * absolute paths, `..` escapes, non-directories, and symlinks pointing outside `workspace`.
 */
export function resolveWorkingDirectory(workspace: string, raw: string | undefined): string {
  const trimmed = raw?.trim() ?? '';
  if (trimmed === '' || trimmed === '.') return '';
  if (
    path.isAbsolute(trimmed) ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    /^[A-Za-z]:/.test(trimmed) ||
    /[\0\r\n]/.test(trimmed)
  ) {
    throw new Error(`Invalid working-directory "${trimmed}": must be a relative path inside GITHUB_WORKSPACE.`);
  }
  const absWorkspace = path.resolve(workspace);
  const absTarget = path.resolve(absWorkspace, trimmed);
  const rel = path.relative(absWorkspace, absTarget);
  if (rel === '') return '';
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Invalid working-directory "${trimmed}": path escapes GITHUB_WORKSPACE.`);
  }
  const posixSubdir = rel.split(path.sep).join('/');
  assertContainedDirectory(absWorkspace, posixSubdir, trimmed);
  return posixSubdir;
}

/** A scan of the `working-directory` folder with its paths from the repository root, as links and SARIF need them. */
function prefixRevisionScan(scanResult: RevisionScan, subdir: string, repoRoot: string): RevisionScan {
  if (subdir === '') return scanResult;
  const at = (file: string) => path.posix.join(subdir, file);
  const statuses = new Map([...scanResult.statuses].map(([file, status]) => [at(file), status]));
  const inventories: Partial<Record<Framework, Inventory>> = {};
  for (const [framework, inventory] of Object.entries(scanResult.inventories) as [Framework, Inventory][]) {
    inventories[framework] = {
      ...inventory,
      // The report names a file's config but reads nothing else about configs, nor suites.
      configs: [],
      suites: [],
      files: inventory.files.map((file) => ({
        ...file,
        relativeFilePath: at(file.relativeFilePath),
        config: file.config === null ? null : at(file.config),
      })),
      tests: inventory.tests.map((test) => ({
        ...test,
        relativeFilePath: at(test.relativeFilePath),
        dependencies: test.dependencies.map(at),
        declaredAt:
          test.declaredAt === null
            ? null
            : { ...test.declaredAt, relativeFilePath: at(test.declaredAt.relativeFilePath) },
      })),
      diagnostics: inventory.diagnostics.map((diag) => ({
        ...diag,
        relativeFilePath: at(diag.relativeFilePath),
      })),
    };
  }
  return { root: repoRoot, inventories, statuses };
}

export interface ScanResult {
  report: Report;
  counts: Record<GateKey, number>;
}

/**
 * Scan mode, in a `pull_request` workflow: scans the pull request's base and head, writes the report to the job summary
 * and to `report.json` in the report folder for the comment step, emits inline workflow annotations, and sets the
 * outputs. Never fails unless `fail-on` is explicitly configured.
 */
export async function scanPullRequest(context: Context): Promise<ScanResult | null> {
  const { env, git, scan } = context;
  const event = JSON.parse(readFileSync(required(env, 'GITHUB_EVENT_PATH'), 'utf8')) as {
    pull_request?: PullRequestEvent;
  };
  const summary = required(env, 'GITHUB_STEP_SUMMARY');
  const pull = event.pull_request;
  if (!pull) {
    appendFileSync(summary, 'test-inventory reports on `pull_request` events; this run had none to compare.\n');
    setOutputs(env, { ...ZERO_COUNTS, 'report-dir': '', 'sarif-file': '' });
    return null;
  }
  const started = performance.now();
  evaluateFailOn(env.FAIL_ON, ZERO_COUNTS);
  const workspace = required(env, 'GITHUB_WORKSPACE');
  const subdir = resolveWorkingDirectory(workspace, env.WORKING_DIRECTORY);
  const ignore = parseIgnoreGlobs(env.IGNORE);
  const reportDir = required(env, 'REPORT_DIR');
  const [{ discover }, { compareRevisions }, { buildSarif }] = await Promise.all([
    import('./discover.ts'),
    import('./sections.ts'),
    import('./sarif.ts'),
  ]);
  const core = corePackage.version;
  const base = await baseOf(context, pull, workspace);
  try {
    git(['cat-file', '-e', `${base}^{commit}`], workspace);
  } catch {
    git(['fetch', '--no-tags', '--depth=1', 'origin', base], workspace, withToken(env));
  }
  const baseRoot = path.join(required(env, 'RUNNER_TEMP'), 'test-inventory-base');
  git(['worktree', 'add', '--force', '--detach', baseRoot, base], workspace);
  try {
    if (subdir !== '') {
      assertContainedDirectory(baseRoot, subdir, subdir);
      const baseTarget = path.join(baseRoot, subdir);
      const headTarget = path.join(workspace, subdir);
      if (!existsSync(baseTarget) && !existsSync(headTarget)) {
        throw new Error(`Invalid working-directory "${subdir}": directory does not exist in base or head.`);
      }
    }
    const baseScanRoot = subdir === '' ? baseRoot : path.join(baseRoot, subdir);
    const headScanRoot = subdir === '' ? workspace : path.join(workspace, subdir);
    const changed = git(['diff', '--name-only', '--no-renames', base, 'HEAD'], workspace).split('\n').filter(Boolean);
    const minutes = Number(env.TIMEOUT_MINUTES ?? '10');
    const signal = AbortSignal.timeout(minutes * 60_000);
    const assertionHelpers = parseAssertionHelpers(env.ASSERTION_HELPERS);
    const testPackages = parseAssertionHelpers(env.TEST_PACKAGES);
    const scanAt = async (targetRoot: string, repoRoot: string): Promise<RevisionScan> => {
      signal.throwIfAborted();
      if (!existsSync(targetRoot)) return { root: repoRoot, inventories: {}, statuses: new Map() };
      const rawScan = await scan(
        targetRoot,
        discover(targetRoot, testPackages, ignore),
        signal,
        assertionHelpers,
        testPackages,
        ignore,
      );
      return prefixRevisionScan(rawScan, subdir, repoRoot);
    };
    let scans: [RevisionScan, RevisionScan];
    try {
      scans = [await scanAt(baseScanRoot, baseRoot), await scanAt(headScanRoot, workspace)];
    } catch (error) {
      if (!signal.aborted) throw error;
      appendFileSync(summary, `test-inventory stopped scanning after ${minutes} minutes, the time limit; no report.\n`);
      setOutputs(env, { ...ZERO_COUNTS, 'report-dir': '', 'sarif-file': '' });
      if (parseFailOnTokens(env.FAIL_ON).length > 0) {
        throw new Error(
          `test-inventory stopped scanning after ${minutes} minutes, the time limit, while fail-on is configured.`,
          { cause: error },
        );
      }
      return null;
    }
    const [baseScan, headScan] = scans;
    const { sections, diffs, weakened } = compareRevisions(baseScan, headScan, changed, { scopeDir: subdir, ignore });
    const counts: Record<GateKey, number> = {
      'wont-run': sections.wontRun.reduce((sum, file) => sum + file.tests, 0),
      'turned-off': turnedOffCount(sections),
      removed: sections.removed.length,
      'asserts-nothing': sections.assertsNothing.length,
      focused: sections.focused.length,
      'vacuous-assertions': sections.vacuousAssertions.length,
      'ineffective-assertions': sections.ineffectiveAssertions.length,
      'weakened-assertions': weakened,
      'unawaited-assertions': sections.unawaitedAssertions.length,
      'fixed-waits': sections.fixedWaits.length,
      guardrails: sections.guardrails.length,
      'copied-bodies': sections.copiedBodies.length,
      'added-without-assertions': sections.addedWithoutAssertions.length,
      'added-empty': sections.addedEmpty.length,
    };
    const failedOn = evaluateFailOn(env.FAIL_ON, counts);
    const facts: ScanFacts = {
      runners: Object.entries(headScan.inventories).map(([framework, inventory]) => ({
        framework: framework as Framework,
        version: inventory.frameworkVersion,
      })),
      base,
      head: pull.head.sha,
      tests: Object.values(headScan.inventories).reduce((sum, inventory) => sum + inventory.tests.length, 0),
      seconds: Number(((performance.now() - started) / 1000).toFixed(1)),
      core,
    };
    const report: Report = {
      repository: required(env, 'GITHUB_REPOSITORY'),
      number: pull.number,
      head: pull.head.sha,
      failedOn,
      sections,
      facts,
    };
    mkdirSync(reportDir, { recursive: true });
    writeFileSync(path.join(reportDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
    const sarifFile = path.join(reportDir, 'test-inventory.sarif');
    writeFileSync(sarifFile, `${JSON.stringify(buildSarif(baseScan, headScan, sections, core, diffs), null, 2)}\n`);
    appendFileSync(summary, renderReport(sections, facts, SUMMARY_LIMIT, sourceOf(env), failedOn));
    setOutputs(env, { ...counts, 'report-dir': reportDir, 'sarif-file': sarifFile });
    const log =
      context.log ??
      ((line: string) => {
        process.stdout.write(`${line}\n`);
      });
    for (const annotation of buildAnnotations(sections, headScan, failedOn)) log(annotation);
    return { report, counts };
  } finally {
    git(['worktree', 'remove', '--force', baseRoot], workspace);
  }
}

/** Single-workflow mode for repositories without untrusted forks: scans and immediately upserts the PR comment. */
export async function scanAndComment(context: Context): Promise<string> {
  const result = await scanPullRequest(context);
  if (!result) return 'Scanned the pull request.';
  const { env } = context;
  const repository = required(env, 'GITHUB_REPOSITORY');
  const github = context.github(required(env, 'GITHUB_TOKEN'), env.GITHUB_API_URL ?? 'https://api.github.com');
  const body = renderReport(
    result.report.sections,
    result.report.facts,
    COMMENT_LIMIT,
    sourceOf(env),
    result.report.failedOn,
  );
  const outcome = await github.upsertComment(repository, result.report.number, body, isQuiet(result.report.sections));
  enforceFailOn(result.report.failedOn, result.counts);
  return `Comment on #${result.report.number}: ${outcome}.`;
}

function enforceFailOn(triggered: readonly GateKey[], counts: Record<GateKey, number>): void {
  if (triggered.length > 0) {
    const details = triggered.map((key) => `${key}=${counts[key]}`).join(', ');
    throw new Error(`test-inventory fail-on gate triggered: ${details}.`);
  }
}

/**
 * Comment mode, in a `workflow_run` workflow that runs after the scan: posts the report the scan's artifact holds as
 * the action's one comment on its pull request. The workflow that wrote the artifact ran the pull request's own copy,
 * so the report is checked field by field, and the pull request it names must be at the commit that workflow scanned.
 */
export async function commentOnPullRequest(context: Pick<Context, 'env' | 'github'>): Promise<string> {
  const { env } = context;
  const event = JSON.parse(readFileSync(required(env, 'GITHUB_EVENT_PATH'), 'utf8')) as {
    workflow_run?: { id?: number; head_sha: string };
  };
  const run = event.workflow_run;
  if (!run) throw new Error('Comment mode runs in a workflow_run workflow, after the workflow that scans.');
  const repository = required(env, 'GITHUB_REPOSITORY');
  const file = path.join(required(env, 'REPORT_DIR'), 'report.json');
  let github: GitHub | undefined;
  const client = () => {
    github ??= context.github(required(env, 'GITHUB_TOKEN'), env.GITHUB_API_URL ?? 'https://api.github.com');
    return github;
  };
  let rawReport: string | null;
  if (existsSync(file)) {
    rawReport = readFileSync(file, 'utf8');
  } else {
    const runId = Number(optional(env, 'RUN_ID') ?? run.id);
    if (!Number.isSafeInteger(runId) || runId <= 0) {
      throw new Error('RUN_ID is not set; comment mode needs workflow_run.id to download the scan report.');
    }
    const artifactName = optional(env, 'ARTIFACT_NAME') ?? 'test-inventory-report';
    rawReport = await client().downloadArtifactFile(repository, runId, artifactName, 'report.json');
  }
  if (rawReport === null) {
    return 'The scan wrote no report, as on a run that was not for a pull request; nothing to post.';
  }
  const report = parseReport(JSON.parse(rawReport));
  if (report.repository !== repository) throw new Error(`The report is for ${report.repository}, not ${repository}.`);
  const head = await client().headOf(repository, report.number);
  if (report.head !== run.head_sha || head !== run.head_sha) {
    return `Pull request #${report.number} is no longer at the commit the scan ran on; a newer scan will post.`;
  }
  const body = renderReport(report.sections, report.facts, COMMENT_LIMIT, sourceOf(env), report.failedOn);
  const result = await client().upsertComment(repository, report.number, body, isQuiet(report.sections));
  return `Comment on #${report.number}: ${result}.`;
}

/** Runs the step `MODE` names, with git and the GitHub API of the runner. */
export async function main(env: Context['env'], log?: (line: string) => void): Promise<string> {
  const github = (token: string, apiUrl: string) => new GitHub(token, apiUrl);
  if (env.MODE === 'comment') return commentOnPullRequest({ env, github });
  if (env.MODE !== 'scan-and-comment' && (env.MODE ?? 'scan') !== 'scan')
    throw new Error(`The mode input is scan, comment or scan-and-comment, not ${env.MODE}.`);
  const { scanRevision } = await import('./scan.ts');
  const context: Context = {
    env,
    git: (args, cwd, extra) =>
      execFileSync('git', args, {
        cwd,
        encoding: 'utf8',
        maxBuffer: 256 * 1024 * 1024,
        env: { ...process.env, ...extra },
      }),
    github,
    scan: scanRevision,
    log,
  };
  if (env.MODE === 'scan-and-comment') return scanAndComment(context);
  const result = await scanPullRequest(context);
  if (result) enforceFailOn(result.report.failedOn, result.counts);
  return 'Scanned the pull request.';
}
