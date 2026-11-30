import { z } from 'zod';

export const CredentialSetRequestSchema = z
  .object({
    value: z.string().min(1).max(64 * 1024),
  })
  .strict();

export const CredentialKeysSchema = z
  .object({
    keys: z.array(z.string().min(1).max(128)).max(1_024),
  })
  .strict();

export type CredentialSetRequest = z.infer<
  typeof CredentialSetRequestSchema
>;
export type CredentialKeys = z.infer<typeof CredentialKeysSchema>;
