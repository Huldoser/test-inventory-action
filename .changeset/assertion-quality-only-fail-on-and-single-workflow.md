---
'test-inventory-action': minor
---

Pinned `test-inventory` to `0.14.0` and added PR reporting and outputs for newly focused tests (`focused`), vacuous
assertions (`vacuous-assertions`) and weakened assertions (`weakened-assertions`). Broadened `asserts-nothing` to cover
`node:assert`, Chai `assert.*` and Cypress `.should()`, and broadened `added-without-assertions` across all 9 runners.
Added optional `fail-on` gating (empty by default) and single-workflow `mode: scan-and-comment` for repositories without
untrusted forks.
