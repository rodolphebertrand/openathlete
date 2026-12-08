import { z } from 'zod';

import { accessibleBy } from 'src/modules/auth/services/casl-prisma';
import { MAX_MANUAL_FIT_BYTES } from 'src/modules/core/helpers/manual-fit-import';
import type { ManualFitFile } from 'src/modules/core/services/manual-fit-import.service';

import { ToolError, run } from '../context';
import { confirmTokenProblem, issueConfirmToken } from './confirm-token';
import { ToolRegistrar, registerTool } from './deps';

/** What goes with a recorded activity when it is deleted */
const DELETED_WITH_IT = [
  'its training-load entries',
  'its records',
  'its feedback and its AI summary',
  'its weather and GPS normalization data',
  'its segments',
  'its comments',
];

const activityPreview = z.object({
  eventId: z.number(),
  name: z.string(),
  startDate: z.string(),
  sport: z.string(),
  distanceKm: z.number().nullable(),
  movingMinutes: z.number().nullable(),
  averageWatts: z.number().nullable(),
  normalizedWatts: z.number().nullable(),
});

const deleteActivityOutput = z.object({
  status: z.enum(['preview', 'deleted']),
  activities: z.array(activityPreview).optional(),
  alsoDeleted: z.array(z.string()).optional(),
  confirmToken: z.string().optional(),
  confirmExpiresAt: z.string().optional(),
  deleted: z.number().optional(),
});

const importFitOutput = z.object({
  eventId: z.number(),
  name: z.string(),
  startDate: z.string(),
  alreadyImported: z.boolean(),
  processingQueued: z.boolean(),
  warnings: z.array(z.string()),
});

