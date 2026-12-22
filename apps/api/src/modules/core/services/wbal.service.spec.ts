import { MetricOrigin } from '@openathlete/database';
import {
  type BestRecordDto,
  METRIC_TYPE,
  RECORD_TYPE,
} from '@openathlete/shared';

import { AuthUser } from 'src/modules/auth/decorators/user.decorator';
import { PrismaService } from 'src/modules/prisma/services/prisma.service';

import { RecordService } from './record.service';
import { WbalService } from './wbal.service';

const athlete: AuthUser = {
  userId: 2,
  email: 'athlete@example.test',
  athlete: { athleteId: 12 },
  coachAthletes: [],
};

const base = {
  recordId: 1,
  date: new Date(),
  eventId: null,
  activityName: null,
};
const power = (duration: number, watts: number): BestRecordDto => ({
  ...base,
  type: RECORD_TYPE.POWER,
  distance: null,
  duration,
  value: watts,
});

// Bests « à la Rodolphe » : courte durée (5 s → Pmax) + soutenue (300–1200 s →
// CP/W' 2P). Les valeurs 300/600/1200 donnent CP≈267 W, W'≈22,5 kJ ; le 5 s
// donne Pmax≈946 W.
const rodolpheBests: BestRecordDto[] = [
  power(5, 946.4),
  power(15, 767.6),
  power(300, 333.6),
  power(600, 311.3),
  power(1200, 285),
];

type MetricMap = Partial<Record<string, { value: number } | null>>;

function setup(
  metricByType: MetricMap,
  records: BestRecordDto[] = rodolpheBests,
) {
  const findFirst = jest.fn(
    async ({ where }: { where: { type: string } }) =>
      metricByType[where.type] ?? null,
  );
  const upsert = jest.fn(
    async (_: {
      create: { type: string; origin: string; athleteId: number };
    }) => ({}),
  );
  const prisma = { athleteMetric: { findFirst, upsert } };
  const recordService = { getRecords: jest.fn(async () => records) };
  const service = new WbalService(
    recordService as unknown as RecordService,
    prisma as unknown as PrismaService,
  );
  return { service, findFirst, upsert, recordService };
}

// Metric types handed to persistEstimates, in call order (CP, W', Pmax).
const persistedTypes = (upsert: ReturnType<typeof setup>['upsert']): string[] =>
  upsert.mock.calls.map(
    (call) => (call[0] as { create: { type: string } }).create.type,
  );

describe('WbalService.getDeviceParameters', () => {
  it('estime cp/wprime/pmax et lit ftp/lthr quand aucun override', async () => {
    const { service } = setup({
      [METRIC_TYPE.CRITICAL_POWER_CYCLING]: null,
      [METRIC_TYPE.W_PRIME_CYCLING]: null,
      [METRIC_TYPE.FTP_CYCLING]: { value: 252 },
      [METRIC_TYPE.HR_THRESHOLD]: { value: 187 },
    });
    const p = await service.getDeviceParameters(athlete, 12);
    expect(p.ftp).toBe(252);
    expect(p.lthr).toBe(187);
    expect(p.cp).toBeCloseTo(267, 0);
    expect(p.wprime).toBeCloseTo(22500, -2);
    expect(p.pmax).toBeCloseTo(946, 0);
  });

  it('laisse un override manuel de CP primer sur estimation', async () => {
    const { service } = setup({
      [METRIC_TYPE.CRITICAL_POWER_CYCLING]: { value: 260 },
      [METRIC_TYPE.W_PRIME_CYCLING]: null,
      [METRIC_TYPE.FTP_CYCLING]: { value: 252 },
      [METRIC_TYPE.HR_THRESHOLD]: { value: 187 },
    });
    const p = await service.getDeviceParameters(athlete, 12);
    expect(p.cp).toBe(260); // manuel, pas l'estimation ~267
    expect(p.wprime).toBeCloseTo(22500, -2); // pas de W' manuel → estimation
    expect(p.pmax).toBeCloseTo(946, 0);
  });

  it('laisse un override manuel de PMAX primer sur estimation', async () => {
    const { service } = setup({
      [METRIC_TYPE.CRITICAL_POWER_CYCLING]: null,
      [METRIC_TYPE.W_PRIME_CYCLING]: null,
      [METRIC_TYPE.PMAX_CYCLING]: { value: 900 },
      [METRIC_TYPE.FTP_CYCLING]: { value: 252 },
      [METRIC_TYPE.HR_THRESHOLD]: { value: 187 },
    });
    const p = await service.getDeviceParameters(athlete, 12);
    expect(p.pmax).toBe(900); // manuel, pas l'estimation ~946
  });

  it('renvoie des nulls quand rien n’est disponible', async () => {
    const { service } = setup(
      {
        [METRIC_TYPE.CRITICAL_POWER_CYCLING]: null,
        [METRIC_TYPE.W_PRIME_CYCLING]: null,
        [METRIC_TYPE.FTP_CYCLING]: null,
        [METRIC_TYPE.HR_THRESHOLD]: null,
      },
      [],
    );
    const p = await service.getDeviceParameters(athlete, 12);
    expect(p).toEqual({
      ftp: null,
      cp: null,
      wprime: null,
      pmax: null,
      lthr: null,
    });
  });
});

