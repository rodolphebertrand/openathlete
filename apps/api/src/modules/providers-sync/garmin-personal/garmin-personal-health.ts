import type { z } from 'zod';

import { MetricType } from '@openathlete/database';

import type {
  dailySummariesSchema,
  hrvDailySchema,
  maxmetDailySchema,
  sleepSummariesSchema,
  weightAllSchema,
} from './garmin-personal-client';

type DailySummaries = z.infer<typeof dailySummariesSchema>['data'];
type SleepSummaries = z.infer<typeof sleepSummariesSchema>;
type WeightEntries = z.infer<typeof weightAllSchema>;
type HrvSummaries = z.infer<typeof hrvDailySchema>['hrvSummaries'];
type MaxmetEntries = z.infer<typeof maxmetDailySchema>;

/** One daily health measurement ready to be upserted into athlete_metric. */
export interface GarminHealthValue {
  type: MetricType;
  /** Calendar date in the athlete's Garmin profile, yyyy-mm-dd. */
  date: string;
  value: number;
}

const valid = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

function add(
  out: GarminHealthValue[],
  type: MetricType,
  date: string | undefined,
  value: unknown,
  convert: (value: number) => number = (value) => value,
): void {
  if (!date || !valid(value)) return;
  const converted = convert(value);
  if (!Number.isFinite(converted)) return;
  out.push({ type, date, value: converted });
}

const SECONDS_TO_HOURS = (value: number) => value / 3600;
const METERS_TO_KM = (value: number) => value / 1000;
const MILLIS_TO_MINUTES = (value: number) => value / 60000;
const GRAMS_TO_KG = (value: number) => value / 1000;

/**
 * Maps a v2 daily-summary item set to OpenAthlete metric values.
 * Units follow libs/shared metric-unit.map: km, kcal, bpm, minutes, %, pts.
 */
export function mapDailySummaries(items: DailySummaries): GarminHealthValue[] {
  const out: GarminHealthValue[] = [];
  for (const item of items) {
    const date = item.calendarDate;
    add(out, MetricType.HR_REST, date, item.heartRate?.restingValue);
    add(out, MetricType.HR_MIN_DAILY, date, item.heartRate?.minValue);
    add(out, MetricType.HR_MAX_DAILY, date, item.heartRate?.maxValue);
    add(out, MetricType.DAILY_STEPS, date, item.movement?.steps?.value);
    add(
      out,
      MetricType.DAILY_DISTANCE,
      date,
      item.movement?.steps?.distanceInMeters,
      METERS_TO_KM,
    );
    add(
      out,
      MetricType.DAILY_FLOORS,
      date,
      item.movement?.floorsAscended?.value,
    );
    add(out, MetricType.DAILY_CALORIES, date, item.calories?.burnedTotal);
    add(
      out,
      MetricType.DAILY_ACTIVE_CALORIES,
      date,
      item.calories?.burnedActive,
    );
    add(out, MetricType.DAILY_BMR_CALORIES, date, item.calories?.burnedResting);
    add(
      out,
      MetricType.DAILY_MODERATE_MINUTES,
      date,
      item.intensityMinutes?.moderate,
    );
    add(
      out,
      MetricType.DAILY_VIGOROUS_MINUTES,
      date,
      item.intensityMinutes?.vigorous,
    );
    // Garmin's "active minutes" is the sum of moderate and vigorous intensity minutes.
    const moderate = valid(item.intensityMinutes?.moderate)
      ? item.intensityMinutes.moderate
      : 0;
    const vigorous = valid(item.intensityMinutes?.vigorous)
      ? item.intensityMinutes.vigorous
      : 0;
    if (date && moderate + vigorous > 0)
      out.push({
        type: MetricType.DAILY_ACTIVE_MINUTES,
        date,
        value: moderate + vigorous,
      });
    add(out, MetricType.STRESS_AVERAGE, date, item.stress?.avgLevel);
    add(out, MetricType.STRESS_MAX, date, item.stress?.maxLevel);
    add(
      out,
      MetricType.STRESS_DURATION,
      date,
      item.stress?.totalDurationInMillis,
      MILLIS_TO_MINUTES,
    );
    add(
      out,
      MetricType.STRESS_REST_DURATION,
      date,
      item.stress?.restDurationInMillis,
      MILLIS_TO_MINUTES,
    );
    add(
      out,
      MetricType.STRESS_ACTIVITY_DURATION,
      date,
      item.stress?.activityDurationInMillis,
      MILLIS_TO_MINUTES,
    );
    add(
      out,
      MetricType.STRESS_LOW_DURATION,
      date,
      item.stress?.lowStressDurationInMillis,
      MILLIS_TO_MINUTES,
    );
    add(
      out,
      MetricType.STRESS_MEDIUM_DURATION,
      date,
      item.stress?.mediumStressDurationInMillis,
      MILLIS_TO_MINUTES,
    );
    add(
      out,
      MetricType.STRESS_HIGH_DURATION,
      date,
      item.stress?.highStressDurationInMillis,
      MILLIS_TO_MINUTES,
    );
    add(
      out,
      MetricType.BODY_BATTERY_CHARGED,
      date,
      item.bodyBattery?.chargedValue,
    );
    add(
      out,
      MetricType.BODY_BATTERY_DRAINED,
      date,
      item.bodyBattery?.drainedValue,
    );
    add(out, MetricType.RESPIRATION_RATE_AVG, date, item.respiration?.avgValue);
    add(out, MetricType.PULSE_OX_AVG, date, item.pulseOx?.avgValue);
    add(out, MetricType.PULSE_OX_MIN, date, item.pulseOx?.minValue);
  }
  return out;
}

