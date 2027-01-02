import { Injectable, NotFoundException } from '@nestjs/common';

import {
  addDaysToDateKey,
  startOfZonedDay,
  validTimeZone,
  zonedClock,
} from 'src/common/utils/time-zone';
import { AuthUser } from 'src/modules/auth/decorators/user.decorator';
import { PrismaService } from 'src/modules/prisma/services/prisma.service';

import { RecordService } from './record.service';

/** A single workout step, flattened for Edge devices. */
export interface DeviceSessionStep {
  orderIndex: number;
  stepType: string;
  name: string | null;
  notes: string;
  durationType: string;
  durationValue: number | null;
  durationTarget: number | null;
  exerciseRef: string | null;
  targets: DeviceSessionTarget[];
  repeatBlock: DeviceSessionRepeat | null;
}

export interface DeviceSessionTarget {
  targetType: string;
  targetMin: number | null;
  targetMax: number | null;
  targetValue: number | null;
  metricType: string | null;
  zoneReference: unknown;
}

export interface DeviceSessionRepeat {
  repetitions: number;
  intervalSeconds: number | null;
  timeCapSeconds: number | null;
  childSteps: DeviceSessionStep[];
}

/** One training session of the day, as the Edge apps consume it. */
export interface DeviceSession {
  id: number;
  name: string;
  sport: string | null;
  description: string;
  startDate: string;
  workoutSteps: DeviceSessionStep[];
}

/** Raw workout step shape as it comes from Prisma's JSON relations. */
interface RawWorkoutStep {
  orderIndex: number;
  stepType: string;
  name?: string | null;
  notes?: string | null;
  durationType: string;
  durationValue?: number | null;
  durationTarget?: number | null;
  exerciseRef?: string | null;
  targets?: RawWorkoutTarget[] | null;
  repeatBlock?: RawWorkoutRepeat | null;
}

interface RawWorkoutTarget {
  targetType: string;
  targetMin?: number | null;
  targetMax?: number | null;
  targetValue?: number | null;
  metricType?: string | null;
  zoneReference?: unknown;
}

interface RawWorkoutRepeat {
  repetitions: number;
  intervalSeconds?: number | null;
  timeCapSeconds?: number | null;
  childSteps?: RawWorkoutStep[] | null;
}

/**
 * An athlete training zone with its bounded values, used to resolve ZONE
 * workout targets into concrete POWER/HEARTRATE/PACE targets the Edge apps
 * understand. Mirrors the shape Prisma returns for
 * `trainingZone.findMany({ include: { values: true } })`.
 */
interface RawTrainingZone {
  trainingZoneId: number;
  type: string;
  values?: RawTrainingZoneValue[] | null;
}

interface RawTrainingZoneValue {
  min: number;
  max: number;
  sports?: string[] | null;
}

/**
 * Include tree that pulls the whole structured workout (steps, targets, repeat
 * blocks) in one round-trip — mirrors EVENT_INCLUDES minus the calendar-only
 * bits (relatedActivity). Child steps carry their targets but not a nested
 * repeat block, matching EVENT_INCLUDES depth.
 */
const SESSION_INCLUDE = {
  training: {
    include: {
      workout: {
        include: {
          steps: {
            include: {
              targets: true,
              repeatBlock: {
                include: {
                  childSteps: {
                    include: { targets: true },
                    orderBy: { orderIndex: 'asc' as const },
                  },
                },
              },
            },
            orderBy: { orderIndex: 'asc' as const },
          },
        },
      },
    },
  },
};

/**
 * Read-only session lookup for Edge devices (PAT auth). Returns the athlete's
 * training sessions for today, or a single session by id, flattened to
 * { id, name, sport, description, workoutSteps } for Intervals-Workout-style
 * apps. Scoped and authorized by athleteId: every read goes through
 * RecordService.targetAthleteId, which enforces the same CASL check as
 * /device/parameters — a PAT can only reach its own athlete's plan unless
 * the token owner may read that athlete (coach case).
 *
 * ZONE workout targets are resolved here into concrete targets (watts, bpm)
 * from the athlete's own zones. The Edge apps only act on a concrete
 * targetType target — a bare ZONE target carries just a zone id and no bound,
 * so the app skips it, which made zone-based workouts (e.g. a 40min Z4 race
 * effort) invisible on the device even though they were stored correctly.
 * PACE zones pass through untouched (min/km vs m/s contract unconfirmed).
 */
