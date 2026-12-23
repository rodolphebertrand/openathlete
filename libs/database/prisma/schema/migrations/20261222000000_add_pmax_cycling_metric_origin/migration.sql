-- Add the PMAX_CYCLING metric type (best short-duration power, in watts) so
-- Pmax can be persisted and manually overridden like CRITICAL_POWER_CYCLING and
-- W_PRIME_CYCLING, and add a MetricOrigin enum distinguishing manually-entered
-- values (MANUAL) from OA-estimated ones (ESTIMATED) on athlete metrics.
ALTER TYPE "public"."metric_type" ADD VALUE 'PMAX_CYCLING';

-- CreateEnum
CREATE TYPE "public"."metric_origin" AS ENUM ('MANUAL', 'ESTIMATED');

-- AddColumn — existing rows predate the origin concept: they were entered by
-- hand, so they default to MANUAL.
ALTER TABLE "public"."athlete_metric" ADD COLUMN "origin" "public"."metric_origin" NOT NULL DEFAULT 'MANUAL';
