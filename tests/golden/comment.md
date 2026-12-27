<!-- test-inventory-action -->
### <picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Huldoser/test-inventory/v0.11.0/docs/public/mark-small-dark.svg"><img src="https://raw.githubusercontent.com/Huldoser/test-inventory/v0.11.0/docs/public/mark-small-light.svg" alt="" width="20" height="20" align="top"></picture> Test changes

> [!WARNING]
> **24 findings need a look before this merges:** 7 won't run, 5 are turned off, 1 was removed, 1 was in a deleted file, 1 has no assertions left, 1 is focused with `.only`, 1 has a vacuous assertion, 1 has an assertion that can't fail, 1 has weakened assertions, 1 has an unawaited async assertion, 1 guardrail was weakened, 1 matches an existing body, 1 has an empty callback and 1 added callback has no runtime assertion call.
>
> This is a heads-up, not a failing check; it updates on every push.

#### Won't run · 7 tests

<sub>No runner config collects these files, so CI never runs their tests. Rename each to match its config, or add it to the config. [Docs](https://huldoser.github.io/test-inventory/reference/diagnostics)</sub>

| File | Tests | Why |
| --- | --: | --- |
| [`tests/strategies/mean-reversion.spec.ts`](https://github.com/trading-desk/strategy-engine/blob/36c23aa0f1e2d3c4b5a69788796a5b4c3d2e1f00/tests/strategies/mean-reversion.spec.ts) | 3 | New file: [`vitest.config.ts`](https://github.com/trading-desk/strategy-engine/blob/36c23aa0f1e2d3c4b5a69788796a5b4c3d2e1f00/vitest.config.ts) doesn't collect it |
| [`tests/pnl/fees.test.ts`](https://github.com/trading-desk/strategy-engine/blob/36c23aa0f1e2d3c4b5a69788796a5b4c3d2e1f00/tests/pnl/fees.test.ts) | 4 | Ran before: [`vitest.config.ts`](https://github.com/trading-desk/strategy-engine/blob/36c23aa0f1e2d3c4b5a69788796a5b4c3d2e1f00/vitest.config.ts) doesn't collect it |

#### Turned off · 5 tests

<sub>Tests that ran before and now don't, or are now expected to fail, grouped by what turns them off. Check each should stay off; a reason in the call shows here. [Docs](https://huldoser.github.io/test-inventory/reference/output#how-the-state-is-chosen)</sub>

**Skipped** when `process.env.MARKET === 'closed'`: Alerts only trigger while the market is open

| Test | Location |
| --- | --- |
| price alerts › notifies when the price crosses above the alert | [`tests/alerts.spec.ts:11`](https://github.com/trading-desk/strategy-engine/blob/36c23aa0f1e2d3c4b5a69788796a5b4c3d2e1f00/tests/alerts.spec.ts#L11) |

**Marked fixme**, with no reason given

| Test | Location |
| --- | --- |
| login › asks for a one-time code | [`tests/login.spec.ts:25`](https://github.com/trading-desk/strategy-engine/blob/36c23aa0f1e2d3c4b5a69788796a5b4c3d2e1f00/tests/login.spec.ts#L25) |

**Expected to fail**: Clearing house sandbox rejects T+0 margin settlements

| Test | Location |
| --- | --- |
| margin › settles intraday margin call | [`tests/margin/settlement.spec.ts:19`](https://github.com/trading-desk/strategy-engine/blob/36c23aa0f1e2d3c4b5a69788796a5b4c3d2e1f00/tests/margin/settlement.spec.ts#L19) |

**Skipped every time**; before, only when `!(process.env.BROKER_API_KEY)`

| Test | Location |
| --- | --- |
| broker sandbox (2 tests) | [`tests/broker/sandbox.test.ts:3`](https://github.com/trading-desk/strategy-engine/blob/36c23aa0f1e2d3c4b5a69788796a5b4c3d2e1f00/tests/broker/sandbox.test.ts#L3) |

#### Removed · 1 test

<sub>Tests taken out of files that gained no others. Check that what they tested is gone too, or tested elsewhere. [Docs](https://huldoser.github.io/test-inventory/guide/diff#matches-and-changes)</sub>

| Test | Was at |
| --- | --- |
| rsi › is 0 when prices only fall | [`tests/indicators/rsi.test.ts:16`](https://github.com/trading-desk/strategy-engine/blob/794d084a1b2c3d4e5f60718293a4b5c6d7e8f901/tests/indicators/rsi.test.ts#L16) |

#### Test files deleted · 1 file

<sub>Files this pull request deletes, with the tests they held. Check that what they tested is gone too, or tested elsewhere. [Docs](https://huldoser.github.io/test-inventory/guide/diff#matches-and-changes)</sub>

| File | Tests |
| --- | --: |
| [`tests/orders/limit-order.test.ts`](https://github.com/trading-desk/strategy-engine/blob/794d084a1b2c3d4e5f60718293a4b5c6d7e8f901/tests/orders/limit-order.test.ts) | 1 |

#### No assertions left · 1 test

<sub>Tests that had assertions and now have none, so they pass unless the code throws. Add an assertion back, or remove the test. [Docs](https://huldoser.github.io/test-inventory/reference/output#what-the-body-does)</sub>

| Test | Location | Had |
| --- | --- | --- |
| portfolio › reports unrealised P&amp;L | [`tests/portfolio/pnl.test.ts:2`](https://github.com/trading-desk/strategy-engine/blob/36c23aa0f1e2d3c4b5a69788796a5b4c3d2e1f00/tests/portfolio/pnl.test.ts#L2) | 1 assertion |

#### Focused (`.only`) · 1 test

<sub>Tests newly marked `.only` restrict what the runner executes and can silently skip the rest of the suite in CI. [Docs](https://huldoser.github.io/test-inventory/reference/output#tests)</sub>

| Test | Location |
| --- | --- |
| orders › submits a market order | [`tests/orders/market-order.test.ts:9`](https://github.com/trading-desk/strategy-engine/blob/36c23aa0f1e2d3c4b5a69788796a5b4c3d2e1f00/tests/orders/market-order.test.ts#L9) |

#### Vacuous assertions · 1 test

<sub>Tests containing assertions that always pass regardless of runtime behavior, such as `expect(true).toBe(true)` or `expect(x).toBe(x)`. [Docs](https://huldoser.github.io/test-inventory/reference/output#tests)</sub>

| Test | Location | Vacuous |
| --- | --- | --: |
| orders › validates stop trigger | [`tests/orders/stop-order.test.ts:12`](https://github.com/trading-desk/strategy-engine/blob/36c23aa0f1e2d3c4b5a69788796a5b4c3d2e1f00/tests/orders/stop-order.test.ts#L12) | 1 |

#### Assertions can't fail · 1 test

<sub>Tests containing assertions after a `return` or `throw`, in a branch such as `if (false)`, or inside a `try` block whose `catch` ignores the error. [Docs](https://huldoser.github.io/test-inventory/reference/output#what-the-body-does)</sub>

| Test | Location | Can't fail |
| --- | --- | --: |
| orders › rejects duplicate fill after early return | [`tests/orders/fills.test.ts:31`](https://github.com/trading-desk/strategy-engine/blob/36c23aa0f1e2d3c4b5a69788796a5b4c3d2e1f00/tests/orders/fills.test.ts#L31) | 1 |

#### Weakened assertions · 1 test

<sub>Tests that check less than before: specific assertions were deleted or replaced with broad checks such as `toBeDefined()`. [Docs](https://huldoser.github.io/test-inventory/guide/diff#matches-and-changes)</sub>

| Test | Location | Specific assertions | Weak assertions |
| --- | --- | --: | --: |
| pricing › computes bid-ask spread | [`tests/pricing/spread.test.ts:18`](https://github.com/trading-desk/strategy-engine/blob/36c23aa0f1e2d3c4b5a69788796a5b4c3d2e1f00/tests/pricing/spread.test.ts#L18) | 2 → 1 | 1 |

#### Unawaited async assertions · 1 test

<sub>Tests calling async assertions (such as Playwright locator matchers, `.resolves`/`.rejects` or `assert.rejects()`) without `await`, `return` or promise handling. [Docs](https://huldoser.github.io/test-inventory/reference/output#tests)</sub>

| Test | Location | Unawaited |
| --- | --- | --: |
| quotes › waits for ticker stream | [`tests/quotes/stream.spec.ts:24`](https://github.com/trading-desk/strategy-engine/blob/36c23aa0f1e2d3c4b5a69788796a5b4c3d2e1f00/tests/quotes/stream.spec.ts#L24) | 1 |

#### Guardrails weakened · 1 change

<sub>Test runner configs, `package.json` test scripts or GitHub Actions workflows that loosened test execution or enforcement. [Docs](https://huldoser.github.io/test-inventory/guide/diff)</sub>

| Guardrail | Location | What changed |
| --- | --- | --- |
| Coverage threshold | [`vitest.config.ts:14`](https://github.com/trading-desk/strategy-engine/blob/36c23aa0f1e2d3c4b5a69788796a5b4c3d2e1f00/vitest.config.ts#L14) | Lowered the lines coverage threshold from 100 to 85 |

#### Added with matching bodies · 1 test

<sub>Each new test has the same callback code as a test retained from the base. Check the inputs and setup at each location. [Docs](https://huldoser.github.io/test-inventory/guide/diff#matches-and-changes)</sub>

| Added test | Location | Existing test | Location |
| --- | --- | --- | --- |
| orders › clears the closing auction | [`tests/auction.test.ts:13`](https://github.com/trading-desk/strategy-engine/blob/36c23aa0f1e2d3c4b5a69788796a5b4c3d2e1f00/tests/auction.test.ts#L13) | orders › clears the opening auction | [`tests/auction.test.ts:5`](https://github.com/trading-desk/strategy-engine/blob/36c23aa0f1e2d3c4b5a69788796a5b4c3d2e1f00/tests/auction.test.ts#L5) |

#### Added with empty callbacks · 1 test

<sub>These active tests supply a callback with no statements. A wrapper or hook can still perform checks. [Docs](https://huldoser.github.io/test-inventory/reference/output#what-the-body-does)</sub>

| Test | Location |
| --- | --- |
| opens the auction | [`tests/auction.test.ts:27`](https://github.com/trading-desk/strategy-engine/blob/36c23aa0f1e2d3c4b5a69788796a5b4c3d2e1f00/tests/auction.test.ts#L27) |

#### Added callbacks without runtime assertions · 1 test

<sub>The scanner found no runtime assertion call in these callbacks. A test can check types at compile time or rely on assertions in a hook. [Docs](https://huldoser.github.io/test-inventory/reference/output#what-the-body-does)</sub>

| Test | Location |
| --- | --- |
| orders › rejects a late auction order | [`tests/auction.test.ts:22`](https://github.com/trading-desk/strategy-engine/blob/36c23aa0f1e2d3c4b5a69788796a5b4c3d2e1f00/tests/auction.test.ts#L22) |

<details><summary><b>Rewritten or replaced in the same file</b> · 1 file</summary>

| File | Removed | Added |
| --- | --: | --: |
| [`tests/strategies/crossover.test.ts`](https://github.com/trading-desk/strategy-engine/blob/36c23aa0f1e2d3c4b5a69788796a5b4c3d2e1f00/tests/strategies/crossover.test.ts) | 1 | 2 |

</details>

<details><summary><b>Renamed or moved</b> · 1 test</summary>

| Test | Location | Was |
| --- | --- | --- |
| latestSignal › holds when the data client returns no candles | [`tests/strategies/crossover.test.ts:60`](https://github.com/trading-desk/strategy-engine/blob/36c23aa0f1e2d3c4b5a69788796a5b4c3d2e1f00/tests/strategies/crossover.test.ts#L60) | latestSignal › holds when there is no data at all |

</details>

<details><summary><b>Tests whose helpers or source changed</b> · 8 tests</summary>

| Changed file | Tests |
| --- | --: |
| [`src/pnl/fees.ts`](https://github.com/trading-desk/strategy-engine/blob/36c23aa0f1e2d3c4b5a69788796a5b4c3d2e1f00/src/pnl/fees.ts) | 7 |
| [`src/market-data/client.ts`](https://github.com/trading-desk/strategy-engine/blob/36c23aa0f1e2d3c4b5a69788796a5b4c3d2e1f00/src/market-data/client.ts) | 1 |

</details>

<details><summary><b>Fewer assertions</b> · 1 test</summary>

| Test | Location | Assertions |
| --- | --- | --- |
| fees › adds the SEC fee only to sales | [`tests/pnl/fees.test.ts:13`](https://github.com/trading-desk/strategy-engine/blob/36c23aa0f1e2d3c4b5a69788796a5b4c3d2e1f00/tests/pnl/fees.test.ts#L13) | 2 → 1 |

</details>

<details><summary><b>Added</b> · 1 test</summary>

| Test | Location |
| --- | --- |
| orders › fills a market order at the last trade | [`tests/orders/market-order.test.ts:4`](https://github.com/trading-desk/strategy-engine/blob/36c23aa0f1e2d3c4b5a69788796a5b4c3d2e1f00/tests/orders/market-order.test.ts#L4) |

</details>

<sub>Read from source by [test-inventory](https://huldoser.github.io/test-inventory/) 0.10.4, with no tests run · Vitest 5.0.5, Playwright · 412 tests in 3.2 s · base [`794d084`](https://github.com/trading-desk/strategy-engine/commit/794d084a1b2c3d4e5f60718293a4b5c6d7e8f901) → head [`36c23aa`](https://github.com/trading-desk/strategy-engine/commit/36c23aa0f1e2d3c4b5a69788796a5b4c3d2e1f00) · [About this comment](https://github.com/Huldoser/test-inventory-action#readme)</sub>
