import {
  BadRequestException,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';

import { JwtUser } from 'src/modules/auth';
import { AuthUser } from 'src/modules/auth/decorators/user.decorator';

import { DeviceAuthGuard } from '../auth/device-auth.guard';
import { DeviceSessionService } from '../services/device-session.service';
import { WbalService } from '../services/wbal.service';

/**
 * Read-only API for Edge devices (AdaptiveRide, Intervals Workout clones).
 * Authenticated by a personal access token (see DeviceAuthGuard), never a web
 * session. Exposes the effective power parameters and the training sessions
 * (today / by id).
 *
 * `?athleteId` is accepted for coaches managing several athletes; without it
 * the token's own athlete is used. Access is CASL-checked per athlete
 * (RecordService.targetAthleteId) — a token only reaches athletes its owner
 * may read.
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
      "Resolves { ftp, cp, wprime, pmax, lthr } for the athlete: manual overrides win, else auto-estimates (CP/W' from the 2P model, Pmax from the best short-duration effort). Presented to Edge apps via a personal access token. Optional athleteId for coaches; defaults to the token owner's athlete.",
  })
  @ApiQuery({
    name: 'athleteId',
    type: Number,
    required: false,
    description: "Optional athlete ID; defaults to the token owner's athlete.",
  })
  @ApiResponse({ status: 200, description: 'The resolved power parameters' })
  @ApiResponse({ status: 401, description: 'Invalid or missing access token' })
  async getParameters(
    @JwtUser() user: AuthUser,
    @Query('athleteId', new ParseIntPipe({ optional: true }))
    athleteId?: number,
  ) {
    const aid = athleteId ?? user.athlete?.athleteId;
    if (!aid) {
      throw new BadRequestException(
        'No athlete is associated with this access token',
      );
    }
    return this.wbal.getDeviceParameters(user, aid);
  }

  @Get('today-session')
  @ApiBearerAuth()
  @ApiOperation({
    summary: "Today's training sessions for an Edge device",
    description:
      "Returns the athlete's TRAINING sessions scheduled for today in the athlete's timezone (UTC fallback when unknown), each flattened to { id, name, sport, description, workoutSteps } for Intervals-Workout-style apps. Optional athleteId for coaches; defaults to the token owner's athlete.",
  })
  @ApiQuery({
    name: 'athleteId',
    type: Number,
    required: false,
    description: "Optional athlete ID; defaults to the token owner's athlete.",
  })
  @ApiResponse({ status: 200, description: "Today's sessions" })
  @ApiResponse({ status: 401, description: 'Invalid or missing access token' })
  async getTodaySession(
    @JwtUser() user: AuthUser,
    @Query('athleteId', new ParseIntPipe({ optional: true }))
    athleteId?: number,
  ) {
    const aid = athleteId ?? user.athlete?.athleteId;
    if (!aid) {
      throw new BadRequestException(
        'No athlete is associated with this access token',
      );
    }
    return this.sessions.getTodaySessions(user, aid);
  }

  @Get('session/:id')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'A single training session by id',
    description:
      'Returns one TRAINING session ({ id, name, sport, description, workoutSteps }) scoped to the token owner, or to the optional athleteId.',
  })
  @ApiQuery({
    name: 'athleteId',
    type: Number,
    required: false,
    description: "Optional athlete ID; defaults to the token owner's athlete.",
  })
  @ApiResponse({ status: 200, description: 'The session' })
  @ApiResponse({ status: 401, description: 'Invalid or missing access token' })
  @ApiResponse({ status: 404, description: 'Session not found' })
  async getSession(
    @JwtUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Query('athleteId', new ParseIntPipe({ optional: true }))
    athleteId?: number,
  ) {
    const aid = athleteId ?? user.athlete?.athleteId;
    if (!aid) {
      throw new BadRequestException(
        'No athlete is associated with this access token',
      );
    }
    return this.sessions.getSession(user, aid, id);
  }
}
