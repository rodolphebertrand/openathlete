// @vitest-environment jsdom
import { LOAD_CALCULATION_TYPE } from '@/utils/local-storage';
import { act } from 'react';
import { type Root, createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { TRAINING_LOAD_CALCULATION_TYPE } from '@openathlete/shared';

import { useLoadCalculationType } from './use-load-calculation-type';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let latest: {
  value: TRAINING_LOAD_CALCULATION_TYPE;
  set: (type: TRAINING_LOAD_CALCULATION_TYPE) => void;
} | null = null;

function Probe() {
  const [value, set] = useLoadCalculationType();
  latest = { value, set };
  return null;
}

function renderProbe() {
  act(() => root.render(<Probe />));
}

function remount() {
  act(() => root.unmount());
  container.remove();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
}

describe('useLoadCalculationType', () => {
  beforeEach(() => {
    localStorage.clear();
    latest = null;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('starts on TRIMP', () => {
    renderProbe();
    expect(latest!.value).toBe(TRAINING_LOAD_CALCULATION_TYPE.TRIMP);
  });

  it('persists the choice and restores it on the next mount', () => {
    renderProbe();
    act(() => latest!.set(TRAINING_LOAD_CALCULATION_TYPE.POWER_TSS));
    expect(latest!.value).toBe(TRAINING_LOAD_CALCULATION_TYPE.POWER_TSS);
    expect(localStorage.getItem(LOAD_CALCULATION_TYPE)).toBe('POWER_TSS');

    remount();
    renderProbe();
    expect(latest!.value).toBe(TRAINING_LOAD_CALCULATION_TYPE.POWER_TSS);
  });

  it('falls back to TRIMP on a value the enum does not know', () => {
    localStorage.setItem(LOAD_CALCULATION_TYPE, 'SOMETHING_ELSE');
    renderProbe();
    expect(latest!.value).toBe(TRAINING_LOAD_CALCULATION_TYPE.TRIMP);
  });
});
