import { z } from 'zod';

import { AgentRecordSchema } from './agents.js';
import {
  ProjectRecordSchema,
  TaskRecordSchema,
} from './tasks.js';

const Id = z.string().min(1).max(128);
const Timestamp = z.string().datetime({ offset: true });

export const CollaborationSourceTypeSchema = z.enum([
  'user',
  'agent',
  'system',
]);

export const CollaborationMessageSchema = z
  .object({
    eventId: z.number().int().positive(),
    projectId: Id,
    taskId: Id.nullable(),
    roleId: Id.nullable(),
    authorAgentId: Id.nullable(),
    sourceType: CollaborationSourceTypeSchema,
    messageType: z.string().min(3).max(128),
    content: z.string().min(1).max(16_384),
    severity: z.enum(['debug', 'info', 'warning', 'error']),
    timestamp: Timestamp,
    rawPayload: z.unknown(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.sourceType === 'agent' && value.authorAgentId === null) {
      context.addIssue({
        code: 'custom',
        path: ['authorAgentId'],
        message: 'Agent message requires an Agent identity',
      });
    }
  });

export const CollaborationGraphEdgeSchema = z
  .object({
    kind: z.enum(['assignment', 'dependency', 'handoff']),
    fromId: Id,
    toId: Id,
    taskId: Id,
  })
  .strict();

export const CollaborationSnapshotSchema = z
  .object({
    project: ProjectRecordSchema,
    agents: z.array(AgentRecordSchema).max(512),
    tasks: z.array(TaskRecordSchema).max(4_096),
    messages: z.array(CollaborationMessageSchema).max(1_000),
    pendingTaskIds: z.array(Id).max(4_096),
    graphEdges: z.array(CollaborationGraphEdgeSchema).max(16_384),
    generatedAt: Timestamp,
  })
  .strict();

export const UserMessageRequestSchema = z
  .object({
    content: z.string().trim().min(1).max(8_192),
    taskId: Id.nullable().optional(),
    roleId: Id.nullable().optional(),
  })
  .strict();

export const AgentMessageRequestSchema = z
  .object({
    projectId: Id,
    taskId: Id.nullable().optional(),
    roleId: Id.nullable().optional(),
    authorAgentId: Id,
    content: z.string().trim().min(1).max(8_192),
    adapterVerified: z.boolean(),
  })
  .strict()
  .superRefine((value, context) => {
    if (!value.adapterVerified) {
      context.addIssue({
        code: 'custom',
        path: ['adapterVerified'],
        message: 'Agent messages require adapter verification',
      });
    }
  });

export const HandoffRequestSchema = z
  .object({
    taskId: Id,
    fromAgentId: Id.nullable().optional(),
    toAgentId: Id,
    reason: z.string().trim().min(1).max(2_048),
  })
  .strict();

export const InterventionActionSchema = z.enum([
  'pause',
  'resume',
  'cancel',
]);

export const InterventionRequestSchema = z
  .object({
    taskId: Id,
    expectedRevision: z.number().int().nonnegative(),
    action: InterventionActionSchema,
    reason: z.string().trim().min(1).max(2_048),
  })
  .strict();

export const InterventionResultSchema = z
  .object({
    taskId: Id,
    action: InterventionActionSchema,
    status: z.enum([
      'applied',
      'not_running',
      'cancellation_unconfirmed',
      'control_unconfirmed',
    ]),
    delivered: z.boolean().nullable(),
    detail: z.string().min(1).max(2_048),
    eventId: z.number().int().positive(),
  })
  .strict();

export type CollaborationMessage = z.infer<typeof CollaborationMessageSchema>;
export type CollaborationGraphEdge = z.infer<
  typeof CollaborationGraphEdgeSchema
>;
export type CollaborationSnapshot = z.infer<
  typeof CollaborationSnapshotSchema
>;
export type UserMessageRequest = z.infer<typeof UserMessageRequestSchema>;
export type AgentMessageRequest = z.infer<
  typeof AgentMessageRequestSchema
>;
export type HandoffRequest = z.infer<typeof HandoffRequestSchema>;
export type InterventionAction = z.infer<typeof InterventionActionSchema>;
export type InterventionRequest = z.infer<typeof InterventionRequestSchema>;
export type InterventionResult = z.infer<typeof InterventionResultSchema>;
