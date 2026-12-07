import {
  TrainingLoadCalculationType,
  useActivityTrainingLoads,
  useCalculateActivityLoadMutation,
} from '@/api/training-load';
import { Button } from '@/components/ui/button';
import { Loader } from '@/components/ui/loader';
import * as m from '@/paraglide/messages.js';
import { ActivityIcon, Calculator } from 'lucide-react';
import { toast } from 'sonner';

interface ActivityTrainingLoadStatsProps {
  activityId: number;
}

/** The two objective scales, in the order the card lists them */
const SCALES = [
  { type: TrainingLoadCalculationType.TRIMP, label: () => m.trimp_unit() },
  { type: TrainingLoadCalculationType.POWER_TSS, label: () => m.tss_unit() },
];

/**
 * The activity's training load: one row per objective scale already
 * recorded, and a button to compute the missing ones.
 */
export function ActivityTrainingLoadStats({
  activityId,
}: ActivityTrainingLoadStatsProps) {
  const { data: trainingLoads, isLoading } =
    useActivityTrainingLoads(activityId);
  const calculateLoad = useCalculateActivityLoadMutation();

  if (isLoading) {
    return (
      <div className="text-left">
        <div className="text-sm font-semibold">{m.training_load()}</div>
        <div className="flex items-center gap-1.5">
          <Loader size="sm" />
        </div>
      </div>
    );
  }

  const values = new Map<TrainingLoadCalculationType, number>();
  for (const load of trainingLoads ?? []) {
    if (SCALES.some((scale) => scale.type === load.metadata.calculationType)) {
      values.set(load.metadata.calculationType, load.value);
    }
  }

  return (
    <div className="text-left">
      <div className="text-sm font-semibold">{m.training_load()}</div>
      <div className="space-y-1.5">
        {SCALES.map((scale) => {
          const value = values.get(scale.type);
          if (value !== undefined) {
            return (
              <div key={scale.type} className="flex items-center gap-1.5">
                <ActivityIcon className="h-4 w-4 text-muted-foreground" />
                <span>
                  {value.toFixed(0)}{' '}
                  <span className="text-muted-foreground text-sm">
                    {scale.label()}
                  </span>
                </span>
              </div>
            );
          }
          return (
            <Button
              key={scale.type}
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 gap-1.5 px-2 text-sm text-muted-foreground"
              disabled={calculateLoad.isPending}
              onClick={() =>
                calculateLoad.mutate(
                  { activityId, calculationType: scale.type },
                  {
                    onError: (error) =>
                      toast.error(
                        error instanceof Error && error.message
                          ? error.message
                          : m.load_calculate_failed(),
                      ),
                  },
                )
              }
            >
              <Calculator className="h-4 w-4" />
              {m.load_calculate({ scale: scale.label() })}
            </Button>
          );
        })}
      </div>
    </div>
  );
}
