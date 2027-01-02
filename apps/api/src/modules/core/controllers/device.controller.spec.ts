import request from 'supertest';

import { INestApplication, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { McpAuthService } from '../../mcp/auth/mcp-auth.service';
import { DeviceAuthGuard } from '../auth/device-auth.guard';
import { DeviceSessionService } from '../services/device-session.service';
import { WbalService } from '../services/wbal.service';
import { DeviceController } from './device.controller';

// Lightweight HTTP test of the device endpoint: boots a minimal Nest app
// (controller + OAuth guard) with WbalService and McpAuthService mocked — no
// database, no full CoreModule. Validates the real flow: route → guard →
// controller → JSON response. OAuth only (Direction A, #403): PATs are refused.
describe('DeviceController (device API OAuth)', () => {
  let app: INestApplication;
  const wbal = { getDeviceParameters: jest.fn() };
  const sessions = {
    getTodaySessions: jest.fn(),
    getSession: jest.fn(),
  };
  const auth = { authenticate: jest.fn() };
  const OAUTH = 'Bearer oa_at_test123';

  beforeAll(async () => {
    const ref = await Test.createTestingModule({
      controllers: [DeviceController],
      providers: [
        DeviceAuthGuard,
        { provide: WbalService, useValue: wbal },
        { provide: DeviceSessionService, useValue: sessions },
        { provide: McpAuthService, useValue: auth },
      ],
    }).compile();
    app = ref.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('renvoie les paramètres avec un token OAuth read valide', async () => {
    auth.authenticate.mockResolvedValue({
      user: { userId: 1, athlete: { athleteId: 12 } },
      scopes: ['read'],
    });
    wbal.getDeviceParameters.mockResolvedValue({
      ftp: 252,
      cp: 267,
      wprime: 22500,
      pmax: 946,
      lthr: 187,
    });
    const res = await request(app.getHttpServer())
      .get('/device/parameters')
      .set('Authorization', OAUTH)
      .expect(200);
    expect(res.body).toEqual({
      ftp: 252,
      cp: 267,
      wprime: 22500,
      pmax: 946,
      lthr: 187,
    });
    expect(wbal.getDeviceParameters).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 1 }),
      12,
    );
  });

  it('répond 401 sans token', async () => {
    await request(app.getHttpServer()).get('/device/parameters').expect(401);
  });

  it('répond 401 avec un PAT (plus de repli, Direction A)', async () => {
    await request(app.getHttpServer())
      .get('/device/parameters')
      .set('Authorization', 'Bearer oa_pat_test123')
      .expect(401);
  });

  it('répond 401 avec un token OAuth sans le scope read', async () => {
    auth.authenticate.mockResolvedValue({
      user: { userId: 1 },
      scopes: ['write'],
    });
    await request(app.getHttpServer())
      .get('/device/parameters')
      .set('Authorization', OAUTH)
      .expect(401);
  });

  it('renvoie les séances du jour avec un token OAuth read valide', async () => {
    auth.authenticate.mockResolvedValue({
      user: { userId: 1, athlete: { athleteId: 12 } },
      scopes: ['read'],
    });
    const day = [
      {
        id: 7,
        name: 'Séance tempo',
        sport: 'CYCLING',
        description: '3x8min',
        startDate: '2026-12-20T08:00:00.000Z',
        workoutSteps: [],
      },
    ];
    sessions.getTodaySessions.mockResolvedValue(day);
    const res = await request(app.getHttpServer())
      .get('/device/today-session')
      .set('Authorization', OAUTH)
      .expect(200);
    expect(res.body).toEqual(day);
    expect(sessions.getTodaySessions).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 1 }),
      12,
    );
  });

  it('renvoie une séance par id', async () => {
    auth.authenticate.mockResolvedValue({
      user: { userId: 1, athlete: { athleteId: 12 } },
      scopes: ['read'],
    });
    const session = {
      id: 7,
      name: 'Séance tempo',
      sport: 'CYCLING',
      description: '3x8min',
      startDate: '2026-12-20T08:00:00.000Z',
      workoutSteps: [],
    };
    sessions.getSession.mockResolvedValue(session);
    const res = await request(app.getHttpServer())
      .get('/device/session/7')
      .set('Authorization', OAUTH)
      .expect(200);
    expect(res.body).toEqual(session);
    expect(sessions.getSession).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 1 }),
      12,
      7,
    );
  });

  it("répond 404 si la séance demandée n'existe pas", async () => {
    auth.authenticate.mockResolvedValue({
      user: { userId: 1, athlete: { athleteId: 12 } },
      scopes: ['read'],
    });
    sessions.getSession.mockRejectedValue(
      new NotFoundException('Session not found'),
    );
    await request(app.getHttpServer())
      .get('/device/session/999')
      .set('Authorization', OAUTH)
      .expect(404);
  });

  it('ignore tout athleteId et scope à l’athlète du token (pas d’override)', async () => {
    auth.authenticate.mockResolvedValue({
      user: { userId: 1, athlete: { athleteId: 12 } },
      scopes: ['read'],
    });
    sessions.getTodaySessions.mockResolvedValue([]);
    await request(app.getHttpServer())
      .get('/device/today-session?athleteId=999')
      .set('Authorization', OAUTH)
      .expect(200);
    expect(sessions.getTodaySessions).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 1 }),
      12,
    );
  });
});