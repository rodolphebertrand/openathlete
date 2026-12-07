import { SPORT_TYPE } from '../types/misc/core/sport-type.enum';

/**
 * The canonical power zones, as shares of the FTP: the five-zone model the
 * app's zone editor offers by default (the Friel table merged to five), and
 * the share an FTP is set against.
 *
 * The bounds mirror the editor's computation (threshold-zones.ts): the
 * starts round to the nearest watt, a zone ends a watt before the next one
 * starts, and the top zone leaves room for sprints up to 150 % of the FTP.
 * Canonical only: these shares always end below 150 %, so the editor's
 * alternate ceiling branch (last start ≥ 150 %) never applies here.
 */
export const POWER_ZONE_START_SHARES = [0, 0.55, 0.75, 0.9, 1.05] as const;

/** Room above the top zone for the sprints it is meant to hold */
export const POWER_ZONE_CEILING_SHARE = 1.5;

export interface PowerZoneBounds {
  /** Watts, inclusive */
  min: number;
  /** Watts, inclusive */
  max: number;
}

/**
 * The bounds of the five power zones at an FTP, contiguous: each zone ends
 * where the next begins. Null when the FTP cannot carry five zones — not a
 * positive number, or too low for the shares to round to five distinct
 * bounds.
 */
export function powerZoneBounds(ftp: number): PowerZoneBounds[] | null {
  if (!Number.isFinite(ftp) || ftp <= 0) return null;
  const starts = POWER_ZONE_START_SHARES.map((share) =>
    Math.round(ftp * share),
  );
  // Five zones need five distinct starts: 0, then four growing bounds
  for (let i = 1; i < starts.length; i++) {
    if (starts[i] <= starts[i - 1]) return null;
  }
  const bounds: PowerZoneBounds[] = [];
  for (let i = 0; i < starts.length - 1; i++) {
    bounds.push({ min: starts[i], max: starts[i + 1] - 1 });
  }
  bounds.push({
    min: starts[starts.length - 1],
    max: Math.round(ftp * POWER_ZONE_CEILING_SHARE),
  });
  return bounds;
}

/**
 * The sports whose power zones each FTP belongs to, mirroring the zone
 * editor's sets: setting a cycling FTP rescales the bike zones, a running
 * one the run zones. A zone value without sports applies to all sports, so
 * it belongs to both.
 */
export const POWER_ZONE_SPORTS: Record<
  'cycling' | 'running',
  readonly string[]
> = {
  cycling: [
    SPORT_TYPE.CYCLING,
    SPORT_TYPE.VIRTUAL_RIDE,
    SPORT_TYPE.MOUNTAIN_BIKE_RIDE,
    SPORT_TYPE.GRAVEL_RIDE,
    SPORT_TYPE.E_BIKE_RIDE,
    SPORT_TYPE.E_MOUNTAIN_BIKE_RIDE,
    SPORT_TYPE.HANDCYCLE,
  ],
  running: [
    SPORT_TYPE.RUNNING,
    SPORT_TYPE.TRAIL_RUNNING,
    SPORT_TYPE.VIRTUAL_RUN,
  ],
};
