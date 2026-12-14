// Basic markdown for the assistant's reply, as blocks.
//
// §4.2 of `stylist_chat_frontend.md` renders the reply text "with basic markdown:
// bold, italic, lists, line breaks". The supported subset is exactly that:
//
//   * `**bold**`
//   * `*italic*` or `_italic_`
//   * `- item` / `* item` unordered lists and `1. item` ordered lists
//   * a blank line separates paragraphs; a single newline is a line break
//
// Parsing lives here, with no React, so the block shape is testable on its own;
// `ChatMarkdown.tsx` turns the blocks into React elements. Nothing here produces
// HTML: a reply containing `<script>` is text, and the component can never turn
// it into markup.

export type Block =
  | { kind: 'paragraph'; lines: string[] }
  | { kind: 'unordered'; items: string[] }
  | { kind: 'ordered'; items: string[] };

const UNORDERED_ITEM = /^\s*[-*]\s+(.*)$/;
const ORDERED_ITEM = /^\s*\d+[.)]\s+(.*)$/;

/** The blocks of one reply, in the order they were written. */
export function parseBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  let paragraph: string[] = [];

  const flushParagraph = (): void => {
    if (paragraph.length > 0) {
      blocks.push({ kind: 'paragraph', lines: paragraph });
      paragraph = [];
    }
  };

  for (const line of text.split('\n')) {
    const unordered = UNORDERED_ITEM.exec(line);
    const ordered = unordered === null ? ORDERED_ITEM.exec(line) : null;

    if (unordered !== null) {
      flushParagraph();
      const last = blocks[blocks.length - 1];
      if (last?.kind === 'unordered') last.items.push(unordered[1]);
      else blocks.push({ kind: 'unordered', items: [unordered[1]] });
      continue;
    }
    if (ordered !== null) {
      flushParagraph();
      const last = blocks[blocks.length - 1];
      if (last?.kind === 'ordered') last.items.push(ordered[1]);
      else blocks.push({ kind: 'ordered', items: [ordered[1]] });
      continue;
    }
    if (line.trim() === '') {
      flushParagraph();
      continue;
    }
    paragraph.push(line);
  }

  flushParagraph();
  return blocks;
}

/** The inline markdown fragments one line may contain. */
export const INLINE = /(\*\*[^*]+\*\*|\*[^*]+\*|_[^_]+_)/g;
