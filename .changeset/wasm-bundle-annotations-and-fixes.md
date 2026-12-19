---
'test-inventory-action': minor
---

Pin `test-inventory` 0.19.0 and bundle it alongside `oxc-parser`'s WebAssembly binding into `dist/` so the action runs offline without runtime `npm ci` or `gh` CLI dependencies, download `report.json` artifacts directly over GitHub's REST API in `comment` mode without failing when no report was uploaded, emit inline GitHub Actions PR annotations in **Files changed**, record `fail-on` gates in `report.json` so PR comments reflect blocking failures, and fix multi-runner configless ownership ranking, `test-packages` discovery outside `tests/`, unlisted assertion-helper false positives and single-pass SARIF alignment.
