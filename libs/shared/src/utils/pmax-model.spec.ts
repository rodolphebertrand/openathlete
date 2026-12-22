import { describe, expect, it } from 'vitest';

import type { BestRecordDto } from '../types/dtos/core/records.dto';
import { RECORD_TYPE } from '../types/misc/core/record-type.enum';
import { estimatePmax } from './pmax-model';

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
const heartrate = (duration: number, bpm: number): BestRecordDto => ({
  ...base,
  type: RECORD_TYPE.HEARTRATE,
  distance: null,
  duration,
  value: bpm,
});

describe('estimatePmax', () => {
  // Bests combinés (CYCLING + VIRTUAL_RIDE) de Rodolphe, durées courtes
  const rodolpheShort = [
    power(5, 946.4),
    power(15, 767.6),
    power(30, 580.6),
    power(60, 452.7),
  ];

  it('retient le best 5 s comme Pmax (~946 W, matche ICU 936 W)', () => {
    expect(estimatePmax(rodolpheShort)).toBeCloseTo(946.4, 1);
  });

  it('ignore les durées longues (> 60 s) — Pmax = pic, pas puissance soutenue', () => {
    const withLong = [...rodolpheShort, power(300, 333.6), power(1200, 285)];
    expect(estimatePmax(withLong)).toBeCloseTo(946.4, 1);
  });

  it('ignore les records non-puissance (HR)', () => {
    const mixed = [heartrate(5, 185), ...rodolpheShort];
    expect(estimatePmax(mixed)).toBeCloseTo(946.4, 1);
  });

  it('retombe sur la durée courte dispo si le 5 s manque', () => {
    const noFive = [power(15, 738), power(30, 540.6)];
    expect(estimatePmax(noFive)).toBeCloseTo(738, 1);
  });

  it('renvoie null sans aucun record de puissance ≤ 60 s', () => {
    expect(estimatePmax([power(300, 333.6), power(1200, 285)])).toBeNull();
    expect(estimatePmax([])).toBeNull();
  });

  it('ignore les valeurs ≤ 0', () => {
    const withZero = [power(5, 0), power(15, 767.6)];
    expect(estimatePmax(withZero)).toBeCloseTo(767.6, 1);
  });
});
