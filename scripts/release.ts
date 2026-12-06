import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { run } from './run.ts';

/** Read the first Changesets section, not older notes for a version accidentally left in package.json. */
export function releaseNotes(version: unknown, changelog: string): string {
  if (typeof version !== 'string' || !/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(version)) {
    throw new Error('Expected a stable x.y.z package version');
  }
  const [, first = '', ...older] = changelog.replaceAll('\r\n', '\n').split(/^## /m);
  const [heading, ...lines] = first.split('\n');
  const body = lines.join('\n').trim();
  if (heading !== version || !body || older.some((section) => section.split('\n')[0] === version)) {
    throw new Error(`Expected one nonempty leading changelog section for ${version}`);
  }
  return body;
}

export function nextStep(sha: string, tag: string, body: string, refs: string, releases: unknown[]) {
  const remote = new Map(
    refs
      .trim()
      .split('\n')
      .map((line) => {
        const [oid, ref] = line.split('\t');
        return [ref, oid] as const;
      }),
  );
  if (remote.get('refs/heads/main') !== sha) throw new Error('The dispatch commit is no longer the tip of main');
  const ref = `refs/tags/${tag}`;
  const target = remote.get(`${ref}^{}`) ?? remote.get(ref); // Peel annotated tags.
  if (target !== undefined && target !== sha) throw new Error(`Tag ${tag} points to another commit`);
  if (!releases.length) return target === undefined ? 'create tag' : 'create release';
  const expected = { name: tag, body, draft: false, prerelease: false, target_commitish: sha };
  if (target !== sha || !isDeepStrictEqual(releases, [expected])) throw new Error(`Conflicting release for ${tag}`);
  return 'done';
}

/** Polls `read` until `expected` or `attempts` are exhausted, absorbing brief GitHub API propagation lag after POST. */
export async function waitForStep<T extends string>(
  read: () => T,
  expected: T,
  options: { attempts?: number; delayMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  const { attempts = 5, delayMs = 1500, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)) } = options;
  let current = read();
  for (let attempt = 1; current !== expected && attempt < attempts; attempt += 1) {
    await sleep(delayMs);
    current = read();
  }
  return current;
}

async function publish() {
  const { GITHUB_SHA: sha, GITHUB_REF, GITHUB_REF_PROTECTED, GITHUB_EVENT_NAME } = process.env;
  const cmd = (program: string, ...args: string[]) => run(program, args, process.cwd());
  if (
    GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
    GITHUB_REF !== 'refs/heads/main' ||
    GITHUB_REF_PROTECTED !== 'true' ||
    sha !== cmd('git', 'rev-parse', 'HEAD').trim() ||
    !sha
  ) {
    throw new Error('Expected the exact dispatch commit from protected main');
  }
  const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
  const body = releaseNotes(version, readFileSync('CHANGELOG.md', 'utf8'));
  const tag = `v${version}`;
  const ref = `refs/tags/${tag}`;
  const api = (...args: string[]) => cmd('gh', 'api', ...args);
  const state = () => {
    const refs = cmd('git', 'ls-remote', 'origin', 'refs/heads/main', ref, `${ref}^{}`);
    // List with the write token: drafts also reserve a release and must not be overwritten.
    const rows = api(
      '--paginate',
      'repos/{owner}/{repo}/releases?per_page=100',
      '--jq',
      `.[] | select(.tag_name == "${tag}") | {name, body, draft, prerelease, target_commitish} | @json`,
    ).trim();
    return nextStep(sha, tag, body, refs, rows ? rows.split('\n').map((row): unknown => JSON.parse(row)) : []);
  };
  let step = state();
  if (step === 'create tag') {
    // POST only: if another publisher creates the tag first, stop instead of moving it.
    api('--method', 'POST', 'repos/{owner}/{repo}/git/refs', '-f', `ref=${ref}`, '-f', `sha=${sha}`);
    step = await waitForStep(state, 'create release');
  }
  if (step === 'create release') {
    api(
      '--method',
      'POST',
      'repos/{owner}/{repo}/releases',
      '-f',
      `tag_name=${tag}`,
      '-f',
      `target_commitish=${sha}`,
      '-f',
      `name=${tag}`,
      '-f',
      `body=${body}`,
      '-F',
      'draft=false',
      '-F',
      'prerelease=false',
    );
    step = await waitForStep(state, 'done');
  }
  if (step !== 'done') throw new Error(`Could not verify the release for ${tag}`);
  console.log(`Verified ${tag} at ${sha}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await publish();
