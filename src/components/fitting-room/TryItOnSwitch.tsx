import { Switch } from '@/components/ui/switch';
interface TryItOnSwitchProps {
  /** The option's state. On means the primary action renders a look and spends 1 credit. */
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}

/** The accessible name of the switch: one sentence, and the price it turns on. */
export const TRY_IT_ON_NOW_LABEL = 'Try it on now (1 credit)';

/**
 * Issue 313 — the compose step's option, as a switch.
 *
 * It changes what the primary button *is* — `Generate try-on` against a credit, or
 * `Save outfit` with none — and never which rows are ticked in `To try on`. It is a
 * switch rather than a checkbox because every staged row already carries a
 * `Select`/`Deselect` checkbox in the same column; a second checkbox would read as
 * another selection.
 */
export default function TryItOnSwitch({ checked, onChange, disabled = false }: TryItOnSwitchProps) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3 [@media(any-pointer:coarse)]:min-h-11 max-md:min-h-11">
      <Switch
        checked={checked}
        aria-labelledby="try-it-on-now-label"
        disabled={disabled}
        onCheckedChange={(next) => onChange(next)}
      />
      <span id="try-it-on-now-label" className="text-sm font-medium text-foreground">
        {TRY_IT_ON_NOW_LABEL}
      </span>
    </label>
  );
}
