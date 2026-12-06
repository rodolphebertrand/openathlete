// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GarminPersonalStatus } from '@openathlete/shared';

import { GarminPersonalSection } from './garmin-personal-section';

const state = vi.hoisted(() => ({ userId: 1 }));
const api = vi.hoisted(() => ({
  status: vi.fn(),
  connect: vi.fn(),
  preferences: vi.fn(),
  disconnect: vi.fn(),
  sync: vi.fn(),
}));
vi.mock('@/api/garmin-personal/garmin-personal.api', () => ({
  GarminPersonalAPI: api,
}));
vi.mock('@/api/user', () => ({
  useGetMeQuery: () => ({ data: { userId: state.userId } }),
}));
vi.mock('@/paraglide/messages', () => ({
  m: new Proxy({}, { get: (_, key) => () => String(key) }),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const disconnected: GarminPersonalStatus = {
  connected: false,
  preferences: { activities: false, automatic: false },
  status: 'disconnected',
  error: null,
  result: null,
  lastSyncedAt: null,
};

describe('Garmin Personal settings', () => {
  let element: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let cache: QueryClient;
  const render = async () => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={cache}>
          <GarminPersonalSection />
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  };
  const key = () =>
    element.querySelector<HTMLInputElement>('#garmin-personal-key')!;
  const fill = async (input: HTMLInputElement, value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const button = (text: string) =>
    [...element.querySelectorAll('button')].find(
      (v) => v.textContent === text,
    )!;
  beforeEach(() => {
    vi.resetAllMocks();
    state.userId = 1;
    api.status.mockResolvedValue(disconnected);
    cache = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    element = document.createElement('div');
    root = createRoot(element);
  });
  afterEach(() => {
    act(() => root.unmount());
    cache.clear();
  });

  it('requires separate activity consent and clears a rejected key', async () => {
    api.connect.mockRejectedValue(new Error('synthetic rejection'));
    await render();
    expect(
      element
        .querySelector('#garmin-personal-activities')
        ?.getAttribute('data-state'),
    ).toBe('unchecked');
    await fill(key(), 'synthetic-personal-key');
    await act(async () =>
      element
        .querySelector('form')!
        .dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true }),
        ),
    );
    await render();
    expect(api.connect).toHaveBeenCalledWith(
      {
        apiKey: 'synthetic-personal-key',
        activities: false,
        health: false,
        automatic: false,
      },
      expect.anything(),
    );
    expect(key().value).toBe('');
  });
  it('identifies a rejected key without suggesting an import failure', async () => {
    api.connect.mockRejectedValue({
      isAxiosError: true,
      response: { data: { message: 'key_required' } },
    });
    await render();
    await fill(key(), 'synthetic-personal-key');
    await act(async () =>
      element
        .querySelector('form')!
        .dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true }),
        ),
    );
    await render();
    expect(toast.error).toHaveBeenCalledWith('garmin_personal_key_required');
    expect(key().value).toBe('');
  });
  it('clears a draft key when switching users', async () => {
    await render();
    await fill(key(), 'synthetic-personal-key');
    expect(key().value).toBe('synthetic-personal-key');
    state.userId = 2;
    await render();
    expect(key().value).toBe('');
    expect(cache.getQueryData(['garmin-personal', 2])).toEqual(disconnected);
  });
  it('shows queued work without claiming completion or starting it again', async () => {
    api.status.mockResolvedValue({
      ...disconnected,
      connected: true,
      preferences: { activities: true, automatic: false },
      status: 'queued',
    });
    await render();
    expect(element.querySelector('[role=status]')?.textContent).toBe(
      'garmin_personal_queued',
    );
    expect(button('garmin_personal_sync').disabled).toBe(true);
    expect(button('garmin_personal_disconnect').disabled).toBe(false);
    expect(api.sync).not.toHaveBeenCalled();
  });
  it.each(['queued', 'running'] as const)(
    'locks preferences during %s work and unlocks them when finished',
    async (status) => {
      const data = {
        ...disconnected,
        connected: true,
        preferences: { activities: true, automatic: false },
        status,
      };
      api.status.mockResolvedValue(data);
      await render();
      for (const id of ['activities', 'health', 'automatic']) {
        const checkbox = element.querySelector<HTMLButtonElement>(
          '#garmin-personal-' + id,
        )!;
        expect(checkbox.disabled).toBe(true);
        await act(async () => checkbox.click());
      }
      expect(api.preferences).not.toHaveBeenCalled();
      expect(element.textContent).toContain(
        'garmin_personal_preferences_locked',
      );
      await act(async () =>
        cache.setQueryData(['garmin-personal', 1], {
          ...data,
          status: 'completed',
        }),
      );
      await render();
      for (const id of ['activities', 'health', 'automatic']) {
        expect(
          element.querySelector<HTMLButtonElement>('#garmin-personal-' + id)!
            .disabled,
        ).toBe(false);
      }
    },
  );
  it('shows unsupported files as skipped separately from failures and matches', async () => {
    api.status.mockResolvedValue({
      ...disconnected,
      connected: true,
      status: 'completed',
      result: {
        imported: 0,
        matched: 0,
        skipped: 1,
        failed: 0,
        needsReview: 0,
        pending: 0,
        truncated: false,
      },
    });
    await render();
    expect(element.textContent).toContain('garmin_personal_skipped');
    expect(element.querySelector('[role=alert]')).toBeNull();
  });
  it('separates an import failure from the accepted key', async () => {
    api.status.mockResolvedValue({
      ...disconnected,
      connected: true,
      preferences: { activities: true, automatic: false },
      status: 'failed',
      error: 'unavailable',
    });
    await render();
    expect(element.textContent).toContain('garmin_personal_key_accepted');
    expect(element.querySelector('[role=alert]')?.textContent).toBe(
      'garmin_personal_import_failed',
    );
    expect(element.textContent).not.toContain('garmin_personal_key_required');
    expect(element.textContent).not.toContain('garmin_personal_request_failed');
  });
  it('does not claim the key is accepted after Garmin rejects it', async () => {
    api.status.mockResolvedValue({
      ...disconnected,
      connected: true,
      preferences: { activities: true, automatic: false },
      status: 'key_required',
      error: 'key_required',
    });
    await render();
    expect(element.textContent).not.toContain('garmin_personal_key_accepted');
    expect(element.querySelector('[role=alert]')?.textContent).toBe(
      'garmin_personal_key_required',
    );
  });
  it('sends the health consent separately from the activities consent', async () => {
    api.connect.mockResolvedValue({
      ...disconnected,
      connected: true,
      preferences: { activities: false, health: true, automatic: false },
      status: 'idle',
    });
    await render();
    expect(
      element
        .querySelector('#garmin-personal-health')
        ?.getAttribute('data-state'),
    ).toBe('unchecked');
    await act(async () =>
      element
        .querySelector<HTMLButtonElement>('#garmin-personal-health')!
        .click(),
    );
    await fill(key(), 'synthetic-personal-key');
    await act(async () =>
      element
        .querySelector('form')!
        .dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true }),
        ),
    );
    await render();
    expect(api.connect).toHaveBeenCalledWith(
      {
        apiKey: 'synthetic-personal-key',
        activities: false,
        health: true,
        automatic: false,
      },
      expect.anything(),
    );
  });
  it('enables the pull button for a health-only connection but not for an empty one', async () => {
    api.status.mockResolvedValue({
      ...disconnected,
      connected: true,
      preferences: { activities: false, health: true, automatic: false },
      status: 'completed',
    });
    await render();
    expect(button('garmin_personal_sync').disabled).toBe(false);
    await act(async () =>
      cache.setQueryData(['garmin-personal', 1], {
        ...disconnected,
        connected: true,
        preferences: { activities: false, automatic: false },
        status: 'completed',
      }),
    );
    await render();
    expect(button('garmin_personal_sync').disabled).toBe(true);
  });
  it('shows health metric counts separately from activity counts', async () => {
    api.status.mockResolvedValue({
      ...disconnected,
      connected: true,
      status: 'completed',
      result: {
        imported: 1,
        matched: 0,
        skipped: 0,
        failed: 0,
        needsReview: 0,
        pending: 0,
        truncated: false,
        healthImported: 39,
        healthSkipped: 1,
        healthFailed: 0,
      },
    });
    await render();
    expect(element.textContent).toContain('garmin_personal_health_result');
    expect(element.textContent).toContain('garmin_personal_health_skipped');
    expect(element.textContent).not.toContain('garmin_personal_health_failed');
  });
});
