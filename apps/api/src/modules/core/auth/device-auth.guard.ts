import type { Request, Response } from 'express';

import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';

import { McpAuthService } from '../../mcp/auth/mcp-auth.service';
import { TOKEN_PREFIX } from '../../mcp/auth/tokens';

/**
 * Protects the device API (Edge apps such as AdaptiveRide / Intervals Workout)
 * with a personal access token: the `Bearer oa_pat_…` personal token carrying
 * the `read` scope. OAuth access tokens (`oa_at_`) expire in 1 h and are useless
 * for a device, so only personal tokens are accepted. There is no web session
 * here — a device only ever presents a PAT, so any other credential is refused
 * (unlike the activity-import API, which also accepts a session).
 */
@Injectable()
export class DeviceAuthGuard implements CanActivate {
  constructor(private readonly tokens: McpAuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const request = http.getRequest<Request & { user?: unknown }>();
    const response = http.getResponse<Response>();
    const header = request.headers.authorization;

    if (!header?.startsWith(`Bearer ${TOKEN_PREFIX.personal}`)) {
      response.setHeader('WWW-Authenticate', 'Bearer scope="read"');
      throw new UnauthorizedException(
        'A personal access token (Bearer oa_pat_…) with the read scope is required',
      );
    }

    const principal = await this.tokens.authenticate(
      header.slice(7).trim(),
      'MCP',
    );
    if (!principal || !principal.scopes.includes('read')) {
      response.setHeader(
        'WWW-Authenticate',
        'Bearer scope="read", error="invalid_token"',
      );
      throw new UnauthorizedException(
        'The access token is invalid, expired, revoked, or lacks the read scope',
      );
    }

    request.user = principal.user;
    return true;
  }
}