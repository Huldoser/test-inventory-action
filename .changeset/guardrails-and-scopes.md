---
'test-inventory-action': minor
---

Report weakened guardrails and assertions that can't fail, and scan part of a repository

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
