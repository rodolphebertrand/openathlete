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
 * with an OAuth access token (`Bearer oa_at_…`) carrying the `read` scope,
 * issued to the device through the OAuth `DEVICE` grant (#342 / PR #456).
 *
 * Personal access tokens are deliberately NOT accepted (Direction A, #403):
 * device tokens are revocable, so removing a device in settings truly cuts its
 * access. There is no web session here.
 *
 * TODO(#456): once the DEVICE grant lands, confirm device tokens carry the
 * expected grant marker/scope and tighten the check if needed.
 */
@Injectable()
export class DeviceAuthGuard implements CanActivate {
  constructor(private readonly tokens: McpAuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const request = http.getRequest<Request & { user?: unknown }>();
    const response = http.getResponse<Response>();
    const header = request.headers.authorization;

    if (!header?.startsWith(`Bearer ${TOKEN_PREFIX.access}`)) {
      response.setHeader('WWW-Authenticate', 'Bearer scope="read"');
      throw new UnauthorizedException('Sign in required');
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
      throw new UnauthorizedException('Access expired: reconnect');
    }

    request.user = principal.user;
    return true;
  }
}