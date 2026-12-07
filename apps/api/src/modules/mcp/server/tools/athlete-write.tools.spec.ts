import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

import { registerAthleteWriteTools } from './athlete-write.tools';

function setup() {
  const tools: Record<
    string,
    {
      schema: z.ZodTypeAny;
      handler: (args: unknown) => Promise<CallToolResult>;
    }
  > = {};
  const server = {
    registerTool: (
      name: string,
      config: { inputSchema: z.ZodRawShape },
      handler: (typeof tools)[string]['handler'],
    ) => {
      tools[name] = { schema: z.object(config.inputSchema), handler };
    },
  };
  const createMetric = jest.fn(async (_user, entry) => entry);
  const setFtp = jest.fn(
    async (_user: unknown, _athleteId: unknown, opts: { value: number }) => ({
      previousFtp: 250,
      zones: [
        {
          trainingZoneId: 11,
          name: 'Zone 1',
          min: 0,
          max: Math.round(opts.value * 0.55) - 1,
        },
      ],
    }),
  );
  const getModeledMetrics = jest.fn(async () => ({
    from: new Date('2025-10-04T00:00:00Z'),
    days: 90,
    ftpCycling: {
      value: 261,
      duration: 1200,
      power: 275,
      factor: 0.95,
      date: new Date('2026-01-01T00:00:00Z'),
      eventId: null,
      activityName: 'Morning ride',
    },
    ftpRunning: null,
  }));
  const athleteMetricFindFirst = jest.fn(async () => ({ value: 252 }));
  const ctx = {
    user: { userId: 7 },
    athlete: jest
      .fn()
      .mockResolvedValue({ athleteId: 42, today: '2026-01-02' }),
  };
  registerAthleteWriteTools(
    server as never,
    ctx as never,
    {
      metrics: { createMetric },
      zones: { setFtp },
      records: { getModeledMetrics },
      prisma: { athleteMetric: { findFirst: athleteMetricFindFirst } },
    } as never,
  );
  return {
    createMetric,
    setFtp,
    getModeledMetrics,
    call: (type: string, value: number, date = '2026-01-01') => {
      const args = tools.log_metrics.schema.parse({
        entries: [{ type, value, date }],
      });
      return tools.log_metrics.handler(args);
    },
    callSetFtp: (args: Record<string, unknown>) => {
      const parsed = tools.set_ftp.schema.parse(args);
      return tools.set_ftp.handler(parsed);
    },
  };
}

describe('MCP metric values', () => {
  it.each([
    'DAILY_STEPS',
    'DAILY_ACTIVE_CALORIES',
    'SLEEP_DEEP_DURATION',
    'NAP_DURATION',
    'SLEEP_SCORE',
    'SKIN_TEMP_DEVIATION',
  ])('accepts a genuine zero for %s', async (type) => {
    const s = setup();
    expect((await s.call(type, 0)).isError).toBeUndefined();
    expect(s.createMetric).toHaveBeenCalledWith(
      { userId: 7 },
      expect.objectContaining({ type, value: 0 }),
      42,
    );
  });

  it('preserves a negative temperature deviation', async () => {
    const s = setup();
    expect(
      (await s.call('SKIN_TEMP_DEVIATION', -0.123456)).isError,
    ).toBeUndefined();
    expect(s.createMetric).toHaveBeenCalledWith(
      { userId: 7 },
      expect.objectContaining({ value: -0.123456 }),
      42,
    );
  });

  it.each([
    ['WEIGHT', 0],
    ['HR_REST', 0],
    ['DAILY_STEPS', -1],
    ['SLEEP_DEEP_DURATION', -1],
  ])('refuses invalid %s value %s before saving', async (type, value) => {
    const s = setup();
    expect((await s.call(type as string, value as number)).isError).toBe(true);
    expect(s.createMetric).not.toHaveBeenCalled();
  });

  it.each([NaN, Infinity, -Infinity])(
    'rejects non-finite values at the input boundary: %s',
    (value) => {
      const s = setup();
      expect(() => s.call('WEIGHT', value)).toThrow();
      expect(s.createMetric).not.toHaveBeenCalled();
    },
  );

  it('continues to reject future dates', async () => {
    const s = setup();
    expect((await s.call('DAILY_STEPS', 0, '2999-01-01')).isError).toBe(true);
    expect(s.createMetric).not.toHaveBeenCalled();
  });
});

describe('MCP set_ftp', () => {
  it('proposes the modelled FTP without writing anything', async () => {
    const s = setup();
    const result = await s.callSetFtp({});
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      applied: false,
      sport: 'cycling',
      ftp: null,
      previousFtp: 252,
      modeled: {
        value: 261,
        duration: 1200,
        power: 275,
        factor: 0.95,
        activityName: 'Morning ride',
      },
    });
    expect(s.setFtp).not.toHaveBeenCalled();
    expect(s.createMetric).not.toHaveBeenCalled();
  });

  it('proposes the running FTP when asked', async () => {
    const s = setup();
    const result = await s.callSetFtp({ sport: 'running' });
    expect(result.structuredContent).toMatchObject({
      applied: false,
      sport: 'running',
      modeled: null,
    });
    expect(s.setFtp).not.toHaveBeenCalled();
  });

  it('applies the FTP and returns the rescaled zones', async () => {
    const s = setup();
    const result = await s.callSetFtp({ value: 270, notes: '20-min test' });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      applied: true,
      sport: 'cycling',
      ftp: 270,
      previousFtp: 250,
      modeled: null,
    });
    expect(s.setFtp).toHaveBeenCalledWith(
      { userId: 7 },
      42,
      expect.objectContaining({
        value: 270,
        sport: 'cycling',
        notes: '20-min test',
        // Metrics are stored by date, without a time
        date: new Date('2026-01-02T00:00:00Z'),
      }),
    );
    const zones = result.structuredContent?.zones;
    expect(zones).toEqual([{ zoneId: 11, name: 'Zone 1', min: 0, max: 148 }]);
  });

  it('passes the sport through to the service', async () => {
    const s = setup();
    const result = await s.callSetFtp({ value: 150, sport: 'running' });
    expect(result.structuredContent).toMatchObject({
      applied: true,
      sport: 'running',
    });
    expect(s.setFtp).toHaveBeenCalledWith(
      { userId: 7 },
      42,
      expect.objectContaining({ sport: 'running' }),
    );
  });

  it('refuses a future date before writing', async () => {
    const s = setup();
    const result = await s.callSetFtp({ value: 270, date: '2999-01-01' });
    expect(result.isError).toBe(true);
    expect(s.setFtp).not.toHaveBeenCalled();
  });

  it.each([0, -250, 1001])(
    'refuses the value %s at the schema boundary',
    (value) => {
      const s = setup();
      expect(() => s.callSetFtp({ value })).toThrow();
      expect(s.setFtp).not.toHaveBeenCalled();
    },
  );
});
