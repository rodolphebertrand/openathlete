import { PrismaService } from 'src/modules/prisma/services/prisma.service';

import { DeviceSessionService } from './device-session.service';

type FindManyArgs = {
  where: {
    athleteId: number;
    type: string;
    startDate: { gte: Date; lt: Date };
  };
};

function setup(timeZone: string | null, athleteExists = true) {
  const findUnique = jest.fn(async () =>
    athleteExists ? { user: { timeZone } } : null,
  );
  const findMany = jest.fn(async (_: FindManyArgs) => []);
  const prisma = { athlete: { findUnique }, event: { findMany } };
  const service = new DeviceSessionService(prisma as unknown as PrismaService);
  return { service, findUnique, findMany };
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

    await service.getTodaySessions(12);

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

    await service.getTodaySessions(12);

    const { gte, lt } = bounds(findMany);
    expect(gte.toISOString()).toBe('2026-12-22T00:00:00.000Z');
    expect(lt.toISOString()).toBe('2026-12-23T00:00:00.000Z');
  });

  it('falls back to the UTC day when the athlete row is missing', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-21T12:00:00-05:00'));
    const { service, findMany } = setup(null, false);

    await service.getTodaySessions(999);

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

    await service.getTodaySessions(12);

    const { gte, lt } = bounds(findMany);
    expect(gte.toISOString()).toBe('2026-03-08T05:00:00.000Z');
    expect(lt.toISOString()).toBe('2026-03-09T04:00:00.000Z');
  });

  it('looks the timezone up by athleteId with the expected select', async () => {
    const { service, findUnique } = setup('America/Toronto');

    await service.getTodaySessions(42);

    expect(findUnique).toHaveBeenCalledWith({
      where: { athleteId: 42 },
      select: { user: { select: { timeZone: true } } },
    });
  });
});
