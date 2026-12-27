import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

import { compressActivityStream } from 'src/modules/core/helpers/activity-stream';

import { GARMIN_ATTRIBUTION } from '../presenters';
import { registerCalendarReadTools } from './calendar-read.tools';

// The CASL filter needs a real ability; the reads are mocked anyway
jest.mock('src/modules/auth/services/casl-prisma', () => ({
  accessibleBy: () => ({ Event: {} }),
}));

type Tool = (args: unknown) => Promise<CallToolResult>;

const time = Array.from({ length: 121 }, (_, i) => i);
const STREAM = compressActivityStream({
  time,
  heartrate: time.map((s) => (s < 60 ? 130 : 150)),
  altitude: time.map((s) => 500 + s),
  // 4 m/s: 4:10 per km
  distance: time.map((s) => s * 4),
  speed: time.map(() => 4),
  // Recorded, but never served unless asked for
  latlng: time.map((s) => [46.1234567 + s * 1e-5, 4.7654321]),
});

type ToolConfig = {
  description: string;
  inputSchema: Record<string, z.ZodTypeAny>;
  outputSchema: z.ZodObject<z.ZodRawShape>;
};

function setup(
  activity: Record<string, unknown> | null,
  stream = STREAM,
  { isSelf = true, healthFree = false } = {},
) {
  const tools: Record<string, Tool> = {};
  const configs: Record<string, ToolConfig> = {};
  const server = {
    registerTool: (name: string, config: ToolConfig, handler: Tool) => {
      tools[name] = handler;
      configs[name] = config;
    },
  };
  const findUniqueOrThrow = jest.fn().mockResolvedValue({ stream });
  const getParameters = jest
    .fn()
    .mockResolvedValue({ cp: 250, wPrime: 20_000 });
  const deps = {
    prisma: {
      event: {
        findFirst: jest.fn().mockResolvedValue({
          eventId: 7,
          startDate: new Date('2026-11-29T10:54:00Z'),
          activity,
        }),
      },
      eventActivity: { findUniqueOrThrow },
    },
    abilities: { getFor: jest.fn().mockResolvedValue({}) },
    wbal: { getParameters },
  };
  const ctx = {
    user: { userId: 1 },
    healthFree,
    athleteOfEvent: jest.fn().mockResolvedValue({
      athleteId: 42,
      timeZone: 'Europe/Paris',
      today: '2026-12-10',
      isSelf,
    }),
  };
  registerCalendarReadTools(server as never, ctx as never, deps as never);
  return { tools, configs, findUniqueOrThrow, getParameters };
}

const run = {
  eventActivityId: 3,
  sport: 'TRAIL_RUNNING',
  provider: 'GARMIN',
  deviceName: 'Forerunner 965',
};

describe('get_activity_streams', () => {
  it('returns the averaged streams in the units the other tools use', async () => {
    const { tools, findUniqueOrThrow } = setup(run);

    const result = await tools.get_activity_streams({
      eventId: 7,
      intervalSeconds: 60,
    });

    expect(result.isError).toBeFalsy();
    expect(findUniqueOrThrow).toHaveBeenCalledWith({
      where: { eventActivityId: 3 },
      select: { stream: true },
    });
    expect(result.structuredContent).toEqual({
      eventId: 7,
      sport: 'TRAIL_RUNNING',
      start: '2026-11-29T11:54+01:00',
      intervalSeconds: 60,
      window: { fromSeconds: 0, toSeconds: 120 },
      points: 2,
      t: [0, 60],
      heartrate: [130, 150],
      altitude: [530, 590],
      paceSecondsPerKm: [250, 250],
      distanceKm: [0.24, 0.48],
      source: 'Garmin Forerunner 965',
      attribution: GARMIN_ATTRIBUTION,
    });
  });

  it('gives a speed for sports read in km/h, and no attribution off Garmin', async () => {
    const { tools } = setup({
      ...run,
      sport: 'CYCLING',
      provider: 'SUUNTO',
      deviceName: 'Suunto 9 Baro',
    });

    const result = await tools.get_activity_streams({
      eventId: 7,
      intervalSeconds: 60,
      channels: ['speed'],
    });

    expect(result.structuredContent).toMatchObject({
      speedKmh: [14.4, 14.4],
    });
    expect(result.structuredContent).not.toHaveProperty('paceSecondsPerKm');
    expect(result.structuredContent).not.toHaveProperty('source');
    expect(result.structuredContent).not.toHaveProperty('attribution');
  });

  it('refuses a planned session, a window that ends before it starts or starts after the end, and an activity without samples', async () => {
    const planned = await setup(null).tools.get_activity_streams({
      eventId: 7,
      intervalSeconds: 30,
    });
    expect(planned.isError).toBe(true);

    const backwards = await setup(run).tools.get_activity_streams({
      eventId: 7,
      intervalSeconds: 30,
      fromSeconds: 90,
      toSeconds: 30,
    });
    expect(backwards.isError).toBe(true);

    const pastEnd = await setup(run).tools.get_activity_streams({
      eventId: 7,
      intervalSeconds: 30,
      fromSeconds: 100_000,
    });
    expect(pastEnd.isError).toBe(true);

    const empty = await setup(run, null as never).tools.get_activity_streams({
      eventId: 7,
      intervalSeconds: 30,
    });
    expect(empty.isError).toBe(true);
  });

  describe('position', () => {
    it('gives the athlete the route of their own activity, to about a metre', async () => {
      const { tools } = setup(run);

      const result = await tools.get_activity_streams({
        eventId: 7,
        intervalSeconds: 60,
        channels: ['position'],
      });

      expect(result.isError).toBeFalsy();
      // Middles at 30 and 90 s
      expect(result.structuredContent).toMatchObject({
        points: 2,
        position: [
          [46.12376, 4.76543],
          [46.12436, 4.76543],
        ],
      });
      expect(result.structuredContent).not.toHaveProperty('heartrate');
    });

    it("refuses it on a coached athlete's activity", async () => {
      const result = await setup(run, STREAM, {
        isSelf: false,
      }).tools.get_activity_streams({
        eventId: 7,
        intervalSeconds: 60,
        channels: ['heartrate', 'position'],
      });

      expect(result.isError).toBe(true);
    });

    it('is not offered in the ChatGPT profile', async () => {
      const { tools, configs } = setup(run, STREAM, { healthFree: true });
      const config = configs.get_activity_streams;

      expect(config.inputSchema.channels.safeParse(['position']).success).toBe(
        false,
      );
      expect(config.outputSchema.shape).not.toHaveProperty('position');
      expect(config.description).not.toContain('position');
      const result = await tools.get_activity_streams({
        eventId: 7,
        intervalSeconds: 60,
        channels: ['position'],
      });
      expect(result.isError).toBe(true);
    });
  });
});

