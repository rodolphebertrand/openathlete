import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

import { GARMIN_ATTRIBUTION } from '../presenters';
import { registerLoadTools } from './load.tools';

function mockServer() {
  const tools: Record<string, (args: unknown) => Promise<CallToolResult>> = {};
  const server = {
    registerTool: (
      name: string,
      _config: unknown,
      handler: (typeof tools)[string],
    ) => {
      tools[name] = handler;
    },
  };
  return { tools, server };
}

const day = (iso: string) => new Date(`${iso}T00:00:00Z`);

describe('MCP get_training_load calculationType', () => {
  it('defaults to TRIMP: weekly summary, no history call, planning fields kept', async () => {
    const { tools, server } = mockServer();
    const getWeeklyTrimpSummary = jest.fn().mockResolvedValue([
      {
        weekStart: day('2026-01-05'),
        actualLoad: 100.2,
        plannedLoad: 120.6,
        estimatedLoad: 60.4,
        ctl: 85.12,
        atl: 95.34,
        tsb: -10.22,
        formProjected: false,
        recommendedMin: 70.5,
        recommendedMax: 110.5,
      },
    ]);
    const getTrainingLoadHistory = jest.fn();
    const ctx = {
      user: { userId: 7 },
      athlete: jest.fn().mockResolvedValue({
        athleteId: 42,
        today: '2026-01-15',
        timeZone: 'UTC',
      }),
    };
    registerLoadTools(
      server as never,
      ctx as never,
      {
        load: { getWeeklyTrimpSummary, getTrainingLoadHistory },
      } as never,
    );
    const result = await tools.get_training_load({
      from: '2026-01-05',
      to: '2026-01-15',
    });
    expect(result.isError).toBeUndefined();
    expect(getWeeklyTrimpSummary).toHaveBeenCalledTimes(1);
    expect(getTrainingLoadHistory).not.toHaveBeenCalled();
    const content = result.structuredContent as {
      explanation: string;
      weeks: Record<string, unknown>[];
    };
    expect(content.explanation).toMatch(/^Load is TRIMP/);
    expect(content.weeks[0]).toMatchObject({
      weekStart: '2026-01-05',
      doneLoad: 100,
      plannedLoad: 121,
      remainingLoad: 60,
      fitness: 85.1,
      fatigue: 95.3,
      form: -10.2,
      recommendedLoad: { min: 71, max: 111 },
    });
    expect(content.weeks[0]).not.toHaveProperty('projected');
  });

  it('derives POWER_TSS weeks from the daily history, without planning fields', async () => {
    const { tools, server } = mockServer();
    const getTrainingLoadHistory = jest.fn().mockResolvedValue([
      { date: day('2026-01-05'), load: 50, ctl: 80, atl: 90, tsb: -10 },
      { date: day('2026-01-06'), load: 30, ctl: 80.4, atl: 85, tsb: -4.6 },
      { date: day('2026-01-12'), load: 60, ctl: 82, atl: 80, tsb: 2 },
      { date: day('2026-01-13'), load: 0, ctl: 81.8, atl: 76, tsb: 5.8 },
    ]);
    const getWeeklyTrimpSummary = jest.fn();
    const ctx = {
      user: { userId: 7 },
      athlete: jest.fn().mockResolvedValue({
        athleteId: 42,
        today: '2026-01-15',
        timeZone: 'UTC',
      }),
    };
    registerLoadTools(
      server as never,
      ctx as never,
      {
        load: { getWeeklyTrimpSummary, getTrainingLoadHistory },
      } as never,
    );
    const result = await tools.get_training_load({
      calculationType: 'POWER_TSS',
      from: '2026-01-05',
      to: '2026-01-15',
    });
    expect(result.isError).toBeUndefined();
    expect(getWeeklyTrimpSummary).not.toHaveBeenCalled();
    expect(getTrainingLoadHistory).toHaveBeenCalledTimes(1);
    expect(getTrainingLoadHistory.mock.calls[0][1]).toBe('POWER_TSS');
    const content = result.structuredContent as {
      explanation: string;
      weeks: Record<string, unknown>[];
      days?: Record<string, unknown>[];
    };
    expect(content.explanation).toMatch(/^Load is POWER_TSS/);
    expect(content.weeks).toEqual([
      {
        weekStart: '2026-01-05',
        doneLoad: 80,
        fitness: 80.4,
        fatigue: 85,
        form: -4.6,
      },
      {
        weekStart: '2026-01-12',
        doneLoad: 60,
        fitness: 81.8,
        fatigue: 76,
        form: 5.8,
      },
    ]);
    expect(content.weeks[0]).not.toHaveProperty('plannedLoad');
    expect(content.weeks[0]).not.toHaveProperty('recommendedLoad');
    expect(content).not.toHaveProperty('days');
  });

  it('includes the day-by-day series when daily is asked with POWER_TSS', async () => {
    const { tools, server } = mockServer();
    const getTrainingLoadHistory = jest.fn().mockResolvedValue([
      { date: day('2026-01-14'), load: 42.5, ctl: 81, atl: 88, tsb: -7 },
      { date: day('2026-01-15'), load: 0, ctl: 80.8, atl: 84, tsb: -3.2 },
    ]);
    const ctx = {
      user: { userId: 7 },
      athlete: jest.fn().mockResolvedValue({
        athleteId: 42,
        today: '2026-01-15',
        timeZone: 'UTC',
      }),
    };
    registerLoadTools(
      server as never,
      ctx as never,
      {
        load: { getTrainingLoadHistory },
      } as never,
    );
    const result = await tools.get_training_load({
      calculationType: 'POWER_TSS',
      from: '2026-01-14',
      to: '2026-01-20',
      daily: true,
    });
    expect(result.isError).toBeUndefined();
    expect(getTrainingLoadHistory.mock.calls[0][3]).toEqual(day('2026-01-15'));
    const content = result.structuredContent as {
      days?: { date: string; load: number; form: number }[];
    };
    expect(content.days).toEqual([
      { date: '2026-01-14', load: 43, fitness: 81, fatigue: 88, form: -7 },
      { date: '2026-01-15', load: 0, fitness: 80.8, fatigue: 84, form: -3.2 },
    ]);
  });

  it('returns empty weeks when the history holds no recorded load', async () => {
    const { tools, server } = mockServer();
    const getTrainingLoadHistory = jest.fn().mockResolvedValue([]);
    const ctx = {
      user: { userId: 7 },
      athlete: jest.fn().mockResolvedValue({
        athleteId: 42,
        today: '2026-01-15',
        timeZone: 'UTC',
      }),
    };
    registerLoadTools(
      server as never,
      ctx as never,
      {
        load: { getTrainingLoadHistory },
      } as never,
    );
    const result = await tools.get_training_load({
      calculationType: 'POWER_TSS',
      from: '2026-01-05',
      to: '2026-01-15',
    });
    expect(result.isError).toBeUndefined();
    const content = result.structuredContent as {
      explanation: string;
      weeks: unknown[];
    };
    expect(content.weeks).toEqual([]);
    expect(content.explanation).toMatch(/^Load is POWER_TSS/);
  });

  it('keeps FOSTER_RPE on the recorded-only path', async () => {
    const { tools, server } = mockServer();
    const getTrainingLoadHistory = jest
      .fn()
      .mockResolvedValue([
        { date: day('2026-01-15'), load: 55, ctl: 79, atl: 91, tsb: -12 },
      ]);
    const ctx = {
      user: { userId: 7 },
      athlete: jest.fn().mockResolvedValue({
        athleteId: 42,
        today: '2026-01-15',
        timeZone: 'UTC',
      }),
    };
    registerLoadTools(
      server as never,
      ctx as never,
      {
        load: { getTrainingLoadHistory },
      } as never,
    );
    const result = await tools.get_training_load({
      calculationType: 'FOSTER_RPE',
      from: '2026-01-12',
      to: '2026-01-15',
    });
    expect(result.isError).toBeUndefined();
    expect(getTrainingLoadHistory.mock.calls[0][1]).toBe('FOSTER_RPE');
    const content = result.structuredContent as { explanation: string };
    expect(content.explanation).toMatch(/^Load is FOSTER_RPE/);
  });
});