describe('WbalService.persistEstimates (via getDeviceParameters)', () => {
  it("persiste les estimations CP/W'/Pmax en origin ESTIMATED quand aucune métrique", async () => {
    const { service, upsert } = setup({
      [METRIC_TYPE.CRITICAL_POWER_CYCLING]: null,
      [METRIC_TYPE.W_PRIME_CYCLING]: null,
      [METRIC_TYPE.FTP_CYCLING]: { value: 252 },
      [METRIC_TYPE.HR_THRESHOLD]: { value: 187 },
    });
    await service.getDeviceParameters(athlete, 12);
    // CP, W' et Pmax tous estimés → 3 upserts, tous marqués ESTIMATED.
    expect(persistedTypes(upsert)).toEqual([
      METRIC_TYPE.CRITICAL_POWER_CYCLING,
      METRIC_TYPE.W_PRIME_CYCLING,
      METRIC_TYPE.PMAX_CYCLING,
    ]);
    for (const call of upsert.mock.calls) {
      const { create } = call[0] as {
        create: { origin: string; athleteId: number };
      };
      expect(create.origin).toBe(MetricOrigin.ESTIMATED);
      expect(create.athleteId).toBe(12);
    }
  });

  it('ne persiste pas ce qui a déjà une métrique (override manuel intact)', async () => {
    const { service, upsert } = setup({
      [METRIC_TYPE.CRITICAL_POWER_CYCLING]: { value: 260 }, // manuel → jamais écrasé
      [METRIC_TYPE.W_PRIME_CYCLING]: null, // estimé → persisté
      [METRIC_TYPE.FTP_CYCLING]: { value: 252 },
      [METRIC_TYPE.HR_THRESHOLD]: { value: 187 },
    });
    await service.getDeviceParameters(athlete, 12);
    // CP a une métrique → seuls W' et Pmax (estimés) sont persistés.
    expect(persistedTypes(upsert)).toEqual([
      METRIC_TYPE.W_PRIME_CYCLING,
      METRIC_TYPE.PMAX_CYCLING,
    ]);
    expect(upsert).toHaveBeenCalledTimes(2);
  });

  it("ne persiste rien quand aucune estimation n'est possible (pas de records)", async () => {
    const { service, upsert } = setup(
      {
        [METRIC_TYPE.CRITICAL_POWER_CYCLING]: null,
        [METRIC_TYPE.W_PRIME_CYCLING]: null,
        [METRIC_TYPE.FTP_CYCLING]: null,
        [METRIC_TYPE.HR_THRESHOLD]: null,
      },
      [],
    );
    await service.getDeviceParameters(athlete, 12);
    expect(upsert).not.toHaveBeenCalled();
  });
});
