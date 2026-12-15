import { subject } from '@casl/ability';

import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';

import { MetricType, TrainingZoneType } from '@openathlete/database';
import {
  CreateTrainingZoneDto,
  METRIC_TYPE,
  POWER_ZONE_SPORTS,
  UpdateTrainingZoneDto,
  powerZoneBounds,
} from '@openathlete/shared';

import { PlannedLoadInputsChangedEvent } from 'src/events';
import { CaslAbilityFactory } from 'src/modules/auth';
import { AuthUser } from 'src/modules/auth/decorators/user.decorator';
import { PrismaService } from 'src/modules/prisma/services/prisma.service';

import { MetricService } from './metric.service';

/** An FTP to set: the sport it belongs to, the day, and what it comes from */
export interface SetFtpOptions {
  /** The new FTP, in watts */
  value: number;
  /** The sport the FTP belongs to: its metric, and the zones rescaled */
  sport: 'cycling' | 'running';
  /** The day the FTP was set */
  date: Date;
  /** What the FTP comes from, kept on the metric as the audit trail */
  notes?: string;
}

/** A power zone as rescaled */
export interface SetFtpZone {
  trainingZoneId: number;
  name: string;
  min: number;
  max: number;
}

export interface SetFtpResult {
  /** The FTP logged before this one, if there was one */
  previousFtp: number | null;
  /** The power zones as they now stand */
  zones: SetFtpZone[];
}

