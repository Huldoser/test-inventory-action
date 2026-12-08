---
'test-inventory-action': minor
---

- Pin `test-inventory` to `0.15.0`.
- Add optional `assertion-helpers` input so custom assertion helpers (bare names, exact member chains, or `*.method` wildcards) count as runtime assertions during PR scans.
- Add `sarif-file` output writing a deterministic SARIF 2.1.0 log (`test-inventory.sarif` in `report-dir`) for GitHub Code Scanning uploads.
- Refresh `docs/comment-light.png` and `docs/comment-dark.png` to show `.only`, vacuous assertions, and weakened assertions.
