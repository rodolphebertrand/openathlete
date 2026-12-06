import axios from 'axios';
import { z } from 'zod';

import { Injectable } from '@nestjs/common';

const BASE = 'https://personal.connectapi.garmin.com';
const TOKEN_PATH =
  '/personalapitoken-service/personal-api/personal-api-key/token';
const MAX_BYTES = 25 * 1024 * 1024;
export class GarminPersonalError extends Error {
  constructor(
    readonly code:
      | 'key_required'
      | 'rate_limited'
      | 'unavailable'
      | 'invalid_response'
      | 'access_denied',
  ) {
    super(code);
  }
}
export interface PersonalCredentials {
  apiKey: string;
  token: string;
  expiresAt: number;
}
export const garminActivityId = z.union([
  z.string().regex(/^[1-9]\d{0,19}$/),
  z.number().int().positive().safe().transform(String),
]);
export const activityListSchema = z.array(
  z.object({
    activityId: garminActivityId,
    activityName: z.string().max(500).optional(),
  }),
);

// ---- Health-metric endpoints (Personal API, probed 2026-12) ----
// Garmin omits every section and field it has no data for, so all measurements
// are nullable/optional; only the shape of what IS returned is validated.
export const personalDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    // Calendar-date round trip, mirroring the shared DTO date schema:
    // '2026-13-45' matches the regex but is not a real date.
    const parsed = new Date(`${value}T00:00:00Z`);
    return (
      Number.isFinite(parsed.getTime()) &&
      parsed.toISOString().slice(0, 10) === value
    );
  });
const measurement = z.number().finite().nullable().optional();
export const dailySummariesSchema = z.object({
  data: z
    .array(
      z.object({
        calendarDate: personalDate,
        movement: z
          .object({
            steps: z
              .object({ value: measurement, distanceInMeters: measurement })
              .optional(),
            floorsAscended: z.object({ value: measurement }).optional(),
          })
          .optional(),
        calories: z
          .object({
            burnedTotal: measurement,
            burnedActive: measurement,
            burnedResting: measurement,
          })
          .optional(),
        heartRate: z
          .object({
            restingValue: measurement,
            minValue: measurement,
            maxValue: measurement,
          })
          .optional(),
        intensityMinutes: z
          .object({ moderate: measurement, vigorous: measurement })
          .optional(),
        stress: z
          .object({
            avgLevel: measurement,
            maxLevel: measurement,
            totalDurationInMillis: measurement,
            restDurationInMillis: measurement,
            activityDurationInMillis: measurement,
            lowStressDurationInMillis: measurement,
            mediumStressDurationInMillis: measurement,
            highStressDurationInMillis: measurement,
          })
          .optional(),
        bodyBattery: z
          .object({ chargedValue: measurement, drainedValue: measurement })
          .optional(),
        respiration: z.object({ avgValue: measurement }).optional(),
        pulseOx: z
          .object({ avgValue: measurement, minValue: measurement })
          .optional(),
      }),
    )
    .max(400),
});
export const sleepSummariesSchema = z
  .array(
    z.object({
      calendarDate: personalDate,
      sleepTimeSeconds: measurement,
      deepSleepSeconds: measurement,
      lightSleepSeconds: measurement,
      remSleepSeconds: measurement,
      awakeSleepSeconds: measurement,
      napTimeSeconds: measurement,
      averageRespirationValue: measurement,
      averageSpO2Value: measurement,
    }),
  )
  .max(64);
export const weightAllSchema = z
  .array(
    z.object({
      calendarDate: personalDate,
      weight: measurement,
      bmi: measurement,
      bodyFat: measurement,
      bodyWater: measurement,
    }),
  )
  // One entry per measurement: athletes weighing twice a day over a 180-day
  // window can exceed 200, so the cap leaves room for that.
  .max(1000);
export const hrvDailySchema = z.object({
  hrvSummaries: z
    .array(
      z.object({
        calendarDate: personalDate,
        weeklyAvg: measurement,
        lastNightAvg: measurement,
        lastNight5MinHigh: measurement,
      }),
    )
    .max(400),
});
export const maxmetDailySchema = z
  .array(
    z.object({
      generic: z
        .object({ calendarDate: personalDate, vo2MaxValue: measurement })
        .optional(),
      cycling: z
        .object({ calendarDate: personalDate, vo2MaxValue: measurement })
        .optional(),
    }),
  )
  .max(400);

