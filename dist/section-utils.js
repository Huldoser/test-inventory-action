/** The sections the comment shows; the others are collapsed. */
export const VISIBLE = [
    'wontRun',
    'turnedOff',
    'removed',
    'deletedFiles',
    'assertsNothing',
    'focused',
    'vacuousAssertions',
    'weakenedAssertions',
    'unawaitedAssertions',
    'fixedWaits',
    'copiedBodies',
    'addedEmpty',
    'addedWithoutAssertions',
];
/** How many tests a pull request turns off. */
export function turnedOffCount(sections) {
    return sections.turnedOff.reduce((sum, group) => sum + group.tests.reduce((tests, row) => tests + row.count, 0), 0);
}
/** Whether the comment has nothing to show outside its collapsed sections. */
export function isQuiet(sections) {
    return VISIBLE.every((key) => sections[key].length === 0);
}
