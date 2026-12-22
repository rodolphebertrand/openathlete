import { Injectable } from '@nestjs/common';

import { MetricOrigin, MetricType, SportType } from '@openathlete/database';
import {
  type BestRecordDto,
  METRIC_TYPE,
  RECORD_TYPE,
  SPORT_TYPE,
  type WbalParameters,
  estimatePmax,
  estimateWbalParameters,
} from '@openathlete/shared';

import { AuthUser } from 'src/modules/auth/decorators/user.decorator';
import { PrismaService } from 'src/modules/prisma/services/prisma.service';

import { RecordService } from './record.service';

/** How far back to look for sustained best efforts (enough 5–20 min efforts). */
const RECORD_WINDOW_YEARS = 3;

/**
 * Effective power parameters for an athlete, resolved for device/apps
 * (Edge bridge — Phase 1). Each value is `manual` (override metric) when
 * present, else `estimated` (auto), else `null` (unavailable).
 *
 * - `ftp`    : FTP_CYCLING metric (no auto-estimate for FTP).
 * - `cp`     : CRITICAL_POWER_CYCLING override, else 2P estimate.
 * - `wprime` : W_PRIME_CYCLING override, else 2P estimate.
 * - `pmax`   : best short-duration estimate (option A); the PMAX_CYCLING
 *            metric provides the manual override (manual entry wins).
 * - `lthr`   : HR_THRESHOLD metric (no auto-estimate for LTHR).
 */
export interface DeviceParameters {
  ftp: number | null;
  cp: number | null;
  wprime: number | null;
  pmax: number | null;
  lthr: number | null;
}

/**
 * Source of CP and W' for the native W'bal.
 *
 * Two sources, manual override first (decision D2 — auto + manual override):
 *  1. Manual override: the athlete's latest CRITICAL_POWER_CYCLING and
 *     W_PRIME_CYCLING metric values. Each wins independently over the estimate,
 *     so an athlete can pin W' while leaving CP auto-estimated (or pin both).
 *  2. Auto-estimation: Monod-Scherrer fit (`criticalFit`) over the athlete's
 *     combined outdoor (CYCLING) + indoor (VIRTUAL_RIDE) best sustained efforts
 *     (5–20 min window — see `estimateWbalParameters`). A single source would
 *     underestimate the sustained bests (outdoor alone breaks CP).
 *
 * Returns null when a value can't be determined from either source (no pin AND
 * not enough sustained efforts) — the caller then skips the W'bal channel.
 */
