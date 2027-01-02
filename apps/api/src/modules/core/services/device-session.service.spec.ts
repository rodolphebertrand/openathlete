import { ForbiddenException } from '@nestjs/common';

import { AuthUser } from 'src/modules/auth/decorators/user.decorator';
import { PrismaService } from 'src/modules/prisma/services/prisma.service';

import { DeviceSessionService } from './device-session.service';
import { RecordService } from './record.service';

type FindManyArgs = {
  where: {
    athleteId: number;
    type: string;
    startDate: { gte: Date; lt: Date };
  };
};

const user = { userId: 1 } as unknown as AuthUser;

function setup(timeZone: string | null, athleteExists = true) {
  const findUnique = jest.fn(async () =>
    athleteExists ? { user: { timeZone } } : null,
  );
  const findMany = jest.fn(async (_: FindManyArgs) => []);
  const trainingZoneFindMany = jest.fn(async () => []);
  const prisma = {
    athlete: { findUnique },
    event: { findMany },
    trainingZone: { findMany: trainingZoneFindMany },
  };
  const records = {
    targetAthleteId: jest.fn(
      async (_u: AuthUser, athleteId: number) => athleteId,
    ),
  };
  const service = new DeviceSessionService(
    prisma as unknown as PrismaService,
    records as unknown as RecordService,
  );
  return { service, findUnique, findMany, trainingZoneFindMany, records };
}

const bounds = (
  findMany: ReturnType<typeof setup>['findMany'],
): { gte: Date; lt: Date } =>
  (findMany.mock.calls[0] as [FindManyArgs])[0].where.startDate;

describe('DeviceSessionService.getTodaySessions — athlete-timezone day boundary', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('keeps the session visible after 19:00 UTC: 19:30 local still sees the 12:00 session', async () => {
    // 2026-12-21T19:30 EST = 2026-12-22T00:30Z — the UTC day has already
    // rolled to Dec 22, the athlete's local day has not. Old UTC logic lost
    // the 12:00 local session (17:00Z) here → silent rest on the Edge app.
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-21T19:30:00-05:00'));
    const { service, findMany } = setup('America/Toronto');

    await service.getTodaySessions(user, 12);

    const { gte, lt } = bounds(findMany);
    // Local midnight Dec 21 EST = 05:00Z; next local midnight Dec 22 = 05:00Z.
    expect(gte.toISOString()).toBe('2026-12-21T05:00:00.000Z');
    expect(lt.toISOString()).toBe('2026-12-22T05:00:00.000Z');
  });

  it('falls back to the UTC day when the athlete or the timezone is unknown', async () => {
    // 19:30 EST = 00:30Z the next day: the UTC day has already rolled over,
    // so the fallback window is the UTC day of Dec 22 (old behavior kept for
    // athletes without a known timezone).
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-21T19:30:00-05:00'));
    const { service, findMany } = setup(null);

    await service.getTodaySessions(user, 12);

    const { gte, lt } = bounds(findMany);
    expect(gte.toISOString()).toBe('2026-12-22T00:00:00.000Z');
    expect(lt.toISOString()).toBe('2026-12-23T00:00:00.000Z');
  });

  it('falls back to the UTC day when the athlete row is missing', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-21T12:00:00-05:00'));
    const { service, findMany } = setup(null, false);

    await service.getTodaySessions(user, 999);

    const { gte, lt } = bounds(findMany);
    expect(gte.toISOString()).toBe('2026-12-21T00:00:00.000Z');
    expect(lt.toISOString()).toBe('2026-12-22T00:00:00.000Z');
  });

  it('handles the DST spring-forward day (23-hour local day, America/Toronto)', async () => {
    // 2026-03-08 is the US spring-forward day: local midnight Mar 8 is still
    // EST (05:00Z), next local midnight Mar 9 is EDT (04:00Z) → 23h window.
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-03-08T12:00:00-04:00'));
    const { service, findMany } = setup('America/Toronto');

    await service.getTodaySessions(user, 12);

    const { gte, lt } = bounds(findMany);
    expect(gte.toISOString()).toBe('2026-03-08T05:00:00.000Z');
    expect(lt.toISOString()).toBe('2026-03-09T04:00:00.000Z');
  });

  it('looks the timezone up by athleteId with the expected select', async () => {
    const { service, findUnique } = setup('America/Toronto');

    await service.getTodaySessions(user, 42);

    expect(findUnique).toHaveBeenCalledWith({
      where: { athleteId: 42 },
      select: { user: { select: { timeZone: true } } },
    });
  });
});

describe('DeviceSessionService — athlete scoping (CASL)', () => {
  it('propage le 403 de targetAthleteId sans lire les séances', async () => {
    const { service, findMany, records } = setup('America/Toronto');
    records.targetAthleteId.mockRejectedValueOnce(
      new ForbiddenException('Not allowed to access this athlete'),
    );

    await expect(service.getTodaySessions(user, 999)).rejects.toThrow(
      ForbiddenException,
    );
    expect(findMany).not.toHaveBeenCalled();
  });
});

