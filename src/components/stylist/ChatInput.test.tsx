// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import ChatInput from './ChatInput';

afterEach(cleanup);

const sendOk = async () => ({ ok: true as const });

describe('ChatInput', () => {
  it('renders an arrow send control with the accessible name Send', () => {
    render(<ChatInput disabled={false} streaming={false} onSend={sendOk} />);

    const send = screen.getByRole('button', { name: 'Send' });
    expect(send.querySelector('svg')).not.toBeNull();
    expect(send.querySelector('[data-chat-send-spinner]')).toBeNull();
    expect(send).toHaveAttribute('aria-busy', 'false');
  });

  it('shows a spinner while a reply streams', () => {
    render(<ChatInput disabled streaming onSend={sendOk} />);

    const send = screen.getByRole('button', { name: 'Send' });
    expect(send.querySelector('[data-chat-send-spinner]')).not.toBeNull();
    expect(send.querySelector('svg')).toBeNull();
    expect(send).toHaveAttribute('aria-busy', 'true');
  });

  it('grows with the text and stops at four lines', () => {
    render(<ChatInput disabled={false} streaming={false} onSend={sendOk} />);
    const field = screen.getByRole('textbox', { name: 'Chat message' }) as HTMLTextAreaElement;

    Object.defineProperty(field, 'scrollHeight', { configurable: true, value: 500 });
    fireEvent.change(field, { target: { value: 'a long prompt' } });
    expect(field.style.height).toBe('96px');

    Object.defineProperty(field, 'scrollHeight', { configurable: true, value: 60 });
    fireEvent.change(field, { target: { value: 'a\nshorter prompt' } });
    expect(field.style.height).toBe('60px');

    // A field that reports no layout still keeps the 44px floor.
    Object.defineProperty(field, 'scrollHeight', { configurable: true, value: 0 });
    fireEvent.change(field, { target: { value: 'one line' } });
    expect(field.style.height).toBe('44px');
  });

  it('reserves the mobile safe-area inset below the field', () => {
    const { container } = render(<ChatInput disabled={false} streaming={false} onSend={sendOk} />);
    expect((container.firstElementChild as HTMLElement).className).toContain('env(safe-area-inset-bottom)');
  });

  it('sends on Enter, keeps a newline on Shift+Enter, and clears on success', async () => {
    const onSend = vi.fn(async () => ({ ok: true as const }));
    render(<ChatInput disabled={false} streaming={false} onSend={onSend} />);
    const field = screen.getByRole('textbox', { name: 'Chat message' });

    fireEvent.change(field, { target: { value: 'first line' } });
    fireEvent.keyDown(field, { key: 'Enter', shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();

    fireEvent.keyDown(field, { key: 'Enter' });
    await screen.findByDisplayValue('');
    expect(onSend).toHaveBeenCalledWith('first line');
  });
});
