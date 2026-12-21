import { Injectable, NotFoundException } from '@nestjs/common';

import { PrismaService } from 'src/modules/prisma/services/prisma.service';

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
 * apps. Scoped by athleteId (no CASL) — same posture as the device power
 * parameters endpoint.
 */
@Injectable()
export class DeviceSessionService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Today's TRAINING sessions, earliest first. The day boundary is UTC; an
   * athlete-timezone boundary can be layered on later if a session ever lands
   * on the wrong side of midnight.
   */
  async getTodaySessions(athleteId: number): Promise<DeviceSession[]> {
    const start = new Date();
    start.setUTCHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 1);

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

  /** A single TRAINING session by id, scoped to the athlete. */
  async getSession(
    athleteId: number,
    eventId: number,
  ): Promise<DeviceSession> {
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
    const steps = (event.training?.workout?.steps ?? []) as Record<
      string,
      any
    >[];
    return {
      id: event.eventId,
      name: event.name,
      sport: event.training?.sport ?? null,
      description: event.training?.description ?? '',
      startDate: event.startDate.toISOString(),
      workoutSteps: steps.map((step) => DeviceSessionService.toStep(step)),
    };
  }

  private static toStep(step: Record<string, any>): DeviceSessionStep {
    return {
      orderIndex: step.orderIndex,
      stepType: step.stepType,
      name: step.name ?? null,
      notes: step.notes ?? '',
      durationType: step.durationType,
      durationValue: step.durationValue ?? null,
      durationTarget: step.durationTarget ?? null,
      exerciseRef: step.exerciseRef ?? null,
      targets: (step.targets ?? []).map((t: Record<string, any>) => ({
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
            childSteps: (step.repeatBlock.childSteps ?? []).map(
              (child: Record<string, any>) => DeviceSessionService.toStep(child),
            ),
          }
        : null,
    };
  }
}