@Injectable()
export class WbalService {
  constructor(
    private readonly records: RecordService,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Resolves CP and W' for an athlete's W'bal.
   *
   * A manually-entered metric wins per value; auto-estimation fills any gap.
   * `athleteId` is the activity owner; `user` carries the read authorization
   * checked by the records service.
   */
  async getParameters(
    user: AuthUser,
    athleteId: number,
  ): Promise<WbalParameters | null> {
    const [manualCp, manualWPrime] = await Promise.all([
      this.latestMetric(athleteId, METRIC_TYPE.CRITICAL_POWER_CYCLING),
      this.latestMetric(athleteId, METRIC_TYPE.W_PRIME_CYCLING),
    ]);

    // Both pinned — no estimation needed.
    if (manualCp !== null && manualWPrime !== null) {
      return { cp: manualCp, wPrime: manualWPrime, margin: 0, efforts: 0 };
    }

    // Auto-estimation fills the gaps (or everything).
    const auto = await this.estimateFromRecords(user, athleteId);
    const cp = manualCp ?? auto?.cp ?? null;
    const wPrime = manualWPrime ?? auto?.wPrime ?? null;
    if (cp === null || wPrime === null) return null;

    return {
      cp,
      wPrime,
      margin: auto?.margin ?? 0,
      efforts: auto?.efforts ?? 0,
    };
  }

  /**
   * Resolves the full power-parameter set for device/apps (Edge bridge — Phase 1).
   *
   * Each value: the athlete's latest metric wins (a manual override or a
   * previously-persisted estimate), else an auto-estimate, else `null`. CP/W'
   * use the same 2P estimate as the native W'bal; Pmax from the best
   * short-duration effort (option A — does not perturb CP/W'). FTP and LTHR are
   * metric-only (no auto-estimate). Records are fetched once and shared by the
   * CP/W' and Pmax estimates.
   *
   * Auto-estimates are persisted as ESTIMATED metrics (snapshot) so every
   * consumer reads the same values; manual entries always win and are never
   * overwritten — see `persistEstimates`.
   */
  async getDeviceParameters(
    user: AuthUser,
    athleteId: number,
  ): Promise<DeviceParameters> {
    const [cpMetric, wPrimeMetric, pmaxMetric, ftp, lthr, merged] =
      await Promise.all([
        this.latestMetric(athleteId, METRIC_TYPE.CRITICAL_POWER_CYCLING),
        this.latestMetric(athleteId, METRIC_TYPE.W_PRIME_CYCLING),
        this.latestMetric(athleteId, METRIC_TYPE.PMAX_CYCLING),
        this.latestMetric(athleteId, METRIC_TYPE.FTP_CYCLING),
        this.latestMetric(athleteId, METRIC_TYPE.HR_THRESHOLD),
        this.getMergedBestRecords(user, athleteId),
      ]);
    const auto = estimateWbalParameters(merged, SPORT_TYPE.CYCLING);
    const cp = cpMetric ?? auto?.cp ?? null;
    const wprime = wPrimeMetric ?? auto?.wPrime ?? null;
    const pmax = pmaxMetric ?? estimatePmax(merged) ?? null;
    // Persist only what resolved to no metric: a manual entry or a prior
    // estimate already wins, and we never overwrite it (snapshot model).
    await this.persistEstimates(athleteId, {
      cp: cpMetric === null ? cp : null,
      wprime: wPrimeMetric === null ? wprime : null,
      pmax: pmaxMetric === null ? pmax : null,
    });
    return { ftp, cp, wprime, pmax, lthr };
  }

  /**
   * Writes auto-estimated power parameters as ESTIMATED metrics (snapshot),
   * only for parameters that resolved to no existing metric. Manual entries
   * (origin MANUAL) always take precedence and are never touched here. Upsert
   * guards the (athlete, type, date) key against concurrent first-resolves.
   *
   * Edge case: latestMetric treats a manual pin <= 0 as "no pin", so a
   * same-day estimate overwrites a nonsensical pin — intended, a bad pin must
   * not block re-estimation.
   */
  private async persistEstimates(
    athleteId: number,
    estimates: {
      cp: number | null;
      wprime: number | null;
      pmax: number | null;
    },
  ): Promise<void> {
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    const toPersist: Array<{ type: MetricType; value: number }> = [];
    if (estimates.cp !== null) {
      toPersist.push({
        type: METRIC_TYPE.CRITICAL_POWER_CYCLING as unknown as MetricType,
        value: estimates.cp,
      });
    }
    if (estimates.wprime !== null) {
      toPersist.push({
        type: METRIC_TYPE.W_PRIME_CYCLING as unknown as MetricType,
        value: estimates.wprime,
      });
    }
    if (estimates.pmax !== null) {
      toPersist.push({
        type: METRIC_TYPE.PMAX_CYCLING as unknown as MetricType,
        value: estimates.pmax,
      });
    }
    for (const { type, value } of toPersist) {
      await this.prisma.athleteMetric.upsert({
        where: { athleteId_type_date: { athleteId, type, date: today } },
        create: {
          athleteId,
          type,
          date: today,
          value,
          origin: MetricOrigin.ESTIMATED,
        },
        update: { value, origin: MetricOrigin.ESTIMATED },
      });
    }
  }

  /**
   * Latest dated value of a metric for the athlete, or null when never entered.
   * Backs the manual W'bal override (D2).
   */
  private async latestMetric(
    athleteId: number,
    type: METRIC_TYPE,
  ): Promise<number | null> {
    const metric = await this.prisma.athleteMetric.findFirst({
      // `type` est l'enum shared METRIC_TYPE ; Prisma attend son propre enum
      // MetricType (mêmes valeurs string). Cast nominal — runtime inchangé.
      where: { athleteId, type: type as unknown as MetricType },
      orderBy: { date: 'desc' },
      select: { value: true },
    });
    // Guard a nonsensical pin (<= 0): fall back to auto-estimation rather than
    // feeding wbalStream an invalid CP/W' (which would throw and drop the curve).
    return metric !== null && metric.value > 0 ? metric.value : null;
  }

  /**
   * Combined CYCLING + VIRTUAL_RIDE bests (per duration) over the sustained
   * effort window. Shared by the W'bal estimate and the device parameters
   * (Pmax reads the same merged records — fetched once).
   */
  private async getMergedBestRecords(
    user: AuthUser,
    athleteId: number,
  ): Promise<BestRecordDto[]> {
    const to = new Date();
    const from = new Date(
      to.getTime() - RECORD_WINDOW_YEARS * 365 * 24 * 60 * 60 * 1000,
    );
    const [cycling, virtual] = await Promise.all([
      this.records.getRecords(user, {
        athleteId,
        sport: SPORT_TYPE.CYCLING as unknown as SportType,
        from,
        to,
      }),
      this.records.getRecords(user, {
        athleteId,
        sport: SPORT_TYPE.VIRTUAL_RIDE as unknown as SportType,
        from,
        to,
      }),
    ]);
    return this.mergeBestPerDuration([...cycling, ...virtual]);
  }

  /**
   * Auto CP/W' from the athlete's combined CYCLING + VIRTUAL_RIDE best efforts.
   * Neither sport alone is enough: outdoor-only breaks CP, indoor-only misses
   * the short sprints. Best-of-both gives the sustained-effort curve the fit
   * needs.
   */
  private async estimateFromRecords(
    user: AuthUser,
    athleteId: number,
  ): Promise<WbalParameters | null> {
    const merged = await this.getMergedBestRecords(user, athleteId);
    return estimateWbalParameters(merged, SPORT_TYPE.CYCLING);
  }

  /**
   * Keeps, for each power duration, the highest watts — the best of outdoor
   * vs indoor. Records of different sports never compare on their own.
   */
  private mergeBestPerDuration(records: BestRecordDto[]): BestRecordDto[] {
    const best = new Map<number, BestRecordDto>();
    for (const record of records) {
      if (record.type !== RECORD_TYPE.POWER || record.duration === null) {
        continue;
      }
      const current = best.get(record.duration);
      if (!current || record.value > current.value) {
        best.set(record.duration, record);
      }
    }
    return [...best.values()];
  }
}
