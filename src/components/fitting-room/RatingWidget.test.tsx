// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import RatingWidget from './RatingWidget';

const STAR_NAMES = ['1 star', '2 stars', '3 stars', '4 stars', '5 stars'];

function star(name: string) {
  return screen.getByRole('radio', { name });
}

/** The lucide Star artwork rendered for the editable choices, in star order. */
function lucideStars(container: HTMLElement) {
  return Array.from(container.querySelectorAll<SVGSVGElement>('svg.lucide-star'));
}

function starFillCounts(container: HTMLElement) {
  const stars = lucideStars(container);
  return {
    total: stars.length,
    filled: stars.filter(
      (icon) => icon.classList.contains('fill-primary') && icon.classList.contains('text-primary'),
    ).length,
    outline: stars.filter((icon) => icon.classList.contains('text-muted-foreground')).length,
  };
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

  it('renders five empty lucide Star outlines in one auto-width horizontal flex row when unrated', () => {
    const { container } = render(<RatingWidget rating={null} onChange={() => {}} />);

    const group = screen.getByRole('radiogroup', { name: 'Rate this result' });
    expect(group).toHaveClass('flex', 'w-auto');
    expect(group).not.toHaveClass('grid', 'w-full');

    const stars = lucideStars(container);
    expect(stars).toHaveLength(5);
    expect(starFillCounts(container)).toEqual({ total: 5, filled: 0, outline: 5 });
    stars.forEach((icon, index) => {
      expect(icon).toHaveClass('text-muted-foreground');
      expect(icon).not.toHaveClass('fill-primary');
      // Each visible star lives inside its own official radio control.
      expect(icon.closest('[role="radio"]')).toBe(star(STAR_NAMES[index]));
    });
  });

  it('neutralizes the official circular radio chrome and dot indicator through call-site classes', () => {
    const { container } = render(<RatingWidget rating={3} onChange={() => {}} />);

    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(5);
    for (const radio of radios) {
      // Tailwind v4 important suffix overrides the vendored border, checked fill
      // and focus ring in every state; the hidden indicator stays in the DOM.
      expect(radio).toHaveClass('border-0!', 'rounded-none!', 'bg-transparent!', 'focus-visible:ring-0!');
      expect(radio).toHaveClass('focus-visible:border-transparent!', 'data-checked:bg-transparent!');
      expect(radio).toHaveClass('data-checked:border-transparent!');
      expect(radio).toHaveClass('[&_[data-slot=radio-group-indicator]]:hidden!');
    }

    // The dot indicator is still rendered by the official item for the checked
    // radio, and its root's call-site arbitrary selector hides it.
    const checked = star('3 stars');
    const indicator = checked.querySelector('[data-slot="radio-group-indicator"]');
    expect(indicator).not.toBeNull();
    expect(checked.className).toContain('[&_[data-slot=radio-group-indicator]]:hidden!');

    // The focus indication belongs to the star inside the official item.
    const focusWrapper = lucideStars(container)[0].parentElement;
    expect(focusWrapper).not.toBeNull();
    expect(focusWrapper).toHaveClass('group-focus-visible/radio-group-item:ring-2');
    for (const radio of radios) {
      expect(radio.className).not.toContain('group-focus-visible/radio-group-item:ring-2');
    }
  });

  it('shows a saved numeric rating with filled stars and lets another star replace it', () => {
    const onChange = vi.fn();
    const { container } = render(<RatingWidget rating={4} onChange={onChange} />);

    expect(star('4 stars')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getAllByRole('radio')).toHaveLength(5);
    expect(starFillCounts(container)).toEqual({ total: 5, filled: 4, outline: 1 });

    fireEvent.click(star('2 stars'));

    expect(onChange).toHaveBeenCalledWith(2);
    expect(star('2 stars')).toHaveAttribute('aria-checked', 'true');
    expect(star('4 stars')).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByText('2 of 5 selected')).toBeInTheDocument();
    expect(starFillCounts(container)).toEqual({ total: 5, filled: 2, outline: 3 });
  });

  it('updates the filled and outline star artwork when a selection settles or the rating changes', () => {
    const { container, rerender } = render(<RatingWidget rating={null} onChange={() => {}} echoResetToken={0} />);

    expect(starFillCounts(container)).toEqual({ total: 5, filled: 0, outline: 5 });
    fireEvent.click(star('4 stars'));
    expect(starFillCounts(container)).toEqual({ total: 5, filled: 4, outline: 1 });
    expect(screen.getByText('4 of 5 selected')).toBeInTheDocument();

    rerender(<RatingWidget rating={4} onChange={() => {}} echoResetToken={1} />);
    expect(starFillCounts(container)).toEqual({ total: 5, filled: 4, outline: 1 });
    expect(star('4 stars')).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByText('4 of 5 selected')).toBeNull();
    expect(screen.getByText('Your rating: 4 out of 5')).toBeInTheDocument();

    rerender(<RatingWidget rating={2} onChange={() => {}} echoResetToken={1} />);
    expect(starFillCounts(container)).toEqual({ total: 5, filled: 2, outline: 3 });
    expect(star('2 stars')).toHaveAttribute('aria-checked', 'true');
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
    const { container, rerender } = render(<RatingWidget rating={null} onChange={() => {}} echoResetToken={0} />);
    fireEvent.click(star('4 stars'));
    expect(screen.getByText('4 of 5 selected')).toBeInTheDocument();
    expect(starFillCounts(container)).toEqual({ total: 5, filled: 4, outline: 1 });
    rerender(<RatingWidget rating={null} onChange={() => {}} echoResetToken={1} />);
    expect(screen.queryByText('4 of 5 selected')).toBeNull();
    expect(screen.getByText('Rate this result')).toBeInTheDocument();
    expect(starFillCounts(container)).toEqual({ total: 5, filled: 0, outline: 5 });
  });
});
