---
'test-inventory-action': minor
---

Use test-inventory 0.20.0. "Weakened assertions" now lists the tests that check less than before: a specific assertion was deleted, replaced with a broad one, or can no longer fail the test, such as after an early `return`. Merging assertions into one `toEqual()` or moving them to another test isn't reported. A test listed there, as vacuous or as unawaited is no longer listed under "Fewer assertions" as well. The SARIF file has the rules for assertions that can't fail, tests now expected to fail and raised retries.

Scans of large repositories no longer run out of memory, as they could in 0.9.0.
