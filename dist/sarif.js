import { diffInventories, formatDiffSarif, } from 'test-inventory';
const FILE_NOT_RUN_RULE = {
    id: 'test-inventory/file-not-run',
    shortDescription: { text: 'Test file is not collected by any runner configuration.' },
    defaultConfiguration: { level: 'warning' },
};
function emptyInventory(template) {
    return {
        ...template,
        configs: [],
        files: [],
        suites: [],
        tests: [],
        diagnostics: [],
    };
}
/** Builds a deterministic SARIF 2.1.0 log combining diff regressions across all runners and uncollected test files. */
export function buildSarif(base, head, sections, coreVersion) {
    const frameworks = [
        ...new Set([...Object.keys(base.inventories), ...Object.keys(head.inventories)]),
    ].sort();
    let rules = [];
    const results = [];
    for (const framework of frameworks) {
        const before = base.inventories[framework];
        const after = head.inventories[framework];
        const diff = diffInventories(before ?? emptyInventory(after), after ?? emptyInventory(before));
        const log = formatDiffSarif(diff);
        if (rules.length === 0)
            rules = [...log.runs[0].tool.driver.rules];
        results.push(...log.runs[0].results);
    }
    for (const entry of sections.wontRun) {
        const prefix = entry.change === 'new' ? 'New' : 'Previously collected';
        const noun = entry.tests === 1 ? 'test' : 'tests';
        results.push({
            ruleId: FILE_NOT_RUN_RULE.id,
            level: 'warning',
            message: {
                text: `${prefix} test file (${entry.tests} ${noun}) is not collected by any runner configuration: ${entry.file}`,
            },
            locations: [{ physicalLocation: { artifactLocation: { uri: entry.file } } }],
        });
    }
    return {
        $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
        version: '2.1.0',
        runs: [
            {
                tool: {
                    driver: {
                        name: 'test-inventory',
                        version: coreVersion,
                        informationUri: 'https://huldoser.github.io/test-inventory/',
                        rules: [...rules, FILE_NOT_RUN_RULE],
                    },
                },
                results,
            },
        ],
    };
}
