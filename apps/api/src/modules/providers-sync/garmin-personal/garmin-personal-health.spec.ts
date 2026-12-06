import { MetricType } from '@openathlete/database';

import {
  mapDailySummaries,
  mapHrv,
  mapMaxmet,
  mapSleepSummaries,
  mapWeight,
} from './garmin-personal-health';

const value = (
  values: Array<{ type: MetricType; date: string; value: number }>,
  type: MetricType,
) => values.find((entry) => entry.type === type)?.value;

describe('Garmin health metric mapping', () => {
  it('maps a full v2 daily summary with documented units', () => {
    const mapped = mapDailySummaries([
      {
        calendarDate: '2026-12-05',
        movement: {
          steps: { value: 8432, distanceInMeters: 6210 },
          floorsAscended: { value: 4 },
        },
        calories: { burnedTotal: 2070, burnedActive: 420, burnedResting: 1650 },
        heartRate: { restingValue: 52, minValue: 44, maxValue: 152 },
        intensityMinutes: { moderate: 22, vigorous: 8 },
        stress: {
          avgLevel: 32,
          maxLevel: 68,
          totalDurationInMillis: 78720000,
          restDurationInMillis: 42780000,
          activityDurationInMillis: 5400000,
          lowStressDurationInMillis: 26040000,
          mediumStressDurationInMillis: 1680000,
          highStressDurationInMillis: 120000,
        },
        bodyBattery: { chargedValue: 21, drainedValue: 44 },
        respiration: { avgValue: 14 },
        pulseOx: { avgValue: 98, minValue: 91 },
      },
    ] as Parameters<typeof mapDailySummaries>[0]);
    expect(value(mapped, MetricType.HR_REST)).toBe(52);
    expect(value(mapped, MetricType.HR_MIN_DAILY)).toBe(44);
    expect(value(mapped, MetricType.HR_MAX_DAILY)).toBe(152);
    expect(value(mapped, MetricType.DAILY_STEPS)).toBe(8432);
    expect(value(mapped, MetricType.DAILY_DISTANCE)).toBeCloseTo(6.21);
    expect(value(mapped, MetricType.DAILY_FLOORS)).toBe(4);
    expect(value(mapped, MetricType.DAILY_CALORIES)).toBe(2070);
    expect(value(mapped, MetricType.DAILY_ACTIVE_CALORIES)).toBe(420);
    expect(value(mapped, MetricType.DAILY_BMR_CALORIES)).toBe(1650);
    expect(value(mapped, MetricType.DAILY_MODERATE_MINUTES)).toBe(22);
    expect(value(mapped, MetricType.DAILY_VIGOROUS_MINUTES)).toBe(8);
    expect(value(mapped, MetricType.STRESS_AVERAGE)).toBe(32);
    expect(value(mapped, MetricType.STRESS_MAX)).toBe(68);
    expect(value(mapped, MetricType.STRESS_DURATION)).toBe(1312);
    expect(value(mapped, MetricType.STRESS_REST_DURATION)).toBe(713);
    expect(value(mapped, MetricType.STRESS_ACTIVITY_DURATION)).toBe(90);
    expect(value(mapped, MetricType.STRESS_LOW_DURATION)).toBe(434);
    expect(value(mapped, MetricType.STRESS_MEDIUM_DURATION)).toBe(28);
    expect(value(mapped, MetricType.STRESS_HIGH_DURATION)).toBe(2);
    expect(value(mapped, MetricType.BODY_BATTERY_CHARGED)).toBe(21);
    expect(value(mapped, MetricType.BODY_BATTERY_DRAINED)).toBe(44);
    expect(value(mapped, MetricType.RESPIRATION_RATE_AVG)).toBe(14);
    expect(value(mapped, MetricType.PULSE_OX_AVG)).toBe(98);
    expect(value(mapped, MetricType.PULSE_OX_MIN)).toBe(91);
  });
  it('synthesizes active minutes as moderate plus vigorous intensity', () => {
    const mapped = mapDailySummaries([
      {
        calendarDate: '2026-12-05',
        intensityMinutes: { moderate: 22, vigorous: 8 },
      },
      {
        calendarDate: '2026-12-06',
        intensityMinutes: { moderate: null, vigorous: null },
      },
    ] as Parameters<typeof mapDailySummaries>[0]);
    expect(value(mapped, MetricType.DAILY_ACTIVE_MINUTES)).toBe(30);
    // Null intensity minutes produce no active-minutes value at all.
    expect(mapped.filter((entry) => entry.date === '2026-12-06')).toHaveLength(
      0,
    );
  });
  it('maps sleep summaries to hours and skips zero naps', () => {
    const mapped = mapSleepSummaries([
      {
        calendarDate: '2026-12-05',
        sleepTimeSeconds: 25740,
        deepSleepSeconds: 3960,
        lightSleepSeconds: 15480,
        remSleepSeconds: 5400,
        awakeSleepSeconds: 900,
        napTimeSeconds: 0,
        averageRespirationValue: 13,
        averageSpO2Value: 96,
      },
      {
        calendarDate: '2026-12-06',
        sleepTimeSeconds: 27000,
        napTimeSeconds: 5400,
      },
    ] as Parameters<typeof mapSleepSummaries>[0]);
    expect(value(mapped, MetricType.SLEEP_DURATION)).toBeCloseTo(7.15);
    expect(value(mapped, MetricType.SLEEP_DEEP_DURATION)).toBeCloseTo(1.1);
    expect(value(mapped, MetricType.SLEEP_LIGHT_DURATION)).toBeCloseTo(4.3);
    expect(value(mapped, MetricType.SLEEP_REM_DURATION)).toBeCloseTo(1.5);
    expect(value(mapped, MetricType.SLEEP_AWAKE_DURATION)).toBeCloseTo(0.25);
    expect(value(mapped, MetricType.SLEEP_RESPIRATION_AVG)).toBe(13);
    expect(value(mapped, MetricType.SLEEP_SPO2_AVG)).toBe(96);
    // Zero nap is the absence of a nap, not a measurement.
    expect(
      mapped.filter((entry) => entry.type === MetricType.NAP_DURATION),
    ).toEqual([
      { type: MetricType.NAP_DURATION, date: '2026-12-06', value: 1.5 },
    ]);
  });
  it('maps nightly HRV, treating the weekly average as RMSSD', () => {
    const mapped = mapHrv([
      {
        calendarDate: '2026-12-05',
        weeklyAvg: 40,
        lastNightAvg: 36,
        lastNight5MinHigh: 54,
      },
    ] as Parameters<typeof mapHrv>[0]);
    expect(mapped).toEqual([
      { type: MetricType.HRV_LAST_NIGHT_AVG, date: '2026-12-05', value: 36 },
      {
        type: MetricType.HRV_LAST_NIGHT_5MIN_HIGH,
        date: '2026-12-05',
        value: 54,
      },
      { type: MetricType.RMSSD, date: '2026-12-05', value: 40 },
    ]);
  });
  it('maps maxmet per sport with its own calendar date', () => {
    const mapped = mapMaxmet([
      {
        generic: { calendarDate: '2026-12-05', vo2MaxValue: 58 },
        cycling: { calendarDate: '2026-12-04', vo2MaxValue: 59 },
      },
      { cycling: { calendarDate: '2026-12-06' } },
    ] as Parameters<typeof mapMaxmet>[0]);
    expect(mapped).toEqual([
      { type: MetricType.VO2MAX, date: '2026-12-05', value: 58 },
      { type: MetricType.VO2MAX_CYCLING, date: '2026-12-04', value: 59 },
    ]);
  });
  it('maps weight from grams to kilograms and skips absent composition fields', () => {
    const mapped = mapWeight([
      {
        calendarDate: '2026-12-06',
        weight: 62800,
        bmi: 21.4767,
        bodyFat: null,
        bodyWater: null,
      },
      {
        calendarDate: '2026-12-07',
        weight: 63100,
        bmi: 21.58,
        bodyFat: 21.4,
        bodyWater: 55.2,
      },
    ] as Parameters<typeof mapWeight>[0]);
    expect(value(mapped, MetricType.WEIGHT)).toBeCloseTo(62.8);
    expect(value(mapped, MetricType.BMI)).toBeCloseTo(21.4767);
    expect(value(mapped, MetricType.BODY_FAT)).toBe(21.4);
    expect(value(mapped, MetricType.BODY_WATER)).toBe(55.2);
    expect(mapped.filter((entry) => entry.date === '2026-12-06')).toHaveLength(
      2,
    );
  });
  it('skips null, negative and non-finite measurements', () => {
    const mapped = mapDailySummaries([
      {
        calendarDate: '2026-12-05',
        movement: { steps: { value: -5, distanceInMeters: Number.NaN } },
        heartRate: { restingValue: null },
        calories: { burnedTotal: undefined },
      },
    ] as Parameters<typeof mapDailySummaries>[0]);
    expect(mapped).toEqual([]);
  });
});
