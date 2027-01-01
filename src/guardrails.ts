import { stripCodeComments } from './comments.ts';
export { stripCodeComments };
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { InventoryDiff } from 'test-inventory';
import { ignoreMatcher, SKIPPED_FOLDERS } from './discover.ts';
import type { RevisionScan } from './scan.ts';
import type { GuardrailSectionKind, SectionGuardrail } from './section-utils.ts';
import {
  masksFailure,
  passesWithoutTests,
  stripHashComments,
  testCommands,
  workflowGuardrails,
} from './workflow-guardrails.ts';

const CONFIG_NAME =
  /^(?:(playwright|vitest|vite|jest|cypress)(?:[.-]\w+)*\.config(?:\.\w+)*\.(?:[cm]?[jt]s|json)|(wdio)(?:[.-]\w+)*\.conf(?:\.\w+)*\.[cm]?[jt]s|\.(mocha|ny|c8)c?rc(?:\.(?:[cm]?js|ya?ml|jsonc?))?|(bunfig)\.toml|(package)\.json)$/;
const COVERAGE_METRICS = ['lines', 'functions', 'branches', 'statements'];
/** The settings of each runner's config that hold its retries. */
const RETRY_SETTINGS: Record<string, RegExp> = {
  playwright: /(?:^|\.)retries$/,
  vitest: /(?:^|\.)test\.retry$/,
  vite: /(?:^|\.)test\.retry$/,
  cypress: /(?:^|\.)retries(?:\.runMode)?$/,
  wdio: /(?:^|\.)(?:specFileRetries|mochaOpts\.retries)$/,
  mocha: /(?:^|\.)retries$/,
  bunfig: /^test\.retry$/,
  package: /^mocha\.retries$/,
};
const FORBID_ONLY = /(?:^|\.)(?:forbidOnly|forbid-only)$/;
const ALLOW_ONLY = /(?:^|\.)allowOnly$/;
/** What makes a config take settings from somewhere else, where the text of the file alone doesn't show them. */
const COMPOSES = /\.\.\.(?!devices\b)|\bmergeConfig\b|\bextends?\b|\bpreset\b/g;

/** The longest reason a finding gives, as a script's or threshold's name in it can have any length. */
const REASON_LIMIT = 200;

/** The deepest setting read and the longest key kept, so that a config can't make the scan run out of memory. */
const [DEPTH_LIMIT, KEY_LIMIT] = [12, 200];

/** A setting as the config writes it: its value's source and its line. */
interface Setting {
  value: string;
  line: number;
}
type Settings = Map<string, Setting[]>;

function lineAt(text: string, index: number): number {
  let line = 1;
  for (let at = text.indexOf('\n'); at !== -1 && at < index; at = text.indexOf('\n', at + 1)) line++;
  return line;
}

/** The source of the value that starts at `index`, up to the comma, bracket or semicolon that ends it. */
function valueAt(text: string, index: number): string {
  let depth = 0;
  let end = index;
  for (; end < text.length && end < index + 200; end++) {
    const character = text[end];
    if ('([{'.includes(character)) depth++;
    else if (')]}'.includes(character) && --depth < 0) break;
    else if (depth === 0 && ',;'.includes(character)) break;
  }
  return text.slice(index, end).trim();
}

/**
 * The settings an object-like config writes, by the keys that lead to them, as in `test.coverage.thresholds.lines`. It
 * reads the text rather than run the config, and the entries of a list, such as projects, share its key.
 */
function objectSettings(text: string): Settings {
  const settings: Settings = new Map();
  const keys: string[] = [];
  let key = '';
  let [line, lineStart] = [1, 0];
  const tokens =
    /(?:"((?:\\[^]|[^"\\\n])*)"?|'((?:\\[^]|[^'\\\n])*)'?|([\w$-]+))(\s*:)?|`(?:\\[^]|[^`\\])*`?|[{}[\],]/g;
  for (const match of text.matchAll(tokens)) {
    const [token, double, single, bare, colon] = match;
    if (token === '{' || token === '[') {
      keys.push(key);
      key = '';
    } else if (token === '}' || token === ']') {
      keys.pop();
      key = '';
    } else if (token === ',') key = '';
    else if (colon) {
      key = [double, single, bare].join('').slice(0, KEY_LIMIT);
      if (keys.length > DEPTH_LIMIT) continue;
      const name = [...keys, key].filter(Boolean).join('.');
      line += lineAt(text.slice(lineStart, match.index), Infinity) - 1;
      lineStart = match.index;
      const setting = { value: valueAt(text, match.index + token.length), line };
      const same = settings.get(name);
      if (same) same.push(setting);
      else settings.set(name, [setting]);
    }
  }
  return settings;
}

