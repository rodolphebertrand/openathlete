import { LOAD_CALCULATION_TYPE, getItem, setItem } from '@/utils/local-storage';
import { useCallback, useState } from 'react';

import { TRAINING_LOAD_CALCULATION_TYPE } from '@openathlete/shared';

const SCALES: readonly string[] = Object.values(TRAINING_LOAD_CALCULATION_TYPE);

/**
 * The scale the load figures speak in: TRIMP until the athlete picks TSS.
 * Kept on the device so the dashboard header and the statistics chart agree.
 */
export function useLoadCalculationType(): [
  TRAINING_LOAD_CALCULATION_TYPE,
  (type: TRAINING_LOAD_CALCULATION_TYPE) => void,
] {
  const [type, setStoredType] = useState<TRAINING_LOAD_CALCULATION_TYPE>(() => {
    const stored = getItem(LOAD_CALCULATION_TYPE);
    return SCALES.includes(stored ?? '')
      ? (stored as TRAINING_LOAD_CALCULATION_TYPE)
      : TRAINING_LOAD_CALCULATION_TYPE.TRIMP;
  });

  const setType = useCallback((next: TRAINING_LOAD_CALCULATION_TYPE) => {
    setStoredType(next);
    setItem(LOAD_CALCULATION_TYPE, next);
  }, []);

  return [type, setType];
}
