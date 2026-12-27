import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const FOLDER = '.github/workflows';
/** A command that runs tests: a runner itself, or a package script or task named `test`. */
const TEST_COMMAND =
  /\b(?:npm|pnpm|yarn|bun)(?:\s+-\S+){0,10}\s+(?:run\s+)?test(?::[\w:-]+)?(?![\w-])|\b(?:turbo|nx)\s+(?:run\s+)?test(?![\w-])|\b(?:playwright\s+test|cypress\s+run|vitest|jest|mocha|jasmine|wdio)(?![\w-])|\bnode\s(?:[^\n]{0,500}\s)?--test\b/;
const INSTALLS = /\b(?:npm|pnpm|yarn|bun)\s+(?:install|i|add|ci)\b/;
/** A line that may run tests in a way `TEST_COMMAND` doesn't know, such as a script or a workflow of the repository. */
const MAY_RUN_TESTS = /test|spec|e2e|check|verify|\bci\b|uses:\s*\.\//i;

/** The test commands in a line of shell, each without its runner's options, so that an edited one is still the same. */
export function testCommands(line: string): string[] {
  return line
    .split(/&&|[;|]/)
    .filter((part) => !INSTALLS.test(part) && !/^\s*(?:echo|printf)\b/.test(part))
    .flatMap((part) => TEST_COMMAND.exec(part)?.[0] ?? [])
    .map((command) => (command.startsWith('node') ? 'node --test' : command.replace(/\s+/g, ' ')));
}

/** Whether a command passes when its tests fail: `|| true` after the tests, with no `;` between the two. */
export function masksFailure(command: string): boolean {
  return command.split(/[;\n]/).some((part) => {
    const mask = part.search(/\|\|\s*(?:true|:|exit\s+0)(?![\w-])/);
    return mask !== -1 && testCommands(part.slice(0, mask)).length > 0;
  });
}

export const passesWithoutTests = (command: string) => /--(?:passWithNoTests|pass-with-no-tests)\b/.test(command);

/** Removes `#` comments from YAML or TOML, where a `#` starts one only at the start of a line or after a space. */
export function stripHashComments(source: string): string {
  return source.replace(/"(?:\\.|[^"\\\n])*"?|'[^'\n]*'|(^|\s)#[^\n]*/gm, (match, before?: string) => before ?? match);
}

/** What keeps a test command from failing its workflow. */
interface Weakness {
  reason: string;
  line: number;
}

/** A test command a workflow's step runs. */
interface TestRun {
  file: string;
  command: string;
  weakness: Weakness | null;
}

