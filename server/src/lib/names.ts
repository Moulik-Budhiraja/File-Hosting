const graphemes =
  typeof Intl.Segmenter === "function" ? new Intl.Segmenter("en") : null;

/** Characters as a reader counts them, so an emoji or accent stays whole. */
export function charactersOf(name: string): string[] {
  if (!graphemes || /^[ -~]*$/u.test(name)) return Array.from(name);
  return Array.from(graphemes.segment(name), ({ segment }) => segment);
}

/** Splits a name so the end, which tells similar files apart, always shows. */
export function splitName(name: string): [string, string] {
  const characters = charactersOf(name);
  if (characters.length <= 16) return [name, ""];
  // A whole last word reads better than a piece of one: light.png
  let cut = characters.length - 9;
  for (let at = characters.length - 6; at >= characters.length - 13; at -= 1)
    if (/^[-_. ]$/u.test(characters[at]!)) {
      cut = at + 1;
      break;
    }
  return [characters.slice(0, cut).join(""), characters.slice(cut).join("")];
}

/** macOS writes a narrow space before PM, which nobody types in a search. */
export function plainSpaces(text: string): string {
  return text.replace(/[\u00a0\u202f]/gu, " ");
}
