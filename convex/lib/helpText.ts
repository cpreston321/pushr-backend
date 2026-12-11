export type HelpSpan = { text: string; bold: boolean };
export type HelpBlock = { item: boolean; spans: HelpSpan[] };

/**
 * The little Markdown an info tooltip is written in: a paragraph or a `- `
 * list item per line, with `**bold**`. Both apps draw the blocks themselves.
 */
export function parseHelp(markdown: string): HelpBlock[] {
  return markdown
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const item = line.startsWith('- ');
      const spans = (item ? line.slice(2) : line)
        .split('**')
        .map((text, i) => ({ text, bold: i % 2 === 1 }))
        .filter((s) => s.text);
      return { item, spans };
    });
}