const powerTime = Array.from({ length: 121 }, (_, i) => i);
const POWER_STREAM = compressActivityStream({
  time: powerTime,
  watts: powerTime.map((s) => (s < 60 ? 100 : 300)),
});

describe('get_wbal_curve', () => {
  const cycling = { ...run, sport: 'CYCLING' };

  it("averages the W'bal curve in kJ and reads CP/W' as of the activity date", async () => {
    const { tools, getParameters } = setup(cycling, POWER_STREAM);

    const result = await tools.get_wbal_curve({
      eventId: 7,
      intervalSeconds: 30,
    });

    expect(result.isError).toBeFalsy();
    // Date-aware wiring: parameters for the owning athlete, as of the start
    expect(getParameters).toHaveBeenCalledWith(
      42,
      new Date('2026-11-29T10:54:00Z'),
    );
    expect(result.structuredContent).toMatchObject({
      sport: 'CYCLING',
      start: '2026-11-29T11:54+01:00',
      intervalSeconds: 30,
      points: 4,
      t: [0, 30, 60, 90],
      parameters: { cp: 250, wPrime: 20, asOf: '2026-11-29T11:54+01:00' },
    });
    const wbal = result.structuredContent?.wbal as number[];
    expect(wbal).toHaveLength(4);
    // First 60 s are below CP (100 W < 250 W): W' stays full -> exactly 20 kJ
    expect(wbal[0]).toBe(20);
    expect(wbal[1]).toBe(20);
    // It drains once above CP
    expect(wbal[3]).toBeLessThan(20);
    for (const value of wbal) expect(value).toBeGreaterThan(0);
  });

  it("returns a null curve with guidance when CP or W' is not entered", async () => {
    const { tools, getParameters } = setup(cycling, POWER_STREAM);
    getParameters.mockResolvedValue(null);

    const result = await tools.get_wbal_curve({
      eventId: 7,
      intervalSeconds: 30,
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      wbal: null,
      points: 0,
      t: [],
      parameters: { cp: null, wPrime: null },
    });
    const note = result.structuredContent?.note ?? '';
    expect(note).toContain('not entered');
  });

  it("returns the null branch when CP or W' is non-finite (Infinity)", async () => {
    // PostgreSQL accepts Infinity in a double precision column and the metric
    // service's `value > 0` filter lets it through, so wbalStream would throw
    // on a non-finite input. The Number.isFinite guard must route it here.
    const { tools, getParameters } = setup(cycling, POWER_STREAM);
    getParameters.mockResolvedValue({ cp: 250, wPrime: Infinity });

    const result = await tools.get_wbal_curve({
      eventId: 7,
      intervalSeconds: 30,
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      wbal: null,
      points: 0,
      t: [],
      parameters: { cp: null, wPrime: null },
    });
    const note = result.structuredContent?.note ?? '';
    expect(note).toContain('not entered');
  });

  it('refuses non-cycling sports, missing power, and bad windows', async () => {
    // Non-cycling sport
    const trail = await setup(run, POWER_STREAM).tools.get_wbal_curve({
      eventId: 7,
    });
    expect(trail.isError).toBe(true);

    // No stream at all
    const noStream = await setup(cycling, null as never).tools.get_wbal_curve({
      eventId: 7,
    });
    expect(noStream.isError).toBe(true);

    // Stream without a power channel
    const noWatts = await setup(
      cycling,
      compressActivityStream({ time: powerTime }),
    ).tools.get_wbal_curve({ eventId: 7 });
    expect(noWatts.isError).toBe(true);

    // Window that ends before it starts
    const backwards = await setup(cycling, POWER_STREAM).tools.get_wbal_curve({
      eventId: 7,
      fromSeconds: 90,
      toSeconds: 30,
    });
    expect(backwards.isError).toBe(true);

    // Window starting after the activity ends
    const pastEnd = await setup(cycling, POWER_STREAM).tools.get_wbal_curve({
      eventId: 7,
      fromSeconds: 100_000,
    });
    expect(pastEnd.isError).toBe(true);
  });
});