@Injectable()
export class DeviceSessionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly records: RecordService,
  ) {}

  /**
   * Today's TRAINING sessions, earliest first. The day boundary follows the
   * athlete's timezone (UTC fallback when the athlete or timezone is unknown):
   * a 12:00 session in Montreal stays visible until local midnight, not until
   * 19:00 UTC — otherwise the app shows a silent rest every evening.
   */
  async getTodaySessions(
    user: AuthUser,
    athleteId: number,
  ): Promise<DeviceSession[]> {
    await this.records.targetAthleteId(user, athleteId);
    const athlete = await this.prisma.athlete.findUnique({
      where: { athleteId },
      select: { user: { select: { timeZone: true } } },
    });
    const timeZone = validTimeZone(athlete?.user?.timeZone);
    const localDate = zonedClock(new Date(), timeZone).date;
    const start = startOfZonedDay(localDate, timeZone);
    const end = startOfZonedDay(addDaysToDateKey(localDate, 1), timeZone);

    const [events, zones] = await Promise.all([
      this.prisma.event.findMany({
        where: {
          athleteId,
          type: 'TRAINING',
          startDate: { gte: start, lt: end },
        },
        include: SESSION_INCLUDE,
        orderBy: { startDate: 'asc' },
      }),
      this.loadZones(athleteId),
    ]);
    return events.map((event) =>
      DeviceSessionService.toSession(event, zones as RawTrainingZone[]),
    );
  }

  /** A single TRAINING session by id, scoped and authorized to the athlete. */
  async getSession(
    user: AuthUser,
    athleteId: number,
    eventId: number,
  ): Promise<DeviceSession> {
    await this.records.targetAthleteId(user, athleteId);
    const event = await this.prisma.event.findFirst({
      where: { eventId, athleteId, type: 'TRAINING' },
      include: SESSION_INCLUDE,
    });
    if (!event) {
      throw new NotFoundException('Session not found');
    }
    const zones = (await this.loadZones(athleteId)) as RawTrainingZone[];
    return DeviceSessionService.toSession(event, zones);
  }

  /** The athlete's training zones with their bounded values (ZONE resolution). */
  private async loadZones(athleteId: number) {
    return this.prisma.trainingZone.findMany({
      where: { athleteId },
      include: { values: true },
    });
  }

  private static toSession(
    event: {
      eventId: number;
      name: string;
      startDate: Date;
      training?: {
        sport?: string;
        description?: string;
        workout?: { steps?: unknown[] } | null;
      } | null;
    },
    zones: RawTrainingZone[],
  ): DeviceSession {
    const sport = event.training?.sport ?? null;
    const steps = (event.training?.workout?.steps ?? []) as RawWorkoutStep[];
    return {
      id: event.eventId,
      name: event.name,
      sport,
      description: event.training?.description ?? '',
      startDate: event.startDate.toISOString(),
      workoutSteps: steps.map((step) =>
        DeviceSessionService.toStep(step, zones, sport),
      ),
    };
  }

  private static toStep(
    step: RawWorkoutStep,
    zones: RawTrainingZone[],
    sport: string | null,
  ): DeviceSessionStep {
    return {
      orderIndex: step.orderIndex,
      stepType: step.stepType,
      name: step.name ?? null,
      notes: step.notes ?? '',
      durationType: step.durationType,
      durationValue: step.durationValue ?? null,
      durationTarget: step.durationTarget ?? null,
      exerciseRef: step.exerciseRef ?? null,
      targets: (step.targets ?? []).map((t) =>
        DeviceSessionService.toTarget(t, zones, sport),
      ),
      repeatBlock: step.repeatBlock
        ? {
            repetitions: step.repeatBlock.repetitions,
            intervalSeconds: step.repeatBlock.intervalSeconds ?? null,
            timeCapSeconds: step.repeatBlock.timeCapSeconds ?? null,
            childSteps: (step.repeatBlock.childSteps ?? []).map((child) =>
              DeviceSessionService.toStep(child, zones, sport),
            ),
          }
        : null,
    };
  }

  /**
   * Map one stored target to the device payload. A ZONE target carries only a
   * trainingZoneId (no bounds), which the Edge apps cannot act on; resolve it
   * against the athlete's zones into a concrete POWER/HEARTRATE target with
   * min/max. When the zone cannot be resolved — PACE (min/km bounds would need
   * an m/s conversion the device contract has not confirmed), unknown id, no
   * value for the sport, or several conflicting values — the target is passed
   * through untouched so the app simply skips it, never a wrong number.
   */
  private static toTarget(
    t: RawWorkoutTarget,
    zones: RawTrainingZone[],
    sport: string | null,
  ): DeviceSessionTarget {
    const base: DeviceSessionTarget = {
      targetType: t.targetType,
      targetMin: t.targetMin ?? null,
      targetMax: t.targetMax ?? null,
      targetValue: t.targetValue ?? null,
      metricType: t.metricType ?? null,
      zoneReference: t.zoneReference ?? null,
    };
    if (t.targetType !== 'ZONE' || !Number.isFinite(t.targetValue)) {
      return base;
    }
    const resolved = DeviceSessionService.resolveZone(
      t.targetValue as number,
      zones,
      sport,
    );
    if (!resolved) {
      return base;
    }
    return {
      targetType: resolved.type,
      targetMin: resolved.min,
      targetMax: resolved.max,
      targetValue: null,
      metricType: null,
      zoneReference: t.zoneReference ?? null,
    };
  }

  /**
   * The single bounded value of a zone that applies to the sport: the sport's
   * own value, else the zone's value for every sport. Mirrors zoneValueForSport
   * in training-load.ts. Null when none or several apply, so the caller leaves
   * the target untouched rather than guessing a bound.
   */
  private static resolveZone(
    trainingZoneId: number,
    zones: RawTrainingZone[],
    sport: string | null,
  ): { type: string; min: number; max: number } | null {
    const zone = zones.find((z) => z.trainingZoneId === trainingZoneId);
    if (!zone) return null;
    // PACE zones store decimal min/km bounds, but concrete PACE device targets
    // use m/s by platform convention — and the Edge apps' PACE unit contract is
    // not yet confirmed. Pass PACE through untouched (it stays a ZONE target the
    // app skips) rather than emit a wrong number; revisit once the device PACE
    // contract is pinned. POWER and HEARTRATE bounds are unambiguous.
    if (zone.type === 'PACE') return null;
    const values = zone.values ?? [];
    const specific = values.filter(
      (v) => sport && v.sports && v.sports.includes(sport),
    );
    const generic = values.filter((v) => !v.sports || v.sports.length === 0);
    const applicable = specific.length ? specific : generic;
    if (applicable.length !== 1) return null;
    const [value] = applicable;
    if (
      !Number.isFinite(value.min) ||
      !Number.isFinite(value.max) ||
      value.min > value.max
    ) {
      return null;
    }
    return { type: zone.type, min: value.min, max: value.max };
  }
}
