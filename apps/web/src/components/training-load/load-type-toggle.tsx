import { Button } from '@/components/ui/button';
import * as m from '@/paraglide/messages.js';
import { cn } from '@/utils/shadcn';

import { TRAINING_LOAD_CALCULATION_TYPE } from '@openathlete/shared';

const OPTIONS = [
  TRAINING_LOAD_CALCULATION_TYPE.TRIMP,
  TRAINING_LOAD_CALCULATION_TYPE.POWER_TSS,
];

/** The two objective scales: TRIMP (heart rate) or TSS (power) */
export function LoadTypeToggle({
  value,
  onChange,
}: {
  value: TRAINING_LOAD_CALCULATION_TYPE;
  onChange: (type: TRAINING_LOAD_CALCULATION_TYPE) => void;
}) {
  return (
    <div
      role="group"
      aria-label={m.load_calculation_type()}
      className="inline-flex items-center gap-0.5 rounded-lg border p-0.5"
    >
      {OPTIONS.map((option) => (
        <Button
          key={option}
          type="button"
          size="sm"
          variant={value === option ? 'secondary' : 'ghost'}
          aria-pressed={value === option}
          className={cn(
            'h-7 px-2.5 text-xs',
            value !== option && 'text-muted-foreground',
          )}
          onClick={() => onChange(option)}
        >
          {option === TRAINING_LOAD_CALCULATION_TYPE.POWER_TSS
            ? m.tss_unit()
            : m.trimp_unit()}
        </Button>
      ))}
    </div>
  );
}
