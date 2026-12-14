// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import RatingWidget from './RatingWidget';

const STAR_NAMES = ['1 star', '2 stars', '3 stars', '4 stars', '5 stars'];

function star(name: string) {
  return screen.getByRole('radio', { name });
}

describe('RatingWidget (official RadioGroup, D18)', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('renders one radio group named "Rate this result" with five named radios', () => {
    render(<RatingWidget rating={null} onChange={() => {}} />);

    expect(screen.getAllByRole('radiogroup')).toHaveLength(1);
    expect(screen.getByRole('radiogroup', { name: 'Rate this result' })).toBeInTheDocument();
    expect(screen.getAllByRole('radio')).toHaveLength(5);
    STAR_NAMES.forEach((name) => expect(star(name)).toBeInTheDocument());
  });

  it('exposes a stored rating as the checked radio', () => {
    render(<RatingWidget rating={3} onChange={() => {}} />);

    expect(star('3 stars')).toHaveAttribute('aria-checked', 'true');
    expect(star('1 star')).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByText('Your rating: 3/5')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByText('Your rating: 3 out of 5')).toBeInTheDocument();
  });

  it('reports a chosen star and states the selection as not yet stored', () => {
    const onChange = vi.fn();
    render(<RatingWidget rating={null} onChange={onChange} />);

    fireEvent.click(star('4 stars'));

    expect(onChange).toHaveBeenCalledWith(4);
    expect(screen.getByText('4 of 5 selected')).toBeInTheDocument();
    expect(star('4 stars')).toHaveAttribute('aria-checked', 'true');
  });

  it('renders a read-only rating as text with no interactive control', () => {
    const { container } = render(<RatingWidget rating={4} onChange={() => {}} readonly />);

    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryAllByRole('radiogroup')).toHaveLength(0);

    const paragraph = container.querySelector('p');
    expect(paragraph).not.toBeNull();
    const starContainer = paragraph?.querySelector('[aria-hidden="true"]');
    expect(starContainer).not.toBeNull();
    expect(Array.from(starContainer?.children ?? [])).toHaveLength(5);
    expect(screen.getByText('Your rating: 4/5')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByText('Your rating: 4 out of 5')).toBeInTheDocument();
  });

  it('states a stored zero rating and an absent one', () => {
    const { rerender } = render(<RatingWidget rating={0} onChange={() => {}} readonly />);
    expect(screen.getByText('Your rating: 0 out of 5')).toBeInTheDocument();

    rerender(<RatingWidget rating={null} onChange={() => {}} readonly />);
    expect(screen.getByText('Not rated')).toBeInTheDocument();
    expect(screen.queryByText(/Your rating:/)).toBeNull();
  });

  it("lets the caller's rating replace a stale echo", () => {
    const { rerender } = render(<RatingWidget rating={null} onChange={() => {}} />);
    fireEvent.click(star('4 stars'));
    expect(screen.getByText('4 of 5 selected')).toBeInTheDocument();

    rerender(<RatingWidget rating={2} onChange={() => {}} />);
    expect(star('2 stars')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText('Your rating: 2 out of 5')).toBeInTheDocument();
    expect(screen.queryByText('4 of 5 selected')).toBeNull();
  });

  it('clears the pending echo on a reset-token change', () => {
    const { rerender } = render(<RatingWidget rating={null} onChange={() => {}} echoResetToken={0} />);
    fireEvent.click(star('4 stars'));
    expect(screen.getByText('4 of 5 selected')).toBeInTheDocument();
    rerender(<RatingWidget rating={null} onChange={() => {}} echoResetToken={1} />);
    expect(screen.queryByText('4 of 5 selected')).toBeNull();
    expect(screen.getByText('Rate this result')).toBeInTheDocument();
  });
});