describe('MCP metric history', () => {
  it('returns stored precision, zero and signed values with their dates and notes', async () => {
    const tools: Record<string, (args: unknown) => Promise<CallToolResult>> =
      {};
    const server = {
      registerTool: (
        name: string,
        _config: unknown,
        handler: (typeof tools)[string],
      ) => {
        tools[name] = handler;
      },
    };
    const values = [0.06123456789, 0, -0.123456789];
    const findMany = jest.fn().mockResolvedValue(
      values.map((value) => ({
        type: 'SKIN_TEMP_DEVIATION',
        value,
        date: new Date('2026-01-01T00:00:00Z'),
        notes: 'Original measurement',
      })),
    );
    const ctx = {
      athlete: jest.fn().mockResolvedValue({
        athleteId: 42,
        today: '2026-01-02',
        timeZone: 'UTC',
      }),
    };
    registerLoadTools(
      server as never,
      ctx as never,
      { prisma: { athleteMetric: { findMany } } } as never,
    );
    const result = await tools.get_metrics({
      types: ['SKIN_TEMP_DEVIATION'],
      from: '2026-01-01',
      to: '2026-01-02',
    });
    expect(result.isError).toBeUndefined();
    const series = result.structuredContent?.series as { values: unknown[] }[];
    expect(series[0].values).toEqual(
      values.map((value) => ({
        date: '2026-01-01',
        value,
        notes: 'Original measurement',
      })),
    );
    expect(findMany.mock.calls[0][0].where.athleteId).toBe(42);
    expect(JSON.parse((result.content[0] as { text: string }).text)).toEqual(
      result.structuredContent,
    );
  });

  it('attributes Garmin values and leaves manual ones plain', async () => {
    const tools: Record<string, (args: unknown) => Promise<CallToolResult>> =
      {};
    const server = {
      registerTool: (
        name: string,
        _config: unknown,
        handler: (typeof tools)[string],
      ) => {
        tools[name] = handler;
      },
    };
    const date = new Date('2026-01-01T00:00:00Z');
    const findMany = jest.fn().mockResolvedValue([
      { type: 'WEIGHT', value: 70, date, notes: null, source: 'GARMIN' },
      { type: 'WEIGHT', value: 71, date, notes: null, source: 'MANUAL' },
    ]);
    const ctx = {
      athlete: jest.fn().mockResolvedValue({
        athleteId: 42,
        today: '2026-01-02',
        timeZone: 'UTC',
      }),
    };
    registerLoadTools(
      server as never,
      ctx as never,
      { prisma: { athleteMetric: { findMany } } } as never,
    );
    const result = await tools.get_metrics({
      types: ['WEIGHT'],
      from: '2026-01-01',
      to: '2026-01-02',
    });
    const series = result.structuredContent?.series as {
      values: Record<string, unknown>[];
    }[];
    expect(series[0].values[0]).toMatchObject({
      source: 'Garmin',
      attribution: GARMIN_ATTRIBUTION,
    });
    expect(series[0].values[1]).not.toHaveProperty('source');
    expect(series[0].values[1]).not.toHaveProperty('attribution');
  });
});

