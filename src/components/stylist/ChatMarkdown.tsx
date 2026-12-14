import { Fragment, type ReactNode } from 'react';
import { INLINE, parseBlocks } from './markdownBlocks';

// The assistant's reply, rendered from its own text with the basic markdown
// §4.2 names. It builds React elements only — a reply containing `<script>` or
// `<img onerror=…>` is text on screen and can never be markup. There is no
// markdown dependency and no `dangerouslySetInnerHTML` anywhere in this surface.
//
// A paragraph's line breaks are `<br />` elements, so a reply keeps the shape it
// was written in while every character stays a text node.

/**
 * One line's inline runs. Only text, `strong` and `em` are produced, so the
 * output is always inert: no tag in the reply is ever interpreted.
 */
function inlineNodes(line: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  let index = 0;

  for (const match of line.matchAll(INLINE)) {
    const start = match.index ?? 0;
    if (start > last) nodes.push(line.slice(last, start));
    const raw = match[0];
    const key = `inline-${index}`;
    if (raw.startsWith('**')) {
      nodes.push(<strong key={key}>{raw.slice(2, -2)}</strong>);
    } else {
      nodes.push(<em key={key}>{raw.slice(1, -1)}</em>);
    }
    last = start + raw.length;
    index += 1;
  }

  if (last < line.length) nodes.push(line.slice(last));
  return nodes;
}

interface ChatMarkdownProps {
  readonly text: string;
  readonly className?: string;
}

/** The assistant's reply: paragraphs, lists, bold, italic and line breaks. */
export default function ChatMarkdown({ text, className }: ChatMarkdownProps) {
  const blocks = parseBlocks(text);

  return (
    <div className={className}>
      {blocks.map((block, blockIndex) => {
        const key = `block-${blockIndex}`;
        if (block.kind === 'unordered') {
          return (
            <ul key={key} className="my-1 list-disc pl-5">
              {block.items.map((item, itemIndex) => (
                <li key={`${key}-${itemIndex}`}>{inlineNodes(item)}</li>
              ))}
            </ul>
          );
        }
        if (block.kind === 'ordered') {
          return (
            <ol key={key} className="my-1 list-decimal pl-5">
              {block.items.map((item, itemIndex) => (
                <li key={`${key}-${itemIndex}`}>{inlineNodes(item)}</li>
              ))}
            </ol>
          );
        }
        return (
          <p key={key} className="my-1 first:mt-0 last:mb-0">
            {block.lines.map((line, lineIndex) => (
              <Fragment key={`${key}-${lineIndex}`}>
                {lineIndex > 0 ? <br /> : null}
                {inlineNodes(line)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}