export const registerActivityWriteTools: ToolRegistrar = (
  server,
  ctx,
  deps,
) => {
  registerTool(
    server,
    'delete_activity',
    {
      title: 'Delete recorded activities',
      description:
        'Deletes recorded activities, in two steps. First call, without confirmToken: nothing is deleted; the tool previews each activity and returns a confirmToken valid for 10 minutes. Second call, with that token and the same eventIds: the activities are deleted, together with their training load, records, feedback, weather, GPS normalization and segments. Planned sessions are not recorded activities: delete_sessions deletes those. The token binds the exact list of ids: previewing one set and deleting another is refused.',
      inputSchema: {
        eventIds: z
          .array(z.number().int().positive())
          .min(1)
          .max(50)
          .describe('Ids of the recorded activities to delete'),
        confirmToken: z
          .string()
          .max(500)
          .optional()
          .describe('The token of a preview call; omit it to preview'),
      },
      outputSchema: deleteActivityOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    ({ eventIds, confirmToken }) =>
      run(deleteActivityOutput, async () => {
        const secret = deps.config.get('JWT_SECRET_KEY');
        if (!secret) {
          throw new ToolError('The server has no signing secret configured.');
        }
        const ids = [...new Set(eventIds)];
        const ability = await deps.abilities.getFor({ user: ctx.user });
        const events = await deps.prisma.event.findMany({
          where: {
            AND: [
              {
                eventId: { in: ids },
                athleteId: { not: null },
                type: 'ACTIVITY',
              },
              accessibleBy(ability, 'delete').Event,
            ],
          },
          include: {
            activity: {
              select: {
                sport: true,
                distance: true,
                movingTime: true,
                averageWatts: true,
                weightedAverageWatts: true,
              },
            },
          },
          orderBy: { startDate: 'asc' },
        });
        const found = new Set(events.map((event) => event.eventId));
        const missing = ids.filter((id) => !found.has(id));
        if (missing.length) {
          throw new ToolError(
            `${missing.join(', ')}: not found, or not a recorded activity. delete_activity deletes recorded activities only; delete_sessions deletes planned sessions.`,
          );
        }
        const athletes = new Set(events.map((event) => event.athleteId));
        if (athletes.size > 1) {
          throw new ToolError(
            'These activities belong to several athletes: one athlete per call.',
          );
        }
        if (!confirmToken) {
          const { token, expiresAt } = issueConfirmToken(
            secret,
            ctx.user.userId,
            ids,
          );
          return {
            status: 'preview' as const,
            activities: events.map((event) => ({
              eventId: event.eventId,
              name: event.name,
              startDate: event.startDate.toISOString(),
              sport: event.activity?.sport ?? 'UNKNOWN',
              distanceKm: event.activity
                ? Math.round((event.activity.distance / 1000) * 100) / 100
                : null,
              movingMinutes: event.activity
                ? Math.round(event.activity.movingTime / 60)
                : null,
              averageWatts: event.activity?.averageWatts ?? null,
              normalizedWatts: event.activity?.weightedAverageWatts ?? null,
            })),
            alsoDeleted: DELETED_WITH_IT,
            confirmToken: token,
            confirmExpiresAt: new Date(expiresAt).toISOString(),
          };
        }
        const problem = confirmTokenProblem(
          secret,
          confirmToken,
          ctx.user.userId,
          ids,
        );
        if (problem) {
          throw new ToolError(
            `Confirmation token ${problem}. Call delete_activity without confirmToken to preview and get a fresh token, then call it again with that token.`,
          );
        }
        for (const eventId of ids) {
          await deps.events.deleteEvent(ctx.user, eventId);
        }
        return { status: 'deleted' as const, deleted: ids.length };
      }),
  );

  registerTool(
    server,
    'import_fit',
    {
      title: 'Import a recorded activity file',
      description:
        "Imports one recorded .fit file, base64-encoded, into the calling athlete's own calendar. The activity keeps its recorded date, streams and laps, and is processed like a synced one: training load, records, and weather and feedback questions when it started within the last 7 days. Sending the same file again returns the existing activity (alreadyImported); a different activity with the same start time is refused (FIT_DUPLICATE_TIME): delete the older one with delete_activity first. Up to 20 MB; the MCP transport itself caps payloads at 10 MB.",
      inputSchema: {
        file: z
          .string()
          .min(1)
          .describe('The recorded .fit file, base64-encoded'),
        name: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .optional()
          .describe(
            'Activity name; defaults to the filename, then "Imported activity"',
          ),
        filename: z
          .string()
          .trim()
          .max(120)
          .optional()
          .describe(
            'Original file name; a .fit extension is appended when missing',
          ),
      },
      outputSchema: importFitOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    ({ file, name, filename }) =>
      run(importFitOutput, async () => {
        const buffer = Buffer.from(file, 'base64');
        if (!buffer.length) {
          throw new ToolError(
            'The decoded file is empty: send the recorded .fit file, base64-encoded.',
          );
        }
        if (buffer.length > MAX_MANUAL_FIT_BYTES) {
          throw new ToolError(
            `The file is ${(buffer.length / 1024 / 1024).toFixed(1)} MB, over the ${Math.round(MAX_MANUAL_FIT_BYTES / 1024 / 1024)} MB limit.`,
          );
        }
        const trimmedName = name?.trim();
        const trimmedFilename = filename?.trim();
        const baseName =
          trimmedName ||
          trimmedFilename?.replace(/\.fit$/i, '') ||
          'Imported activity';
        const originalname =
          trimmedFilename && /\.fit$/i.test(trimmedFilename)
            ? trimmedFilename
            : `${baseName}.fit`;
        const result = await deps.fitImport.import(
          ctx.user,
          { originalname, size: buffer.length, buffer } satisfies ManualFitFile,
          baseName,
        );
        return {
          eventId: result.eventId,
          name: result.name,
          startDate: result.startDate.toISOString(),
          alreadyImported: result.alreadyImported,
          processingQueued: result.processingQueued,
          warnings: result.warnings ?? [],
        };
      }),
  );
};
