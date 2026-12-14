import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';

interface ComposeActionButtonProps {
  /** The switch decides which action this is; it never changes the selection. */
  tryItOnNow: boolean;
  onClick: () => void;
  disabled: boolean;
  isLoading: boolean;
  /** `null` means the profile read has not produced a balance: never claim zero. */
  credits: number | null;
}

/**
 * Issue 313 — the compose step's one primary button.
 *
 * On, it is `Generate try-on` and spends 1 credit; off, it is `Save outfit` and
 * spends nothing, so a drained balance does not block saving a set. The statement
 * under it says the price of the action that is currently there, so the switch's
 * two outcomes are both legible before anything is sent.
 */
export default function ComposeActionButton({
  tryItOnNow,
  onClick,
  disabled,
  isLoading,
  credits,
}: ComposeActionButtonProps) {
  const isDisabled = disabled
    || isLoading
    || (tryItOnNow && (credits === null || credits === 0));

  const label = isLoading
    ? (tryItOnNow ? 'Generating...' : 'Saving...')
    : !tryItOnNow
      ? 'Save outfit'
      : credits === null
        ? 'Credits Unavailable'
        : credits === 0
          ? 'Out of Credits'
          : 'Generate try-on';

  const priceStatement = tryItOnNow
    ? 'This uses 1 of your daily credits.'
    : 'No credit is charged for saving an outfit.';

  return (
    <div className="flex flex-col gap-2">
      <Button
        type="button"
        onClick={onClick}
        disabled={isDisabled}
        aria-busy={isLoading}
        className="w-full"
      >
        {isLoading ? (
          <>
            <Spinner data-icon="inline-start" aria-hidden="true" />
            <span>{label}</span>
          </>
        ) : label}
      </Button>
      <p className="text-center text-xs text-muted-foreground">{priceStatement}</p>
    </div>
  );
}