/** Maps nightly sleep summaries; durations are stored in hours like every other sleep metric. */
export function mapSleepSummaries(items: SleepSummaries): GarminHealthValue[] {
  const out: GarminHealthValue[] = [];
  for (const item of items) {
    const date = item.calendarDate;
    add(
      out,
      MetricType.SLEEP_DURATION,
      date,
      item.sleepTimeSeconds,
      SECONDS_TO_HOURS,
    );
    add(
      out,
      MetricType.SLEEP_DEEP_DURATION,
      date,
      item.deepSleepSeconds,
      SECONDS_TO_HOURS,
    );
    add(
      out,
      MetricType.SLEEP_LIGHT_DURATION,
      date,
      item.lightSleepSeconds,
      SECONDS_TO_HOURS,
    );
    add(
      out,
      MetricType.SLEEP_REM_DURATION,
      date,
      item.remSleepSeconds,
      SECONDS_TO_HOURS,
    );
    add(
      out,
      MetricType.SLEEP_AWAKE_DURATION,
      date,
      item.awakeSleepSeconds,
      SECONDS_TO_HOURS,
    );
    // A zero nap means "no nap", not a measurement: skip it instead of writing 0h every day.
    if (date && valid(item.napTimeSeconds) && item.napTimeSeconds > 0)
      out.push({
        type: MetricType.NAP_DURATION,
        date,
        value: item.napTimeSeconds / 3600,
      });
    add(
      out,
      MetricType.SLEEP_RESPIRATION_AVG,
      date,
      item.averageRespirationValue,
    );
    add(out, MetricType.SLEEP_SPO2_AVG, date, item.averageSpO2Value);
  }
  return out;
}

/** Maps nightly HRV summaries. Garmin's weekly average is RMSSD-based. */
export function mapHrv(items: HrvSummaries): GarminHealthValue[] {
  const out: GarminHealthValue[] = [];
  for (const item of items) {
    const date = item.calendarDate;
    add(out, MetricType.HRV_LAST_NIGHT_AVG, date, item.lastNightAvg);
    add(out, MetricType.HRV_LAST_NIGHT_5MIN_HIGH, date, item.lastNight5MinHigh);
    add(out, MetricType.RMSSD, date, item.weeklyAvg);
  }
  return out;
}

/** Maps daily VO2max estimates; each sport carries its own calendar date. */
export function mapMaxmet(items: MaxmetEntries): GarminHealthValue[] {
  const out: GarminHealthValue[] = [];
  for (const item of items) {
    add(
      out,
      MetricType.VO2MAX,
      item.generic?.calendarDate,
      item.generic?.vo2MaxValue,
    );
    add(
      out,
      MetricType.VO2MAX_CYCLING,
      item.cycling?.calendarDate,
      item.cycling?.vo2MaxValue,
    );
  }
  return out;
}

/**
 * Maps weight entries. Garmin reports weight in grams (verified 2026-12:
 * 62800 -> 62.8 kg); bodyFat and bodyWater are percentages. MUSCLE_MASS and
 * BONE_MASS are deliberately NOT mapped: their units could not be verified
 * against a real Body Composition measurement (null without a compatible scale).
 */
export function mapWeight(items: WeightEntries): GarminHealthValue[] {
  const out: GarminHealthValue[] = [];
  for (const item of items) {
    const date = item.calendarDate;
    add(out, MetricType.WEIGHT, date, item.weight, GRAMS_TO_KG);
    add(out, MetricType.BMI, date, item.bmi);
    add(out, MetricType.BODY_FAT, date, item.bodyFat);
    add(out, MetricType.BODY_WATER, date, item.bodyWater);
  }
  return out;
}