describe('MCP record sport boundaries', () => {
  function setup(sports: string[]) {
    const tools: Record<string, (args: unknown) => Promise<CallToolResult>> =
      {};
    const server = {
      registerTool: (
        name: string,
        _config: unknown,
        handler: (typeof tools)[string],
      ) => {
        tools[name] = handler;
      },
    };
    const records = {
      getRecordSports: jest.fn().mockResolvedValue(sports),
      getRecords: jest.fn().mockResolvedValue([
        {
          type: 'SPEED',
          distance: 5000,
          duration: null,
          value: 300,
          date: new Date('2026-01-01T12:00:00Z'),
          eventId: 1,
          activityName: 'Ride',
        },
      ]),
    };
    const ctx = {
      user: {},
      athlete: jest.fn().mockResolvedValue({
        athleteId: 42,
        timeZone: 'UTC',
        today: '2026-01-02',
      }),
    };
    registerLoadTools(server as never, ctx as never, { records } as never);
    return { tools, records };
  }

  it('defaults to a non-virtual sport even when virtual has the most records', async () => {
    const { tools, records } = setup(['VIRTUAL_RIDE', 'CYCLING']);
    const result = await tools.get_records({});
    expect(result.isError).toBeUndefined();
    expect(records.getRecords).toHaveBeenCalledWith(expect.anything(), {
      sport: 'CYCLING',
      athleteId: 42,
    });
    expect(result.structuredContent).toMatchObject({
      sport: 'CYCLING',
      simulated: false,
      sportsWithRecords: ['VIRTUAL_RIDE', 'CYCLING'],
    });
  });

  it('identifies explicitly requested virtual records as simulated for AI context', async () => {
    const { tools, records } = setup(['VIRTUAL_RIDE', 'CYCLING']);
    const result = await tools.get_records({ sport: 'VIRTUAL_RIDE' });
    expect(result.isError).toBeUndefined();
    expect(records.getRecords).toHaveBeenCalledWith(expect.anything(), {
      sport: 'VIRTUAL_RIDE',
      athleteId: 42,
    });
    expect(result.structuredContent).toMatchObject({
      sport: 'VIRTUAL_RIDE',
      simulated: true,
      records: [
        expect.objectContaining({
          type: 'best_time',
          distanceKm: 5,
          value: 300,
          unit: 's',
        }),
      ],
    });
  });

  it('does not silently choose simulated records when no outdoor sport exists', async () => {
    const { tools, records } = setup(['VIRTUAL_RIDE']);
    const result = await tools.get_records({});
    expect(result.isError).toBeUndefined();
    expect(records.getRecords).not.toHaveBeenCalled();
    expect(result.structuredContent).toMatchObject({
      sport: null,
      simulated: false,
      records: [],
      sportsWithRecords: ['VIRTUAL_RIDE'],
    });
  });
});
