import { z } from 'zod';

export const HealthResponseSchema = z
  .object({
    status: z.literal('ok'),
    service: z.literal('madh-core'),
    schemaVersion: z.literal('1.0'),
    version: z.string().min(1).max(64),
    uptimeSeconds: z.number().int().nonnegative(),
    database: z
      .object({
        journalMode: z.literal('wal'),
        sqliteVersion: z.string().min(1).max(64),
      })
      .strict(),
    eventCount: z.number().int().nonnegative(),
  })
  .strict();

export const DiagnosticPingRequestSchema = z
  .object({
    message: z
      .string()
      .max(1024)
      .refine((value) => value.trim().length > 0, 'message must not be blank'),
    correlationId: z.string().min(1).max(128).optional(),
  })
  .strict();

export type HealthResponse = z.infer<typeof HealthResponseSchema>;
export type DiagnosticPingRequest = z.infer<
  typeof DiagnosticPingRequestSchema
>;
