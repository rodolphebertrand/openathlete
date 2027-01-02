import { UnauthorizedException } from '@nestjs/common';

import { DeviceAuthGuard } from './device-auth.guard';

describe('DeviceAuthGuard (OAuth only — Direction A, #403)', () => {
  function setup(principal: { user: unknown; scopes: string[] } | null) {
    const tokens = { authenticate: jest.fn(async () => principal) };
    const guard = new DeviceAuthGuard(tokens as never);
    return { guard, tokens };
  }

  function context(header?: string) {
    const request: { headers: { authorization?: string }; user?: unknown } = {
      headers: { authorization: header },
    };
    const response = { setHeader: jest.fn() };
    const ctx = {
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => response,
      }),
    } as never;
    return { request, response, ctx };
  }

  it('rejette un PAT oa_pat_ — plus de repli (Direction A)', async () => {
    const { guard } = setup({ user: { userId: 1 }, scopes: ['read'] });
    await expect(
      guard.canActivate(context('Bearer oa_pat_secret123').ctx),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rejette un header absent ou non-OAuth', async () => {
    const { guard } = setup(null);
    await expect(guard.canActivate(context().ctx)).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(
      guard.canActivate(context('Bearer jwt-session').ctx),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rejette un PAT sans le scope read', async () => {
    const { guard } = setup({ user: { userId: 1 }, scopes: ['write'] });
    await expect(
      guard.canActivate(context('Bearer oa_pat_x').ctx),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rejette un token OAuth invalide ou expiré', async () => {
    const { guard } = setup(null);
    await expect(
      guard.canActivate(context('Bearer oa_at_bad').ctx),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('accepte un OAuth access token oa_at_ avec le scope read', async () => {
    const user = { userId: 1, athlete: { athleteId: 12 } };
    const { guard } = setup({ user, scopes: ['read'] });
    const { request, ctx } = context('Bearer oa_at_secret456');
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(request.user).toEqual(user);
  });

  it('rejette un OAuth access token sans le scope read', async () => {
    const { guard } = setup({ user: { userId: 1 }, scopes: ['write'] });
    await expect(
      guard.canActivate(context('Bearer oa_at_x').ctx),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rejette un refresh token oa_rt_ (seul le scope read sur oa_at_ passe)', async () => {
    const { guard } = setup({ user: { userId: 1 }, scopes: ['read'] });
    await expect(
      guard.canActivate(context('Bearer oa_rt_x').ctx),
    ).rejects.toThrow(UnauthorizedException);
  });
});