/** How a setting of a step or job lets its tests fail unseen, or not run; null for any other. */
function weakeningOf(setting: string, line: number): Weakness | null {
  if (/^continue-on-error\s*:\s*true$/.test(setting)) return { reason: 'now runs with continue-on-error: true', line };
  if (/^if\s*:\s*["']?(?:false|\$\{\{\s*false\s*\}\})["']?$/.test(setting))
    return { reason: 'is now turned off with if: false', line };
  return null;
}

/**
 * The test commands the steps of a workflow run, with what weakens each: a setting of its step or job, or its own
 * flags. It follows the indentation of `jobs`, a job's keys and the keys of its steps, which every block-style
 * workflow has.
 */
function testRuns(file: string, text: string): TestRun[] {
  const found: { command: string; own: Weakness | null; step: Partial<Weakness>; job: Partial<Weakness> }[] = [];
  let inJobs = false;
  let isRun = false;
  let jobIndent = 0;
  let keyIndent = 0;
  // Where the keys of the current step are; none between a job's keys and its first step.
  let stepIndent = Infinity;
  let job: Partial<Weakness> = {};
  let step: Partial<Weakness> = {};
  for (const [index, raw] of stripHashComments(text).split('\n').entries()) {
    let content = raw.trim();
    let indent = raw.length - raw.trimStart().length;
    if (content === '') continue;
    if (indent === 0) {
      inJobs = /^["']?jobs["']?\s*:/.test(content);
      jobIndent = 0;
      continue;
    }
    if (!inJobs) continue;
    jobIndent ||= indent;
    if (indent === jobIndent) {
      job = {};
      keyIndent = 0;
      continue;
    }
    keyIndent ||= indent;
    const dash = /^-\s+/.exec(content)?.[0];
    if (indent === keyIndent && !dash) {
      Object.assign(job, weakeningOf(content, index + 1));
      stepIndent = Infinity;
      isRun = false;
      continue;
    }
    if (dash && indent < stepIndent) {
      step = {};
      indent += dash.length;
      stepIndent = indent;
      content = content.slice(dash.length);
    }
    if (indent === stepIndent) {
      isRun = /^run\s*:/.test(content);
      Object.assign(step, weakeningOf(content, index + 1));
    }
    if (!isRun) continue;
    const reason = masksFailure(content)
      ? 'now passes when its tests fail (|| true)'
      : passesWithoutTests(content)
        ? 'now passes when it finds no tests (--passWithNoTests)'
        : null;
    for (const command of testCommands(content.replace(/^run\s*:/, '')))
      found.push({ command, own: reason === null ? null : { reason, line: index + 1 }, step, job });
  }
  const isWeakness = (value: Partial<Weakness> | null): value is Weakness => value?.reason !== undefined;
  return found.map(({ command, own, step, job }) => ({
    file,
    command,
    weakness: [own, step, job].find(isWeakness) ?? null,
  }));
}

/** The workflows of a revision by their path from the repository root, links left out. */
function workflowsIn(root: string, isIgnored: (file: string) => boolean): Map<string, string> {
  const folder = path.join(root, FOLDER);
  if (!existsSync(folder)) return new Map();
  return new Map(
    readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.ya?ml$/.test(entry.name))
      .map((entry) => `${FOLDER}/${entry.name}`)
      .filter((file) => !isIgnored(file))
      .sort()
      .map((file) => [file, readFileSync(path.join(root, file), 'utf8')]),
  );
}

/**
 * The test commands a pull request stops GitHub Actions from running, or lets fail unseen. Commands are counted across
 * all workflows, so one that moves to another job or file isn't reported, nor a new job that may fail.
 */
export function workflowGuardrails(
  baseRoot: string,
  headRoot: string,
  isIgnored: (file: string) => boolean,
): { file: string; line: number; reason: string }[] {
  const [before, after] = [baseRoot, headRoot].map((root) => workflowsIn(root, isIgnored));
  const [was, now] = [before, after].map((files) => [...files].flatMap(([file, text]) => testRuns(file, text)));
  const linesOf = (files: Map<string, string>) =>
    [...files.values()].flatMap((text) =>
      stripHashComments(text)
        .split('\n')
        .map((line) => line.trim()),
    );
  const known = new Set(linesOf(before));
  const commands = new Set(was.map((run) => run.command));
  // A new line may run the tests in a way the commands here don't show, so then none of them counts as removed.
  const replaced = linesOf(after).some(
    (line) =>
      !known.has(line) &&
      MAY_RUN_TESTS.test(line) &&
      /^(?:-\s+)?(?:run|uses)\s*:|^[^:]*$/.test(line) &&
      !/^(?:-\s+)?(?:run\s*:\s*)?(?:echo|printf)\b/.test(line) &&
      !testCommands(line).some((command) => commands.has(command)),
  );
  const findings: { file: string; line: number; reason: string }[] = [];
  for (const command of commands) {
    const [old, current] = [was, now].map((runs) => runs.filter((run) => run.command === command));
    const strong = (runs: TestRun[]) => runs.filter((run) => run.weakness === null).length;
    let lost = strong(old) - strong(current);
    const earlier = old.map((run) => `${run.file}\0${run.weakness?.reason}`);
    for (const { file, weakness } of current) {
      if (lost <= 0 || weakness === null) continue;
      const same = earlier.indexOf(`${file}\0${weakness.reason}`);
      if (same !== -1) {
        earlier.splice(same, 1);
        continue;
      }
      lost--;
      findings.push({ file, line: weakness.line, reason: `"${command}" ${weakness.reason}` });
    }
    if (lost <= 0 || replaced) continue;
    const countIn = (runs: TestRun[], file: string) => runs.filter((run) => run.file === file).length;
    // Every weakened run is counted above, so what is still lost is missing from a file.
    const from = old.find(({ file }) => countIn(old, file) > countIn(current, file)) as TestRun;
    const text = after.get(from.file);
    const line = text === undefined ? 0 : text.split('\n').findIndex((entry) => /^["']?jobs\b/.test(entry)) + 1;
    findings.push({ file: from.file, line, reason: `"${command}" is no longer run` });
  }
  return findings;
}
