---
'test-inventory-action': minor
---

Delegate repository runner discovery in `discover()` to `test-inventory` 0.17.0's `discoverRunners()`, adding support for `package.json` `jest`/`mocha` keys, `optionalDependencies`, `node --test` / `bun test` scripts, `spec/support/jasmine.*`, `node.config.json`, and `bunfig.toml` `[test]`.