describe('DeviceSessionService — ZONE target resolution (Edge apps)', () => {
  // Rodolphe's power zones @ FTP 252: Z1 0-140, Z4 229-266 (Seuil), Z5 267-304 (VO2max).
  const powerZones = [
    {
      trainingZoneId: 6,
      type: 'POWER',
      values: [{ min: 0, max: 140, sports: [] }],
    },
    {
      trainingZoneId: 9,
      type: 'POWER',
      values: [{ min: 229, max: 266, sports: [] }],
    },
    {
      trainingZoneId: 10,
      type: 'POWER',
      values: [{ min: 267, max: 304, sports: [] }],
    },
  ];

  function setupSession(
    steps: unknown[],
    zones: unknown[] = powerZones,
    sport = 'CYCLING',
  ) {
    const event = {
      eventId: 2535,
      name: 'S10 Dim — SRC Race MyWhoosh',
      startDate: new Date('2027-01-03T13:00:00.000Z'),
      training: { sport, description: 'SRC', workout: { steps } },
    };
    const findFirst = jest.fn(async () => event);
    const prisma = {
      athlete: {
        findUnique: jest.fn(async () => ({
          user: { timeZone: 'America/Toronto' },
        })),
      },
      event: { findFirst, findMany: jest.fn(async () => []) },
      trainingZone: { findMany: jest.fn(async () => zones) },
    };
    const records = {
      targetAthleteId: jest.fn(
        async (_u: AuthUser, athleteId: number) => athleteId,
      ),
    };
    const service = new DeviceSessionService(
      prisma as unknown as PrismaService,
      records as unknown as RecordService,
    );
    return { service, findFirst };
  }

  const zoneStep = (orderIndex: number, targetValue: number) => ({
    orderIndex,
    stepType: 'steady',
    durationType: 'time',
    durationValue: 2400,
    targets: [{ targetType: 'ZONE', targetValue }],
  });

  it('resolves a Z4 ZONE target into a concrete POWER target (the SRC bug)', async () => {
    const { service } = setupSession([zoneStep(0, 9)]);

    const session = await service.getSession(user, 1, 2535);

    expect(session.workoutSteps[0].targets[0]).toMatchObject({
      targetType: 'POWER',
      targetMin: 229,
      targetMax: 266,
      metricType: null,
      targetValue: null,
    });
  });

  it('resolves a Z5 ZONE target to its own bounds — not hardcoded to Z4', async () => {
    const { service } = setupSession([zoneStep(0, 10)]);

    const session = await service.getSession(user, 1, 2535);

    expect(session.workoutSteps[0].targets[0]).toMatchObject({
      targetType: 'POWER',
      targetMin: 267,
      targetMax: 304,
    });
  });

  it('leaves a percent/power target untouched (no regression)', async () => {
    const { service } = setupSession([
      {
        orderIndex: 0,
        stepType: 'steady',
        durationType: 'time',
        durationValue: 30,
        targets: [
          {
            targetType: 'POWER',
            metricType: 'FTP_CYCLING',
            targetMin: 1.5,
            targetMax: 1.5,
          },
        ],
      },
    ]);

    const session = await service.getSession(user, 1, 2535);

    expect(session.workoutSteps[0].targets[0]).toMatchObject({
      targetType: 'POWER',
      metricType: 'FTP_CYCLING',
      targetMin: 1.5,
    });
  });

  it('passes a ZONE target through untouched when the zone id is unknown', async () => {
    const { service } = setupSession([zoneStep(0, 999)]);

    const session = await service.getSession(user, 1, 2535);

    expect(session.workoutSteps[0].targets[0]).toMatchObject({
      targetType: 'ZONE',
      targetValue: 999,
    });
  });

  it('prefers the sport-specific zone value over the generic one', async () => {
    const zones = [
      {
        trainingZoneId: 9,
        type: 'POWER',
        values: [
          { min: 100, max: 150, sports: [] },
          { min: 229, max: 266, sports: ['CYCLING'] },
        ],
      },
    ];
    const { service } = setupSession([zoneStep(0, 9)], zones, 'CYCLING');

    const session = await service.getSession(user, 1, 2535);

    expect(session.workoutSteps[0].targets[0]).toMatchObject({
      targetType: 'POWER',
      targetMin: 229,
      targetMax: 266,
    });
  });

  it('resolves ZONE targets inside repeat-block child steps', async () => {
    const { service } = setupSession([
      {
        orderIndex: 0,
        stepType: 'interval',
        durationType: 'time',
        repeatBlock: {
          repetitions: 5,
          childSteps: [
            {
              orderIndex: 0,
              stepType: 'steady',
              durationType: 'time',
              durationValue: 180,
              targets: [{ targetType: 'ZONE', targetValue: 9 }],
            },
          ],
        },
      },
    ]);

    const session = await service.getSession(user, 1, 2535);

    expect(
      session.workoutSteps[0].repeatBlock?.childSteps[0].targets[0],
    ).toMatchObject({ targetType: 'POWER', targetMin: 229, targetMax: 266 });
  });

  it('resolves a HEARTRATE zone to a HEARTRATE target (type mapping)', async () => {
    const hrZones = [
      {
        trainingZoneId: 20,
        type: 'HEARTRATE',
        values: [{ min: 150, max: 160, sports: [] }],
      },
    ];
    const { service } = setupSession([zoneStep(0, 20)], hrZones);

    const session = await service.getSession(user, 1, 2535);

    expect(session.workoutSteps[0].targets[0]).toMatchObject({
      targetType: 'HEARTRATE',
      targetMin: 150,
      targetMax: 160,
    });
  });

  it('passes a PACE zone through untouched (min/km vs m/s contract unconfirmed)', async () => {
    const paceZones = [
      {
        trainingZoneId: 30,
        type: 'PACE',
        values: [{ min: 4.5, max: 5.0, sports: [] }],
      },
    ];
    const { service } = setupSession([zoneStep(0, 30)], paceZones);

    const session = await service.getSession(user, 1, 2535);

    // PACE bounds are min/km but concrete device PACE targets are m/s — emitting
    // them raw would be a wrong number, so the zone is left untouched (app skips).
    expect(session.workoutSteps[0].targets[0]).toMatchObject({
      targetType: 'ZONE',
      targetValue: 30,
    });
  });
});
