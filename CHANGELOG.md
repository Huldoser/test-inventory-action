# test-inventory-action

## 0.11.0

### Minor Changes

- [#68](https://github.com/Huldoser/test-inventory-action/pull/68) [`cce1113`](https://github.com/Huldoser/test-inventory-action/commit/cce1113230dc8f41484076e207e8cd61621e944d) - Report weakened guardrails and assertions that can't fail, and scan part of a repository

  - New section and output `guardrails`: lower or removed coverage thresholds, `forbidOnly` turned off, more retries, and `package.json` test scripts or GitHub Actions steps that no longer run the tests or ignore their failure.
  - New section and output `ineffective-assertions`: new or added assertions after a `return` or `throw`, in a branch such as `if (false)`, or in a `try` that ignores the error. `weakened-assertions` still counts the ones that make a test check less than before.
  - `turned-off` now includes existing tests newly marked as expected to fail.
  - `fail-on` accepts both new outputs, and `any` includes them, so a check with `fail-on: any` can fail on more pull requests.
  - New inputs `working-directory`, to scan one folder of the repository, and `ignore`, to leave files out.
  - With `fail-on` set, a scan that passes `timeout-minutes` now fails the check. Before, it passed without any findings.
  - Repositories with several runners scan faster, as each runner first reads only the files its configs collect.
  - Test files in example, fixture, template, mock and benchmark folders are scanned only when a runner config collects them, and tests that a config collects from files with unusual names are now found.
  - A file that imports `bun:test` no longer hides other test files that no config collects.
  - Tests that a runner config collects belong to that runner, also when a `bunfig.toml` is next to it. Before, they were read as Bun tests.
  - Annotations for removed tests point to the file rather than to a line it no longer has.

### Patch Changes

- [#70](https://github.com/Huldoser/test-inventory-action/pull/70) [`63a245b`](https://github.com/Huldoser/test-inventory-action/commit/63a245b947abf27e5cbfa78f5dd9be5d936944a0) - Pin `test-inventory` `0.21.0` (with `oxc-parser` `0.165.0` and `minimatch` `^11.0.28`).

## 0.10.0

### Minor Changes

- [#62](https://github.com/Huldoser/test-inventory-action/pull/62) [`d70a414`](https://github.com/Huldoser/test-inventory-action/commit/d70a414bb73813d44617d4e9a89bfe7aaba6747f) - Use test-inventory 0.20.0. "Weakened assertions" now lists the tests that check less than before: a specific assertion was deleted, replaced with a broad one, or can no longer fail the test, such as after an early `return`. Merging assertions into one `toEqual()` or moving them to another test isn't reported. A test listed there, as vacuous or as unawaited is no longer listed under "Fewer assertions" as well. The SARIF file has the rules for assertions that can't fail, tests now expected to fail and raised retries.

  Scans of large repositories no longer run out of memory, as they could in 0.9.0.

## 0.9.0

### Minor Changes

- [#59](https://github.com/Huldoser/test-inventory-action/pull/59) [`37a7bcb`](https://github.com/Huldoser/test-inventory-action/commit/37a7bcb037cecbb4a2c73869dea7b1e56aa8bda8) - Pin `test-inventory` 0.19.0 and bundle it alongside `oxc-parser`'s WebAssembly binding into `dist/` so the action runs offline without runtime `npm ci` or `gh` CLI dependencies, download `report.json` artifacts directly over GitHub's REST API in `comment` mode without failing when no report was uploaded, emit inline GitHub Actions PR annotations in **Files changed**, record `fail-on` gates in `report.json` so PR comments reflect blocking failures, and fix multi-runner configless ownership ranking, `test-packages` discovery outside `tests/`, unlisted assertion-helper false positives and single-pass SARIF alignment.

## 0.8.0

### Minor Changes

- [#56](https://github.com/Huldoser/test-inventory-action/pull/56) [`354ffe3`](https://github.com/Huldoser/test-inventory-action/commit/354ffe33810f65e13c5f70dc83bb635341808501) - Pin `test-inventory` 0.18.0 (including Cypress 16.6 `testTimeout` and `oxc-parser` 0.163.0), add the `fixed-waits` PR comment section, output and `fail-on` gate for tests introducing or increasing hardcoded sleeps/waits across all 9 runners, add the `test-packages` input for custom test wrapper packages, and refresh dev dependencies.

## 0.7.0

### Minor Changes

- [#53](https://github.com/Huldoser/test-inventory-action/pull/53) [`078edf4`](https://github.com/Huldoser/test-inventory-action/commit/078edf4108f5ead5388936e95ad00eb7700f873e) - Delegate repository runner discovery in `discover()` to `test-inventory` 0.17.0's `discoverRunners()`, adding support for `package.json` `jest`/`mocha` keys, `optionalDependencies`, `node --test` / `bun test` scripts, `spec/support/jasmine.*`, `node.config.json`, and `bunfig.toml` `[test]`.

## 0.6.1

### Patch Changes

- Update pinned `test-inventory` to `0.17.0`.

## 0.6.0

### Minor Changes

- [#46](https://github.com/Huldoser/test-inventory-action/pull/46) [`a9c0b8a`](https://github.com/Huldoser/test-inventory-action/commit/a9c0b8a95b58ab2db8d81df354fed7c606f59de6) - Pin `test-inventory` `0.16.0`, add the `unawaited-assertions` PR comment section, output and `fail-on` gate for unawaited async assertions, and surface Core `0.16.0` unawaited-assertion and fixed-wait SARIF findings.

## 0.5.0

### Minor Changes

- [#42](https://github.com/Huldoser/test-inventory-action/pull/42) [`f12b551`](https://github.com/Huldoser/test-inventory-action/commit/f12b5512f6eb22d775bf9a6d35cabdfca3b0e76e) - - Pin `test-inventory` to `0.15.0`.
  - Add optional `assertion-helpers` input so custom assertion helpers (bare names, exact member chains, or `*.method` wildcards) count as runtime assertions during PR scans.
  - Add `sarif-file` output writing a deterministic SARIF 2.1.0 log (`test-inventory.sarif` in `report-dir`) for GitHub Code Scanning uploads.
  - Refresh `docs/comment-light.png` and `docs/comment-dark.png` to show `.only`, vacuous assertions, and weakened assertions.

## 0.4.0

### Minor Changes

- [#38](https://github.com/Huldoser/test-inventory-action/pull/38) [`1b1898b`](https://github.com/Huldoser/test-inventory-action/commit/1b1898b907deb022eb6a6f5a8c54d631070323c7) - Pinned `test-inventory` to `0.14.0` and added PR reporting and outputs for newly focused tests (`focused`), vacuous
  assertions (`vacuous-assertions`) and weakened assertions (`weakened-assertions`). Broadened `asserts-nothing` to cover
  `node:assert`, Chai `assert.*` and Cypress `.should()`, and broadened `added-without-assertions` across all 9 runners.
  Added optional `fail-on` gating (empty by default) and single-workflow `mode: scan-and-comment` for repositories without
  untrusted forks.

## 0.3.2

### Patch Changes

- Scan pull requests with [test-inventory 0.13.2](https://github.com/Huldoser/test-inventory/releases/tag/v0.13.2). Reports use the corrected Mocha globs and WebdriverIO 10.2 exclusions, and account for dot folders in Bun, Jasmine and Playwright projects.

## 0.3.1

### Patch Changes

- Explain in pull request comments that an added callback without runtime assertions can check types at compile time or rely on a hook. Show a note when these callbacks are the only finding.
- Scan with [test-inventory 0.13.1](https://github.com/Huldoser/test-inventory/releases/tag/v0.13.1). Reports can find tests selected through local reusable workflows and shell `exec`, and recognize assertions through TypeScript casts and Node assertion imports.

## 0.3.0

### Minor Changes

- Report added tests whose callbacks match a retained test or whose active callbacks contain no assertion calls. Link to the matching test and expose counts as action outputs.

### Patch Changes

- Scan with [test-inventory 0.13.0](https://github.com/Huldoser/test-inventory/releases/tag/v0.13.0). Reports follow runner configs selected in GitHub Actions workflows and locally assigned Mocha registration methods, and keep collected tests when dependency analysis fails.

## 0.2.6

### Patch Changes

- Clarify which workflow scans pull requests and which posts the report, and link to the CLI and MCP server.

## 0.2.5

### Patch Changes

- Scan with [test-inventory 0.12.2](https://github.com/Huldoser/test-inventory/releases/tag/v0.12.2). Pull request reports reflect fixes to Mocha file selection, Jasmine registration, Vitest suite modes and test titles in Jest and Bun tables.

## 0.2.4

### Patch Changes

- Scan with [test-inventory 0.12.1](https://github.com/Huldoser/test-inventory/releases/tag/v0.12.1). Reports include default Playwright specs discovered from package scripts and re-exported Vitest tests called with extra arguments.

## 0.2.3

### Patch Changes

- Scan with [test-inventory 0.12.0](https://github.com/Huldoser/test-inventory/releases/tag/v0.12.0). Vitest project entries resolve from their configured root. Changes to files matched by literal Vite module globs can appear under changed helpers.

## 0.2.2

### Patch Changes

- Scan with [test-inventory 0.11.1](https://github.com/Huldoser/test-inventory/releases/tag/v0.11.1), which includes
  parser fixes and counts imported test table rows even when some row values cannot be worked out.

## 0.2.1

### Patch Changes

- Scan test files whose names hold glob characters, as Next.js route groups `app/(desk)/` and dynamic segments
  `app/orders/[orderId]/`, on Windows runners too
  ([#10](https://github.com/Huldoser/test-inventory-action/pull/10)): each character was escaped with a backslash,
  which test-inventory reads as a folder separator on Windows, so those files were left out there. A backslash in a
  Linux or macOS file name is now escaped too.

## 0.2.0

### Minor Changes

- Scans with [test-inventory 0.11.0](https://github.com/Huldoser/test-inventory/releases/tag/v0.11.0)
  ([#8](https://github.com/Huldoser/test-inventory-action/pull/8)): projects on Playwright 1.31 to 1.41, Vitest 1
  and 2, Jest 27 and 28, Jasmine 3, Cypress 10 to 12 and WebdriverIO 7 and 8 are scanned with their own rules instead
  of getting an `unsupported-framework-version` warning, and tests in helpers, re-exported test objects and config
  factories that 0.10.4 missed or misread are compared.

## 0.1.0

### Minor Changes

- The first release. On each pull request, the action scans the base and head with test-inventory 0.10.4 and
  comments with what the change does to the tests, without running them
  ([#1](https://github.com/Huldoser/test-inventory-action/pull/1),
  [#3](https://github.com/Huldoser/test-inventory-action/pull/3),
  [#4](https://github.com/Huldoser/test-inventory-action/pull/4)):
  - tests no runner config collects, naming the config; tests turned off, with the condition and reason, including
    tests that skipped only on a condition and now always skip; tests removed; test files deleted; and tests left
    without assertions;
  - collapsed: rewrites in place, renames and moves, tests whose helpers or source changed, fewer assertions and
    added tests;
  - a verdict at the top, a line on what each finding means and what to do, and every file and test linked to its
    line;
  - one comment, updated on every push, and none when nothing needs a look; it never fails a check.
- Two workflows: a read-only scan on `pull_request`, and a `workflow_run` step that posts the comment, so pull
  requests from forks get it too. The comment step treats the scan's report as untrusted: it checks every field,
  refuses paths and sizes that could change the comment's markup, posts only when the pull request is at the commit
  that was scanned, and only edits a comment a bot wrote
  ([#6](https://github.com/Huldoser/test-inventory-action/pull/6)).
