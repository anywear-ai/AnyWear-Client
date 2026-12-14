// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';

import ChatMarkdown from './ChatMarkdown';
import { parseBlocks } from './markdownBlocks';

afterEach(cleanup);

describe('parseBlocks', () => {
  it('splits paragraphs on a blank line and keeps single newlines as one paragraph', () => {
    expect(parseBlocks('one\ntwo\n\nthree')).toEqual([
      { kind: 'paragraph', lines: ['one', 'two'] },
      { kind: 'paragraph', lines: ['three'] },
    ]);
  });

  it('collects unordered and ordered list items into their own blocks', () => {
    expect(parseBlocks('- a\n- b\n\n1. first\n2. second')).toEqual([
      { kind: 'unordered', items: ['a', 'b'] },
      { kind: 'ordered', items: ['first', 'second'] },
    ]);
  });
});

describe('ChatMarkdown', () => {
  it('renders bold as a strong element holding the text only', () => {
    const { container } = render(<ChatMarkdown text="A **bold** word" />);
    const strong = container.querySelector('strong');
    expect(strong).not.toBeNull();
    expect(strong).toHaveTextContent('bold');
    expect(container.textContent).toBe('A bold word');
  });

  it('renders italic from both asterisk and underscore forms', () => {
    const { container } = render(<ChatMarkdown text="*soft* and _slanted_" />);
    expect([...container.querySelectorAll('em')].map((node) => node.textContent)).toEqual(['soft', 'slanted']);
  });

  it('keeps mixed inline runs in order and produces only text, strong and em', () => {
    const { container } = render(<ChatMarkdown text="a **b** c *d* e" />);
    const paragraph = container.querySelector('p');
    expect(paragraph?.textContent).toBe('a b c d e');
    expect(paragraph?.querySelectorAll('strong')).toHaveLength(1);
    expect(paragraph?.querySelectorAll('em')).toHaveLength(1);
  });

  it('renders an unordered list as one list with an item per line', () => {
    const { container } = render(<ChatMarkdown text={'- coat\n- boots'} />);
    expect(container.querySelector('ul')).not.toBeNull();
    expect([...container.querySelectorAll('li')].map((node) => node.textContent)).toEqual(['coat', 'boots']);
  });

  it('renders an ordered list as one ordered list', () => {
    const { container } = render(<ChatMarkdown text={'1. first\n2. second'} />);
    expect(container.querySelector('ol')).not.toBeNull();
    expect([...container.querySelectorAll('li')]).toHaveLength(2);
  });

  it('keeps a single newline as a line break inside the paragraph', () => {
    const { container } = render(<ChatMarkdown text={'line one\nline two'} />);
    expect(container.querySelectorAll('br')).toHaveLength(1);
    expect(container.querySelector('p')?.textContent).toBe('line oneline two');
  });

  it('renders script and HTML in the reply as inert text, never as elements', () => {
    const hostile = 'Hi <script>alert(1)</script> and <img src=x onerror="alert(2)"> and **<b>bold</b>**';
    const { container } = render(<ChatMarkdown text={hostile} />);

    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
    expect(container.textContent).toBe('Hi <script>alert(1)</script> and <img src=x onerror="alert(2)"> and <b>bold</b>');
    // The one element the markup produced is the strong around the literal text.
    expect(container.querySelector('strong')).toHaveTextContent('<b>bold</b>');
  });

  it('renders a plain reply as one paragraph with the text unchanged', () => {
    render(<ChatMarkdown text="A rainy date calls for a light coat." />);
    expect(screen.getByText('A rainy date calls for a light coat.')).toBeInTheDocument();
  });
});
