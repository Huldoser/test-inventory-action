# AGENTS.md

Notes for coding agents working in this repository.

## Commands

- `npm ci --ignore-scripts` to install, Node.js 22.12 or newer.
- `npm test` runs the tests; `npm run coverage` must report 100% for every file in `src/`.
- `npm run typecheck`, `npm run lint` and `npm run format:check` must pass.
- `npm run build` after any change to `src/`, and commit `dist/`: the action runs the committed JavaScript, and CI
  fails when `dist/` isn't what the sources build.

## Layout

- `action.yml`: the composite action. It checks the Node.js version and runs the self-contained `dist/bin.js` (bundled
  by `scripts/build.ts` alongside `dist/parser.wasm32-wasip1.wasm`), with no runtime `npm ci`, no `gh` CLI and no
  `uses:` of other actions.
- `src/discover.ts` finds a repository's runners and possible test files (including configured `test-packages`);
  `src/scan.ts` scans one revision in two passes and reconciles ownership: first what the runner configs collect, then
  the candidate files that none of them collected; `src/statuses.ts` decides which refused files are reported as won't
  run.
- `src/guardrails.ts` compares runner configs and `package.json` scripts, and `src/workflow-guardrails.ts` GitHub Actions
  steps, for settings that let a test run pass with less.
- `src/sections.ts` compares base and head in a single diff pass per runner and sorts findings into sections;
  `src/render.ts` writes the Markdown; `src/annotations.ts` formats escaped inline GitHub Actions workflow annotations;
  `src/sarif.ts` formats aligned diff findings and uncollected files as SARIF 2.1.0.
- `src/report.ts` checks the report (including `failedOn`) the comment step reads; `src/github.ts` is the REST client
  (including artifact ZIP download) backed by `src/zip.ts`; `src/main.ts` holds `scan`, `comment` and
  `scan-and-comment`.
- `tests/golden/comment.md`: the comment for a realistic pull request, updated only with
  `npx vitest run tests/render.test.ts -u` and reviewed.

## Conventions that are easy to get wrong

- By default (`fail-on: ''`), the action never fails a check because of what it finds; teams opt in via `fail-on` or gate on outputs themselves. `mode: scan-and-comment` is available for single-workflow private repos without untrusted forks.
- Everything from the scanned project, such as titles, paths, conditions and reasons, reaches Markdown only through
  `text()` or `code()` in `src/render.ts`, and into a table only through `table()`, which escapes the `|` that would
  end a cell.
- The comment step treats `report.json` as untrusted: a fork's workflow writes it. `parseReport` checks every field,
  and the comment is posted only when the pull request is at the commit the scan ran on.
- A guardrail is reported only when the source shows it got weaker. When a setting may have moved, been renamed, or come
  from a preset or variable, say nothing: a false alarm costs more than a miss.
- `discover.ts` skips example, fixture, template, mock and benchmark folders only when it looks for candidate files.
  Tests there that a runner config collects are still scanned.
- `working-directory` comes from the workflow, but the folder it names comes from the pull request: check its real path in
  both head and base. Ignore globs go to every scan.
- When the scan times out it writes zero outputs, so with `fail-on` set it must fail the step.
- Inputs reach scripts through `env:`, never `${{ }}` inside `run:`.
- Test examples use the made-up trading app. No toy titles.
