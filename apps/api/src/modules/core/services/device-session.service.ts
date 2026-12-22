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

    const events = await this.prisma.event.findMany({
      where: {
        athleteId,
        type: 'TRAINING',
        startDate: { gte: start, lt: end },
      },
      include: SESSION_INCLUDE,
      orderBy: { startDate: 'asc' },
    });
    return events.map((event) => DeviceSessionService.toSession(event));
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
    return DeviceSessionService.toSession(event);
  }

  private static toSession(event: {
    eventId: number;
    name: string;
    startDate: Date;
    training?: {
      sport?: string;
      description?: string;
      workout?: { steps?: unknown[] } | null;
    } | null;
  }): DeviceSession {
    const steps = (event.training?.workout?.steps ?? []) as RawWorkoutStep[];
    return {
      id: event.eventId,
      name: event.name,
      sport: event.training?.sport ?? null,
      description: event.training?.description ?? '',
      startDate: event.startDate.toISOString(),
      workoutSteps: steps.map((step) => DeviceSessionService.toStep(step)),
    };
  }

  private static toStep(step: RawWorkoutStep): DeviceSessionStep {
    return {
      orderIndex: step.orderIndex,
      stepType: step.stepType,
      name: step.name ?? null,
      notes: step.notes ?? '',
      durationType: step.durationType,
      durationValue: step.durationValue ?? null,
      durationTarget: step.durationTarget ?? null,
      exerciseRef: step.exerciseRef ?? null,
      targets: (step.targets ?? []).map((t) => ({
        targetType: t.targetType,
        targetMin: t.targetMin ?? null,
        targetMax: t.targetMax ?? null,
        targetValue: t.targetValue ?? null,
        metricType: t.metricType ?? null,
        zoneReference: t.zoneReference ?? null,
      })),
      repeatBlock: step.repeatBlock
        ? {
            repetitions: step.repeatBlock.repetitions,
            intervalSeconds: step.repeatBlock.intervalSeconds ?? null,
            timeCapSeconds: step.repeatBlock.timeCapSeconds ?? null,
            childSteps: (step.repeatBlock.childSteps ?? []).map((child) =>
              DeviceSessionService.toStep(child),
            ),
          }
        : null,
    };
  }
}