/** The settings a YAML or TOML config writes, one to a line, under the `[section]` they are in. */
function lineSettings(text: string): Settings {
  const settings: Settings = new Map();
  let section = '';
  for (const [index, line] of text.split('\n').entries()) {
    const header = /^\s*\[([\w.]+)\]\s*$/.exec(line);
    if (header) section = `${header[1]}.`;
    const entry = /^\s*["']?([\w-]+)["']?\s*[:=]\s*(\S.*)$/.exec(line);
    if (entry) settings.set(section + entry[1], [{ value: entry[2].trim(), line: index + 1 }]);
  }
  return settings;
}

/** A config or manifest of one revision. */
interface Config {
  runner: string;
  text: string;
  settings: Settings;
}

/** A config or manifest as a revision has it, read further only when the pull request changes it. */
interface ConfigFile {
  runner: string;
  source: string;
}

function parseConfig(file: string, { runner, source }: ConfigFile): Config {
  // `.nycrc` and `.mocharc` files without an extension hold JSON or YAML.
  const isLines = /\.(?:ya?ml|toml)$/.test(file) || /^\s*[\w-]+\s*:/.test(source);
  const text = isLines ? stripHashComments(source) : stripCodeComments(source);
  return { runner, text, settings: isLines ? lineSettings(text) : objectSettings(text) };
}

/** The runner configs and manifests below a folder, by their path from the repository root; links are left out. */
function configsIn(root: string, scopeDir: string, isIgnored: (file: string) => boolean): Map<string, ConfigFile> {
  const configs = new Map<string, ConfigFile>();
  const walk = (folder: string) => {
    for (const entry of readdirSync(path.join(root, scopeDir, folder), { withFileTypes: true })) {
      const relative = path.posix.join(folder, entry.name);
      if (isIgnored(relative)) continue;
      if (entry.isDirectory()) {
        if (!SKIPPED_FOLDERS.has(entry.name) && !entry.name.startsWith('.')) walk(relative);
        continue;
      }
      const name = entry.isFile() && CONFIG_NAME.exec(entry.name);
      if (!name) continue;
      const file = path.posix.join(scopeDir, relative);
      const source = readFileSync(path.join(root, file), 'utf8');
      configs.set(file, { runner: name.slice(1).find(Boolean) as string, source });
    }
  };
  // A pull request may add or delete the scanned folder.
  if (existsSync(path.join(root, scopeDir))) walk('');
  return configs;
}

const matching = (config: Config, name: RegExp): [string, Setting[]][] =>
  [...config.settings].filter(([key]) => name.test(key));

/** Coverage thresholds by where they apply, as in `global.lines`; null for one the text doesn't give as a number. */
function thresholdsOf({ runner, settings }: Config): Map<string, { value: number | null; line: number }> {
  const thresholds = new Map<string, { value: number | null; line: number }>();
  if (runner === 'bunfig') {
    const threshold = settings.get('test.coverageThreshold')?.[0];
    const reporter = settings.get('test.coverageReporter')?.[0].value;
    if (
      !threshold ||
      settings.get('test.coverage')?.[0].value !== 'true' ||
      (reporter && !/['"]text['"]/.test(reporter))
    )
      return thresholds;
    const { value, line } = threshold;
    const add = (metric: string, ratio: string) => {
      if (/^(?:0(?:\.\d+)?|1(?:\.0+)?)$/.test(ratio))
        thresholds.set(metric, { value: Number((Number(ratio) * 100).toPrecision(15)), line });
    };
    if (value.startsWith('{') && value.endsWith('}')) {
      for (const entry of value.slice(1, -1).split(',')) {
        const pair = /^\s*(lines|functions)\s*=\s*(\S+)\s*$/.exec(entry);
        if (pair) add(pair[1], pair[2]);
      }
    } else add('overall', value);
    return thresholds;
  }
  for (const [key, entries] of settings) {
    const parts = key.split('.');
    const at = parts.findIndex((part) => part === 'thresholds' || part === 'coverageThreshold');
    const isCoverageTool = runner === 'ny' || runner === 'c8' || /^(?:nyc|c8)\./.test(key);
    if (at === -1 && !isCoverageTool) continue;
    const name = parts.at(-1) as string;
    const scope = isCoverageTool ? [] : parts.slice(at + 1, -1);
    for (const { value, line } of entries) {
      const number = /^-?\d+(?:\.\d+)?$/.test(value) ? Number(value) : null;
      if (COVERAGE_METRICS.includes(name)) thresholds.set([...scope, name].join('.'), { value: number, line });
      else if (name === '100' && value === 'true')
        for (const metric of COVERAGE_METRICS) thresholds.set([...scope, metric].join('.'), { value: 100, line });
    }
  }
  return thresholds;
}

/**
 * The most retries a config sets anywhere, the higher of the two for `process.env.CI ? 2 : 0`; null when its text
 * doesn't say.
 */
function retriesOf(config: Config): { count: number; line: number } | null {
  const name = RETRY_SETTINGS[config.runner] as RegExp | undefined;
  let most = { count: 0, line: 1 };
  if (!name) return most;
  for (const [key, entries] of matching(config, name)) {
    // Cypress gives the retries of `cypress run` in an object, whose own keys are read.
    if (config.settings.has(`${key}.runMode`)) continue;
    for (const { value, line } of entries) {
      const [, only, first, second] = /^(?:(\d+)|[^?:]+\?\s*(\d+)\s*:\s*(\d+))$/.exec(value) ?? [];
      const count = only ? Number(only) : Math.max(Number(first), Number(second));
      if (Number.isNaN(count)) return null;
      if (count > most.count) most = { count, line };
    }
  }
  return most;
}

/** Coverage thresholds that a script gives a runner or coverage tool as flags. */
const THRESHOLD_FLAG =
  /--(?:test-coverage-|coverage\.thresholds?\.)?(?:lines|functions|branches|statements)\b|--(?:check-coverage|coverageThreshold)\b/;

const composes = (config: Config) => [...config.text.matchAll(COMPOSES)].length;
/** The line of the first match, for a finding about something that is no longer there. */
function lineOf(text: string, pattern: RegExp): number {
  return lineAt(text, Math.max(0, text.search(pattern)));
}

const FORBID_ONLY_FLAG = /--(?:test-)?forbid-only\b/;
const hasForbidOnly = (config: Config) =>
  matching(config, FORBID_ONLY).some(([, entries]) => entries.some(({ value }) => value !== 'false'));
/** Whether a config, or a script of a manifest, forbids `.only`. */
const setsForbidOnly = (config: Config) =>
  hasForbidOnly(config) || (config.runner === 'package' && FORBID_ONLY_FLAG.test(config.text));

type Push = (kind: GuardrailSectionKind, file: string, line: number, reason: string) => void;

function compareConfig(file: string, was: Config, now: Config | undefined, others: Config[], push: Push): void {
  // A setting that is gone may come from a file the config newly reads, which its text doesn't show.
  const mayInherit = now !== undefined && composes(now) > composes(was);

  const before = thresholdsOf(was);
  const after = now ? thresholdsOf(now) : new Map<string, never>();
  const elsewhere = others.map(thresholdsOf);
  const unread = now !== undefined && after.size === 0 && /\b(?:thresholds|coverageThreshold)\b/.test(now.text);
  for (const [name, { value: old }] of before) {
    if (old === null) continue;
    const label = (value: number) =>
      value < 0 ? `${-value} uncovered` : was.runner === 'bunfig' ? `${value}%` : String(value);
    const found = after.get(name);
    if (found) {
      // Below zero, Jest and Vitest count the uncovered lines allowed, which doesn't compare with a percentage.
      if (found.value !== null && found.value < old && found.value < 0 === old < 0)
        push(
          'coverage-lowered',
          file,
          found.line,
          `Lowered the ${name} coverage threshold from ${label(old)} to ${label(found.value)}`,
        );
      continue;
    }
    if (was.runner === 'bunfig') continue;
    const moved =
      [...others, now].some((config) => config?.runner === 'package' && THRESHOLD_FLAG.test(config.text)) ||
      elsewhere.some((config) => config.has(name) && (config.get(name)?.value ?? old) >= old);
    if (mayInherit || unread || moved) continue;
    const line = now ? lineOf(now.text, /\b(?:thresholds|coverageThreshold|coverage)\b/) : 0;
    push('coverage-lowered', file, line, `Removed the ${name} coverage threshold of ${label(old)}`);
  }
  if (!now) return;

  const off = matching(now, FORBID_ONLY).flatMap(([, entries]) => entries.filter(({ value }) => value === 'false'));
  if (hasForbidOnly(was) && !setsForbidOnly(now)) {
    if (off.length > 0) push('forbid-only-disabled', file, off[0].line, 'Set forbidOnly to false');
    // It may still be written as a shorthand property, or set by another config or by a flag in a script.
    else if (!mayInherit && !/\bforbidOnly\b/.test(now.text) && !others.some(setsForbidOnly))
      push('forbid-only-disabled', file, 1, 'Removed forbidOnly');
  }
  const allowed = (config: Config) =>
    matching(config, ALLOW_ONLY).flatMap(([, entries]) => entries.filter(({ value }) => value === 'true'));
  if (allowed(now).length > 0 && allowed(was).length === 0)
    push('forbid-only-disabled', file, allowed(now)[0].line, 'Set allowOnly to true');

  const [old, next] = [retriesOf(was), retriesOf(now)];
  // Without retries of its own, a config that reads others may already have had some.
  if (old && next && next.count > old.count && !(old.count === 0 && composes(was) > 0))
    push('retries-raised', file, next.line, `Raised test retries from ${old.count} to ${next.count}`);
}

/** Words of a command that may still run tests, through another runner, a task runner or a script. */
const MAY_RUN_TESTS =
  /test|spec|e2e|check|verify|\b(?:ava|tap|uvu|karma|turbo|nx|lerna|wireit|moon|make|just|gulp|grunt|run-[sp]|npm-run-all)\b|\.(?:[cm]?[jt]s|sh)\b/i;

/** The scripts of a manifest by name; none for one that can't be parsed. */
function scriptsOf(config: Config): Map<string, string> {
  try {
    const { scripts } = JSON.parse(config.text) as { scripts?: Record<string, unknown> };
    return new Map(
      Object.entries(scripts ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    );
  } catch {
    return new Map();
  }
}

const isNoop = (command: string) => /^\s*(?:true|:|exit\s+0|echo\b[^|&;]*)?\s*$/.test(command);

function compareScripts(file: string, was: Config, now: Config, others: Config[], push: Push): void {
  const after = scriptsOf(now);
  const commands = [...after.values()];
  const from = Math.max(0, now.text.search(/"scripts"\s*:/));
  for (const [name, old] of scriptsOf(was)) {
    if (!/^test$|^test:|:test$/.test(name) || isNoop(old)) continue;
    const command = after.get(name);
    const line = lineAt(now.text, Math.max(from, now.text.indexOf(JSON.stringify(name), from)));
    if (command === undefined) {
      // Under a new name, or as part of another script, the same command still runs.
      if ((name === 'test' || testCommands(old).length > 0) && !commands.some((other) => other.includes(old)))
        push('script-weakened', file, line, `Removed the "${name}" script`);
      continue;
    }
    if (isNoop(command)) push('script-weakened', file, line, `The "${name}" script no longer runs anything`);
    else if (testCommands(old).length > 0 && testCommands(command).length === 0 && !MAY_RUN_TESTS.test(command))
      push('script-weakened', file, line, `The "${name}" script no longer runs tests`);
    if (masksFailure(command) && !masksFailure(old))
      push('script-weakened', file, line, `The "${name}" script passes when its tests fail (|| true)`);
    if (passesWithoutTests(command) && !passesWithoutTests(old))
      push('script-weakened', file, line, `The "${name}" script passes when it finds no tests (--passWithNoTests)`);
    if (FORBID_ONLY_FLAG.test(old) && !setsForbidOnly(now) && !others.some(setsForbidOnly))
      push('forbid-only-disabled', file, line, `Removed --forbid-only from the "${name}" script`);
  }
}

/** Retries a config raised for tests that didn't change, by the config, as one it extends may be what sets them. */
function raisedRetries(base: RevisionScan, head: RevisionScan, diffs: readonly InventoryDiff[]) {
  const configs = (scan: RevisionScan) =>
    new Map(
      Object.values(scan.inventories).flatMap(({ files }) => files.map((file) => [file.relativeFilePath, file.config])),
    );
  const [before, after] = [configs(base), configs(head)];
  const raised = new Map<string, [number, number]>();
  for (const { before: was, after: now } of diffs.flatMap((diff) => diff.changes)) {
    if (now?.retriesSource !== 'config' || now.retries === null || was === null) continue;
    // Without a number, a null source says no retries were set, and any other that the scan can't tell how many.
    if (was.retries === null && was.retriesSource !== null) continue;
    const config = after.get(now.relativeFilePath);
    const old = was.retries ?? 0;
    if (before.get(was.relativeFilePath) !== config || now.retries <= old) continue;
    if (config && now.retries > (raised.get(config)?.[1] ?? 0)) raised.set(config, [old, now.retries]);
  }
  return raised;
}

export interface GuardrailOptions {
  /** The scanned folder, from the repository root; `''` for the root itself. */
  scopeDir?: string;
  /** The `ignore` input's globs, from the scanned folder. */
  ignore?: readonly string[];
}

/**
 * Finds what a pull request loosens around the tests: retries raised, coverage thresholds lowered, `forbidOnly` turned
 * off, `package.json` test scripts that no longer fail, and GitHub Actions steps that no longer run tests or fail. It
 * reads text and runs nothing, so a setting it can't read, or that may have moved, isn't reported.
 */
export function detectGuardrails(
  base: RevisionScan,
  head: RevisionScan,
  diffs: readonly InventoryDiff[],
  { scopeDir = '', ignore }: GuardrailOptions = {},
): SectionGuardrail[] {
  const findings: SectionGuardrail[] = [];
  const push: Push = (kind, file, line, reason) => {
    findings.push({
      kind,
      file,
      line,
      reason: reason.length > REASON_LIMIT ? `${reason.slice(0, REASON_LIMIT)}…` : reason,
    });
  };
  const isIgnored = ignoreMatcher(ignore);
  const [before, after] = [base.root, head.root].map((root) => configsIn(root, scopeDir, isIgnored));
  // The configs the pull request adds or edits, where a setting that is gone from another may have moved to.
  const edited = new Map(
    [...after]
      .filter(([file, config]) => before.get(file)?.source !== config.source)
      .map(([file, config]) => [file, parseConfig(file, config)]),
  );
  for (const [file, config] of before) {
    const now = edited.get(file);
    if (!now && after.has(file)) continue;
    const manifest = path.posix.join(path.posix.dirname(file), 'package.json');
    // A config deleted with its whole package guards nothing that is left.
    if (!now && before.has(manifest) && !after.has(manifest)) continue;
    const was = parseConfig(file, config);
    const others = [...edited].filter(([other]) => other !== file).map(([, other]) => other);
    compareConfig(file, was, now, others, push);
    if (now?.runner === 'package') compareScripts(file, was, now, others, push);
  }
  const reported = new Set(findings.filter(({ kind }) => kind === 'retries-raised').map(({ file }) => file));
  for (const [config, [from, to]] of raisedRetries(base, head, diffs)) {
    if (!reported.has(config)) push('retries-raised', config, 1, `Raised test retries from ${from} to ${to}`);
  }
  // Workflows run the whole repository's tests, so a scan of one folder can't say which of their steps it is about.
  if (scopeDir === '') {
    for (const { file, line, reason } of workflowGuardrails(base.root, head.root, isIgnored))
      push('workflow-weakened', file, line, reason);
  }
  return findings.sort(
    (a, b) =>
      a.file.localeCompare(b.file, 'en') ||
      a.line - b.line ||
      a.kind.localeCompare(b.kind, 'en') ||
      a.reason.localeCompare(b.reason, 'en'),
  );
}
