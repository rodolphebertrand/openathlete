import {
  BadRequestException,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';

import { JwtUser } from 'src/modules/auth';
import { AuthUser } from 'src/modules/auth/decorators/user.decorator';

import { DeviceAuthGuard } from '../auth/device-auth.guard';
import { DeviceSessionService } from '../services/device-session.service';
import { WbalService } from '../services/wbal.service';

/**
 * Read-only API for Edge devices (AdaptiveRide, Intervals Workout clones).
 * Authenticated by an OAuth access token issued through the DEVICE grant (see
 * DeviceAuthGuard) — never a web session, never a personal access token
 * (Direction A, #403). Exposes the effective power parameters and the training
 * sessions (today / by id).
 *
 * Every endpoint is scoped to the token's own athlete — no athlete override
 * (coaches included), so a device only ever reaches its owner's data.
 */
@ApiTags('Device')
@Controller('device')
@UseGuards(DeviceAuthGuard)
export class DeviceController {
  constructor(
    private readonly wbal: WbalService,
    private readonly sessions: DeviceSessionService,
  ) {}

  @Get('parameters')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Effective power parameters for an Edge device',
    description:
      "Resolves { ftp, cp, wprime, pmax, lthr } for the token's athlete: manual overrides win, else auto-estimates (CP/W' from the 2P model, Pmax from the best short-duration effort). Presented to Edge apps via an OAuth access token (DEVICE grant).",
  })
  @ApiResponse({ status: 200, description: 'The resolved power parameters' })
  @ApiResponse({ status: 401, description: 'Invalid or missing access token' })
  async getParameters(@JwtUser() user: AuthUser) {
    const aid = user.athlete?.athleteId;
    if (!aid) {
      throw new BadRequestException('No athlete linked to this token');
    }
    return this.wbal.getDeviceParameters(user, aid);
  }

  @Get('today-session')
  @ApiBearerAuth()
  @ApiOperation({
    summary: "Today's training sessions for an Edge device",
    description:
      "Returns the athlete's TRAINING sessions scheduled for today in the athlete's timezone (UTC fallback when unknown), each flattened to { id, name, sport, description, workoutSteps } for Intervals-Workout-style apps. Scoped to the token's own athlete.",
  })
  @ApiResponse({ status: 200, description: "Today's sessions" })
  @ApiResponse({ status: 401, description: 'Invalid or missing access token' })
  async getTodaySession(@JwtUser() user: AuthUser) {
    const aid = user.athlete?.athleteId;
    if (!aid) {
      throw new BadRequestException('No athlete linked to this token');
    }
    return this.sessions.getTodaySessions(user, aid);
  }

  @Get('session/:id')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'A single training session by id',
    description:
      'Returns one TRAINING session ({ id, name, sport, description, workoutSteps }) scoped to the token owner.',
  })
  @ApiResponse({ status: 200, description: 'The session' })
  @ApiResponse({ status: 401, description: 'Invalid or missing access token' })
  @ApiResponse({ status: 404, description: 'Session not found' })
  async getSession(
    @JwtUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
  ) {
    const aid = user.athlete?.athleteId;
    if (!aid) {
      throw new BadRequestException('No athlete linked to this token');
    }
    return this.sessions.getSession(user, aid, id);
  }
}