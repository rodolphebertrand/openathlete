import { describe, expect, it } from 'vitest';

import {
  POWER_ZONE_CEILING_SHARE,
  POWER_ZONE_SPORTS,
  POWER_ZONE_START_SHARES,
  powerZoneBounds,
} from './power-zone-model';

describe('powerZoneBounds', () => {
  it('gives the five zones at 252 W, as the zone editor draws them', () => {
    expect(powerZoneBounds(252)).toEqual([
      { min: 0, max: 138 },
      { min: 139, max: 188 },
      { min: 189, max: 226 },
      { min: 227, max: 264 },
      { min: 265, max: 378 },
    ]);
  });

  it('keeps the zones contiguous: each ends where the next begins', () => {
    for (let ftp = 7; ftp <= 600; ftp += 13) {
      const bounds = powerZoneBounds(ftp)!;
      expect(bounds).toHaveLength(5);
      expect(bounds[0].min).toBe(0);
      for (let i = 0; i < bounds.length - 1; i++) {
        expect(bounds[i].max + 1).toBe(bounds[i + 1].min);
      }
      expect(bounds[4].max).toBe(Math.round(ftp * POWER_ZONE_CEILING_SHARE));
      for (const { min, max } of bounds) {
        expect(max).toBeGreaterThanOrEqual(min);
      }
    }
  });

  it('follows the shares of the canonical model', () => {
    const bounds = powerZoneBounds(300)!;
    POWER_ZONE_START_SHARES.forEach((share, i) => {
      expect(bounds[i].min).toBe(Math.round(300 * share));
    });
  });

  it.each([
    ['zero', 0],
    ['negative', -250],
    ['not a number', Number.NaN],
    ['infinite', Number.POSITIVE_INFINITY],
  ])('refuses %s', (_name, ftp) => {
    expect(powerZoneBounds(ftp)).toBeNull();
  });

  it('refuses an FTP too low for five distinct zones', () => {
    expect(powerZoneBounds(6)).toBeNull();
    expect(powerZoneBounds(7)).not.toBeNull();
  });
});

describe('POWER_ZONE_SPORTS', () => {
  it('splits the sports a bike FTP and a run FTP rescale', () => {
    expect(POWER_ZONE_SPORTS.cycling).toContain('CYCLING');
    expect(POWER_ZONE_SPORTS.cycling).toContain('E_BIKE_RIDE');
    expect(POWER_ZONE_SPORTS.cycling).not.toContain('RUNNING');
    expect(POWER_ZONE_SPORTS.running).toContain('TRAIL_RUNNING');
    expect(POWER_ZONE_SPORTS.running).not.toContain('CYCLING');
  });
});