@Injectable()
export class GarminPersonalClient {
  // Fixed origin, no redirects, bounded responses; no raw Axios error can escape with headers.
  private async request(
    method: 'GET' | 'POST',
    path: string,
    authorization: string,
    params?: Record<string, string | number>,
    binary = false,
  ): Promise<unknown> {
    try {
      const response = await axios.request({
        method,
        url: BASE + path,
        headers: {
          Authorization: authorization,
          // Garmin serves FIT archives as application/x-zip-compressed.
          // Requiring application/zip causes its content negotiation to return 406.
          Accept: '*/*',
        },
        params,
        timeout: 30000,
        maxRedirects: 0,
        maxContentLength: MAX_BYTES,
        maxBodyLength: MAX_BYTES,
        responseType: binary ? 'arraybuffer' : 'text',
        transformResponse: [(data: unknown) => data],
      });
      return response.data;
    } catch (error) {
      const status = axios.isAxiosError(error)
        ? error.response?.status
        : undefined;
      throw new GarminPersonalError(
        status === 401 ||
          (status === 403 && method === 'POST' && path === TOKEN_PATH)
          ? 'key_required'
          : status === 403
            ? 'access_denied'
            : status === 429
              ? 'rate_limited'
              : 'unavailable',
      );
    }
  }
  async authorize(apiKey: string): Promise<PersonalCredentials> {
    const value = await this.request('POST', TOKEN_PATH, `ApiKey ${apiKey}`);
    try {
      const token = z.string().trim().max(32000).parse(value);
      const parts = token.split('.');
      if (
        parts.length !== 3 ||
        !parts.every((part) => /^[A-Za-z0-9_-]+$/.test(part))
      )
        throw new Error();
      // Only cache expiry metadata from Garmin's HTTPS response, never use it as app authentication.
      const { exp } = z
        .object({ exp: z.number().int().positive() })
        .parse(JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')));
      if (exp * 1000 <= Date.now()) throw new Error();
      return {
        apiKey,
        token,
        expiresAt: Math.min(exp * 1000, Date.now() + 86400000),
      };
    } catch {
      throw new GarminPersonalError('invalid_response');
    }
  }
  async get(
    credentials: PersonalCredentials,
    path: string,
    params?: Record<string, string | number>,
    binary = false,
  ): Promise<unknown> {
    const value = await this.request(
      'GET',
      path,
      `Bearer ${credentials.token}`,
      params,
      binary,
    );
    if (binary) return Buffer.from(value as ArrayBuffer);
    if (value === '') return null;
    try {
      return JSON.parse(z.string().parse(value));
    } catch {
      throw new GarminPersonalError('invalid_response');
    }
  }
  activities(
    credentials: PersonalCredentials,
    startDate: string,
    endDate: string,
    start: number,
  ) {
    return this.get(
      credentials,
      '/activitylist-service/activities/search/activities',
      {
        start,
        limit: 100,
        startDate,
        endDate,
        sortOrder: 'asc',
        excludeChildren: 'true',
      },
    ).then((data) => {
      const parsed = activityListSchema.max(100).safeParse(data);
      if (!parsed.success) throw new GarminPersonalError('invalid_response');
      return parsed.data;
    });
  }
  /**
   * v2 daily summaries: steps, distance, floors, calories, heart rate,
   * intensity minutes, stress, body battery, respiration and SpO2 in one call.
   */
  async dailySummaries(
    credentials: PersonalCredentials,
    startDate: string,
    endDate: string,
  ) {
    return this.get(credentials, '/usersummary-service/v2/dailysummaries', {
      startDate,
      endDate,
    }).then((data) => {
      const parsed = dailySummariesSchema.safeParse(data);
      if (!parsed.success) throw new GarminPersonalError('invalid_response');
      return parsed.data.data;
    });
  }
  /** Per-night sleep stages plus sleep-time respiration and SpO2. Garmin caps the range around 30 days. */
  async sleepSummaries(
    credentials: PersonalCredentials,
    startDate: string,
    endDate: string,
  ) {
    return this.get(
      credentials,
      '/sleep-service/sleep/dailySleepSummariesByDate',
      { startDate, endDate },
    ).then((data) => {
      const parsed = sleepSummariesSchema.safeParse(data);
      if (!parsed.success) throw new GarminPersonalError('invalid_response');
      return parsed.data;
    });
  }
  /** Daily weights, including body-composition fields when a compatible scale is used. Garmin caps the range below 366 days. */
  async weightAll(
    credentials: PersonalCredentials,
    startDate: string,
    endDate: string,
  ) {
    return this.get(
      credentials,
      `/weight-service/weight/all/${personalDate.parse(startDate)}/${personalDate.parse(endDate)}`,
    ).then((data) => {
      const parsed = weightAllSchema.safeParse(data);
      if (!parsed.success) throw new GarminPersonalError('invalid_response');
      return parsed.data;
    });
  }
  /** Nightly HRV: last-night average and 5-minute high, plus the weekly RMSSD-based average. */
  async hrvDaily(
    credentials: PersonalCredentials,
    startDate: string,
    endDate: string,
  ) {
    return this.get(
      credentials,
      `/hrv-service/hrv/daily/${personalDate.parse(startDate)}/${personalDate.parse(endDate)}`,
    ).then((data) => {
      const parsed = hrvDailySchema.safeParse(data);
      if (!parsed.success) throw new GarminPersonalError('invalid_response');
      return parsed.data.hrvSummaries;
    });
  }
  /** Daily VO2max estimates per sport (generic + cycling). */
  async maxmetDaily(
    credentials: PersonalCredentials,
    startDate: string,
    endDate: string,
  ) {
    return this.get(
      credentials,
      `/metrics-service/metrics/maxmet/daily/${personalDate.parse(startDate)}/${personalDate.parse(endDate)}`,
    ).then((data) => {
      const parsed = maxmetDailySchema.safeParse(data);
      if (!parsed.success) throw new GarminPersonalError('invalid_response');
      return parsed.data;
    });
  }
  async download(credentials: PersonalCredentials, id: string) {
    return this.get(
      credentials,
      `/download-service/files/activity/${garminActivityId.parse(id)}`,
      undefined,
      true,
    ) as Promise<Buffer>;
  }
}
