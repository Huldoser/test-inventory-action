/**
 * Removes comments from JavaScript or JSON source, with every string and line break kept. The end of
 * a string is optional here and below, so that a source full of unmatched quotes is still read only once.
 */
export function stripCodeComments(source: string): string {
  return source.replace(
    /"(?:\\[^]|[^"\\\n])*"?|'(?:\\[^]|[^'\\\n])*'?|`(?:\\[^]|[^`\\])*`?|\/\/[^\n]*|\/\*[^]*?(?:\*\/|$)/g,
    (match) => (match.startsWith('/') ? match.replace(/[^\n]+/g, '') : match),
  );
}