@Injectable()
export class TrainingZoneService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly abilities: CaslAbilityFactory,
    private readonly metrics: MetricService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  async getAllForAthlete(user: AuthUser, athleteId: number) {
    const ability = await this.abilities.getFor({ user });
    // Check access to athlete
    const athlete = await this.prisma.athlete.findUnique({
      where: { athleteId: athleteId },
    });
    if (!athlete) throw new NotFoundException('Athlete not found');
    if (!ability.can('read', subject('Athlete', athlete))) {
      throw new ForbiddenException('Not allowed to access this athlete');
    }
    const zones = await this.prisma.trainingZone.findMany({
      where: { athleteId: athleteId },
      include: { values: true },
      orderBy: { index: 'asc' },
    });
    return zones;
  }

  /**
   * Time in zones depends on the zones: the background job reads it again.
   * So does the load of planned sessions set in zones: the recalculation job
   * estimates it again.
   */
  private async afterZonesChange(athleteId: number) {
    await this.prisma.eventActivity.updateMany({
      where: { event: { athleteId } },
      data: { intensityVersion: 0 },
    });
    this.eventEmitter?.emit(
      PlannedLoadInputsChangedEvent.SLUG,
      new PlannedLoadInputsChangedEvent({ athleteId }),
    );
  }

  async create(user: AuthUser, dto: CreateTrainingZoneDto) {
    const ability = await this.abilities.getFor({ user });
    // Check access to athlete
    const athlete = await this.prisma.athlete.findUnique({
      where: { athleteId: dto.athleteId },
    });
    if (!athlete) throw new NotFoundException('Athlete not found');
    if (!ability.can('update', subject('Athlete', athlete))) {
      throw new ForbiddenException('Not allowed to update this athlete');
    }
    const existingCount = await this.prisma.trainingZone.count({
      where: { athleteId: dto.athleteId, type: dto.type },
    });
    const zone = await this.prisma.trainingZone.create({
      data: {
        name: dto.name,
        description: dto.description ?? '',
        index: existingCount,
        type: dto.type,
        color: dto.color,
        athleteId: dto.athleteId,
        values: {
          create: [{ min: dto.min, max: dto.max, sports: dto.sports }],
        },
      },
      include: { values: true },
    });
    await this.afterZonesChange(dto.athleteId);
    return zone;
  }

  async update(
    user: AuthUser,
    trainingZoneId: number,
    dto: UpdateTrainingZoneDto,
  ) {
    const ability = await this.abilities.getFor({ user });
    const zone = await this.prisma.trainingZone.findUnique({
      where: { trainingZoneId: trainingZoneId },
      include: { values: true },
    });
    if (!zone) throw new NotFoundException('Training zone not found');
    const athlete = await this.prisma.athlete.findUnique({
      where: { athleteId: zone.athleteId },
    });
    if (!athlete) throw new NotFoundException('Athlete not found');
    if (!ability.can('update', subject('Athlete', athlete))) {
      throw new ForbiddenException('Not allowed to update this athlete');
    }
    // For now, update only the first value
    const updatedZone = await this.prisma.trainingZone.update({
      where: { trainingZoneId: trainingZoneId },
      data: {
        name: dto.name,
        description: dto.description ?? '',
        color: dto.color,
        ...(dto.type && { type: dto.type }),
        values: {
          update: zone.values[0]
            ? [
                {
                  where: {
                    trainingZoneValueId: zone.values[0].trainingZoneValueId,
                  },
                  data: { min: dto.min, max: dto.max, sports: dto.sports },
                },
              ]
            : [],
        },
      },
      include: { values: true },
    });
    await this.afterZonesChange(zone.athleteId);
    return updatedZone;
  }

  async delete(user: AuthUser, trainingZoneId: number) {
    const ability = await this.abilities.getFor({ user });
    const zone = await this.prisma.trainingZone.findUnique({
      where: { trainingZoneId: trainingZoneId },
    });
    if (!zone) throw new NotFoundException('Training zone not found');
    const athlete = await this.prisma.athlete.findUnique({
      where: { athleteId: zone.athleteId },
    });
    if (!athlete) throw new NotFoundException('Athlete not found');
    if (!ability.can('update', subject('Athlete', athlete))) {
      throw new ForbiddenException('Not allowed to update this athlete');
    }
    await this.prisma.trainingZoneValue.deleteMany({
      where: { trainingZoneId: trainingZoneId },
    });
    await this.prisma.trainingZone.delete({
      where: { trainingZoneId: trainingZoneId },
    });
    await this.afterZonesChange(zone.athleteId);
    return { success: true };
  }

  /**
   * Sets an athlete's FTP and rescales their power zones to the canonical
   * five-zone model at the new FTP, in one transaction: the metric and the
   * zones move together, so workouts can never end up targeting the zones of
   * an older FTP. Expects exactly five power zones — a custom model is
   * adjusted zone by zone instead. The FTP before this one is reported, and
   * the notes kept on the metric are the audit trail.
   */
  async setFtp(
    user: AuthUser,
    athleteId: number,
    opts: SetFtpOptions,
  ): Promise<SetFtpResult> {
    const ability = await this.abilities.getFor({ user });
    const athlete = await this.prisma.athlete.findUnique({
      where: { athleteId: athleteId },
    });
    if (!athlete) throw new NotFoundException('Athlete not found');
    if (!ability.can('update', subject('Athlete', athlete))) {
      throw new ForbiddenException('Not allowed to update this athlete');
    }

    const bounds = powerZoneBounds(opts.value);
    if (!bounds) {
      throw new BadRequestException(
        'That FTP is too low for the five power zones to have distinct bounds.',
      );
    }

    const metricType =
      opts.sport === 'running'
        ? MetricType.FTP_RUNNING
        : MetricType.FTP_CYCLING;
    const family = POWER_ZONE_SPORTS[opts.sport];

    const zones = await this.prisma.trainingZone.findMany({
      where: { athleteId: athleteId, type: TrainingZoneType.POWER },
      include: { values: true },
      orderBy: { index: 'asc' },
    });
    if (zones.length !== 5) {
      throw new BadRequestException(
        `Setting an FTP rescales the canonical five-zone model, but the athlete has ${zones.length} power zones. Adjust the zones first so there are exactly five, or change them individually.`,
      );
    }

    // The values of the sport being set: a value without sports applies to
    // all sports, so it belongs to every family
    const rows = zones.flatMap((zone, position) =>
      zone.values
        .filter(
          (value) =>
            value.sports.length === 0 ||
            value.sports.some((sport) => family.includes(sport)),
        )
        .map((value) => ({ value, zone, position })),
    );
    if (rows.length === 0) {
      throw new BadRequestException(
        `The athlete has power zones, but none for ${opts.sport}.`,
      );
    }

    const previous = await this.prisma.athleteMetric.findFirst({
      where: { athleteId: athleteId, type: metricType },
      orderBy: { date: 'desc' },
      select: { value: true },
    });

    const rescaled = await this.prisma.$transaction(async (tx) => {
      await this.metrics.createMetric(
        user,
        {
          type: metricType as METRIC_TYPE,
          value: opts.value,
          date: opts.date,
          ...(opts.notes !== undefined && { notes: opts.notes }),
        },
        athleteId,
        tx,
      );
      const out: SetFtpZone[] = [];
      const seen = new Set<number>();
      for (const { value, zone, position } of rows) {
        const bound = bounds[position];
        await tx.trainingZoneValue.update({
          where: { trainingZoneValueId: value.trainingZoneValueId },
          data: { min: bound.min, max: bound.max },
        });
        // A zone carrying several matching values rescales once
        if (!seen.has(zone.trainingZoneId)) {
          seen.add(zone.trainingZoneId);
          out.push({
            trainingZoneId: zone.trainingZoneId,
            name: zone.name,
            min: bound.min,
            max: bound.max,
          });
        }
      }
      return out;
    });

    await this.afterZonesChange(athleteId);
    return { previousFtp: previous?.value ?? null, zones: rescaled };
  }
}
