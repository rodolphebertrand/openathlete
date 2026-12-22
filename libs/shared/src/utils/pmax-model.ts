import type { BestRecordDto } from '../types/dtos/core/records.dto';
import { RECORD_TYPE } from '../types/misc/core/record-type.enum';

/**
 * Borne (secondes) des durées « courtes » retenues pour estimer le Pmax.
 *
 * Le Pmax (puissance neuromusculaire maximale) ≈ meilleure puissance moyenne sur
 * très courte durée. 60 s est une borne robuste : le best 5 s est presque toujours
 * le pic, et inclure 15/30/60 s évite la fragilité si le record 5 s manque.
 */
const PMAX_MAX_DURATION_SECONDS = 60;

/**
 * Estime le Pmax (puissance maximale, en watts) à partir des bests de puissance
 * sur les durées courtes.
 *
 * **Option A** : Pmax = meilleure puissance sur courte durée (≤ 60 s), PAS un
 * fit Monod–Scherrer 3P conjoint — afin de ne pas faire bouger le CP/W'
 * (voir `estimateWbalParameters`).
 *
 * L'appelant DOIT passer les records **combinés** outdoor + indoor/virtuel
 * (CYCLING + VIRTUAL_RIDE), best par durée (voir `WbalService.mergeBestPerDuration`).
 * Le bucket PCr (`excess = (P−CP)/(Pmax−CP)`) utilise Pmax comme borne haute
 * de la gamme anaérobie.
 *
 * @returns Pmax estimé (watts), ou `null` si aucun record POWER ≤ 60 s —
 *          l'appelant expose alors `pmax: null` (aucun repli pour l'instant).
 */
export function estimatePmax(records: BestRecordDto[]): number | null {
  let pmax: number | null = null;
  for (const r of records) {
    if (r.type !== RECORD_TYPE.POWER) continue;
    if (r.duration == null) continue;
    if (r.duration > PMAX_MAX_DURATION_SECONDS) continue;
    if (!(r.value > 0)) continue;
    if (pmax === null || r.value > pmax) pmax = r.value;
  }
  return pmax;
}
