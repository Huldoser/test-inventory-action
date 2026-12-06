import { expect, it } from 'vitest';
import { releaseNotes, nextStep, waitForStep } from '../scripts/release.ts';

const changelog =
  '# test-inventory-action\n\n## 0.4.0\n\n### Minor Changes\n\n- Report options tests.\n\n## 0.3.1\n\n- Previous release.';

it('takes only the newest changelog section matching the manifest version', () => {
  expect(releaseNotes('0.4.0', changelog)).toBe('### Minor Changes\n\n- Report options tests.');
});

it.each([
  ['0.3.1', changelog],
  ['v0.4.0', changelog],
  ['0.4.0', '## 0.4.0\n\n## 0.3.1\nOlder notes'],
  ['0.4.0', changelog + '\n## 0.4.0\nDuplicate'],
])('rejects an invalid manifest or changelog', (version, notes) => {
  expect(() => releaseNotes(version, notes)).toThrow();
});

const sha = '1'.repeat(40);
const other = '2'.repeat(40);
const tag = 'v0.4.0';
const body = 'Report options tests.';
const main = `${sha}\trefs/heads/main\n`;
const ref = `refs/tags/${tag}`;
const tagged = `${main}${sha}\t${ref}\n`;
const published = { name: tag, body, draft: false, prerelease: false, target_commitish: sha };
const plan = (refs: string, releases: unknown[] = []) => nextStep(sha, tag, body, refs, releases);

it('creates only the missing objects and accepts a matching published release', () => {
  expect(plan(main)).toBe('create tag');
  expect(plan(tagged)).toBe('create release');
  expect(plan(`${main}${other}\t${ref}\n${sha}\t${ref}^{}\n`, [published])).toBe('done');
});

it('refuses stale main, a conflicting tag, an orphan release or conflicting release metadata', () => {
  expect(() => plan(main.replace(sha, other))).toThrow(/main/);
  expect(() => plan(`${main}${other}\t${ref}\n`)).toThrow(/tag/i);
  expect(() => plan(main, [published])).toThrow(/release/i);
  for (const change of [
    { draft: true },
    { prerelease: true },
    { body: 'Other' },
    { name: 'Other' },
    { target_commitish: other },
  ]) {
    expect(() => plan(tagged, [{ ...published, ...change }])).toThrow(/release/i);
  }
  expect(() => plan(tagged, [published, published])).toThrow(/release/i);
});

it('retries verification until the expected release state settles or attempts are exhausted', async () => {
  const sleeps: number[] = [];
  const sleep = (ms: number) => {
    sleeps.push(ms);
    return Promise.resolve();
  };
  expect(await waitForStep(() => 'done', 'done', { attempts: 3, delayMs: 10, sleep })).toBe('done');
  expect(sleeps).toEqual([]);

  const states = ['create release', 'create release', 'done'] as const;
  let index = 0;
  expect(await waitForStep(() => states[index++], 'done', { attempts: 4, delayMs: 25, sleep })).toBe('done');
  expect(sleeps).toEqual([25, 25]);

  sleeps.length = 0;
  expect(await waitForStep(() => 'create release', 'done', { attempts: 3, delayMs: 5, sleep })).toBe('create release');
  expect(sleeps).toEqual([5, 5]);
});
