import type { RevisionScan } from './scan.ts';
import type { GateKey, Sections } from './section-utils.ts';

/** Maximum inline GitHub Actions workflow annotations emitted per scan run. */
export const ANNOTATION_LIMIT = 25;

interface Candidate {
  level: 'error' | 'warning';
  file: string;
  line?: number;
  endLine?: number;
  title: string;
  message: string;
}

function escapeData(value: string): string {
  return value.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
}

function escapeProperty(value: string): string {
  return escapeData(value).replaceAll(':', '%3A').replaceAll(',', '%2C');
}

function formatCommand(item: Candidate): string {
  const properties = [
    `file=${escapeProperty(item.file)}`,
    ...(item.line !== undefined ? [`line=${item.line}`] : []),
    ...(item.endLine !== undefined ? [`endLine=${item.endLine}`] : []),
    `title=${escapeProperty(item.title)}`,
  ].join(',');
  return `::${item.level} ${properties}::${escapeData(item.message)}`;
}

/**
 * Formats actionable pull request findings as escaped GitHub Actions workflow commands (`::error` for `.only` and
 * triggered `fail-on` gates, `::warning` for other actionable findings), capped at 25 annotations with errors first.
 */
export function buildAnnotations(sections: Sections, head: RevisionScan, failedOn: readonly GateKey[] = []): string[] {
  const endLines = new Map<string, number>();
  for (const inventory of Object.values(head.inventories)) {
    for (const test of inventory.tests) {
      const key = `${test.relativeFilePath}:${test.lineStart}`;
      const current = endLines.get(key) ?? test.lineStart;
      if (test.lineEnd > current) endLines.set(key, test.lineEnd);
    }
  }
  const endOf = (file: string, line: number) => endLines.get(`${file}:${line}`) ?? line;
  const failed = new Set<GateKey>(failedOn);
  const levelOf = (gate: GateKey): 'error' | 'warning' =>
    gate === 'focused' || failed.has(gate) ? 'error' : 'warning';

  const candidates: Candidate[] = [];
  for (const item of sections.focused) {
    candidates.push({
      level: levelOf('focused'),
      file: item.file,
      line: item.line,
      endLine: endOf(item.file, item.line),
      title: 'Focused test (.only)',
      message: `${item.name} is marked .only and can skip the rest of the suite in CI.`,
    });
  }
  for (const entry of sections.wontRun) {
    const prefix = entry.change === 'new' ? 'New' : 'Previously collected';
    const noun = entry.tests === 1 ? 'test' : 'tests';
    const collector = entry.config ?? 'any runner configuration';
    candidates.push({
      level: levelOf('wont-run'),
      file: entry.file,
      line: 1,
      endLine: 1,
      title: "Tests won't run",
      message: `${prefix} test file (${entry.tests} ${noun}) is not collected by ${collector}.`,
    });
  }
  for (const item of sections.assertsNothing) {
    const noun = item.from === 1 ? 'assertion' : 'assertions';
    candidates.push({
      level: levelOf('asserts-nothing'),
      file: item.file,
      line: item.line,
      endLine: endOf(item.file, item.line),
      title: 'No assertions left',
      message: `${item.name} had ${item.from} ${noun} and now has none.`,
    });
  }
  for (const item of sections.vacuousAssertions) {
    const noun = item.count === 1 ? 'assertion' : 'assertions';
    candidates.push({
      level: levelOf('vacuous-assertions'),
      file: item.file,
      line: item.line,
      endLine: endOf(item.file, item.line),
      title: 'Vacuous assertion',
      message: `${item.name} has ${item.count} vacuous ${noun} that always pass.`,
    });
  }
  for (const item of sections.ineffectiveAssertions) {
    const noun = item.count === 1 ? 'assertion' : 'assertions';
    candidates.push({
      level: levelOf('ineffective-assertions'),
      file: item.file,
      line: item.line,
      endLine: endOf(item.file, item.line),
      title: "Assertion can't fail",
      message: `${item.name} has ${item.count} ${noun} that cannot fail the test.`,
    });
  }
  for (const item of sections.weakenedAssertions) {
    candidates.push({
      level: levelOf('weakened-assertions'),
      file: item.file,
      line: item.line,
      endLine: endOf(item.file, item.line),
      title: 'Weakened assertions',
      message: `${item.name} checks less than before: specific assertions ${item.specificFrom} -> ${item.specificTo}, weak assertions ${item.weak}.`,
    });
  }
  for (const item of sections.unawaitedAssertions) {
    const noun = item.count === 1 ? 'assertion' : 'assertions';
    candidates.push({
      level: levelOf('unawaited-assertions'),
      file: item.file,
      line: item.line,
      endLine: endOf(item.file, item.line),
      title: 'Unawaited async assertion',
      message: `${item.name} has ${item.count} unawaited async ${noun}.`,
    });
  }
  for (const group of sections.turnedOff) {
    const reason = group.reason === null ? '' : `: ${group.reason}`;
    for (const item of group.tests) {
      const label = item.count > 1 ? `${item.name} (${item.count} tests)` : item.name;
      candidates.push({
        level: levelOf('turned-off'),
        file: item.file,
        line: item.line,
        endLine: endOf(item.file, item.line),
        title: 'Test turned off',
        message: `${label} is now ${group.state}${reason}.`,
      });
    }
  }
  for (const item of sections.fixedWaits) {
    const wait =
      item.perTestMs > 0 && item.hasNonLiteral
        ? `${item.perTestMs}ms + dynamic`
        : item.hasNonLiteral
          ? 'dynamic'
          : `${item.perTestMs}ms`;
    candidates.push({
      level: levelOf('fixed-waits'),
      file: item.file,
      line: item.line,
      endLine: endOf(item.file, item.line),
      title: 'Fixed wait',
      message: `${item.name} introduces or increases a fixed wait (${wait}).`,
    });
  }
  for (const item of sections.guardrails) {
    candidates.push({
      level: levelOf('guardrails'),
      file: item.file,
      ...(item.line > 0 ? { line: item.line, endLine: item.line } : {}),
      title: 'Guardrail weakened',
      message: `${item.reason}.`,
    });
  }
  for (const pair of sections.copiedBodies) {
    candidates.push({
      level: levelOf('copied-bodies'),
      file: pair.added.file,
      line: pair.added.line,
      endLine: endOf(pair.added.file, pair.added.line),
      title: 'Duplicate test body',
      message: `${pair.added.name} has the same callback body as ${pair.existing.name} (${pair.existing.file}:${pair.existing.line}).`,
    });
  }
  for (const item of sections.addedEmpty) {
    candidates.push({
      level: levelOf('added-empty'),
      file: item.file,
      line: item.line,
      endLine: endOf(item.file, item.line),
      title: 'Empty test callback',
      message: `${item.name} has an empty callback.`,
    });
  }
  // `removed` line numbers come from the base file and can point to a different test or past EOF on a shortened HEAD
  // file, so emit a file-level annotation without `line=` / `endLine=`.
  for (const item of sections.removed) {
    candidates.push({
      level: levelOf('removed'),
      file: item.file,
      title: 'Removed test',
      message: `${item.name} was removed.`,
    });
  }
  if (failed.has('added-without-assertions')) {
    for (const item of sections.addedWithoutAssertions) {
      candidates.push({
        level: 'error',
        file: item.file,
        line: item.line,
        endLine: endOf(item.file, item.line),
        title: 'Callback without runtime assertions',
        message: `${item.name} has no recognized runtime assertion calls.`,
      });
    }
  }

  const errors = candidates.filter((item) => item.level === 'error');
  const warnings = candidates.filter((item) => item.level === 'warning');
  return [...errors, ...warnings].slice(0, ANNOTATION_LIMIT).map(formatCommand);
}
