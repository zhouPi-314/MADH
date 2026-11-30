import { z } from 'zod';

const IdentifierSchema = z.string().min(1).max(128);
const TimestampSchema = z.string().datetime({ offset: true });
const ShortTextSchema = z.string().max(2_048);

export const ProjectStatusSchema = z.enum(['active', 'archived']);

export const ProjectRecordSchema = z
  .object({
    id: IdentifierSchema,
    name: z.string().min(1).max(160),
    description: z.string().max(4_096),
    workspaceRoot: z
      .string()
      .trim()
      .min(1)
      .max(2_048)
      .nullable()
      .default(null),
    status: ProjectStatusSchema,
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .strict();

export const TaskStatusSchema = z.enum([
  'draft',
  'planned',
  'ready',
  'assigned',
  'running',
  'blocked',
  'review',
  'completed',
  'failed',
  'cancelled',
  'skipped',
]);

export const TaskPrioritySchema = z.enum([
  'low',
  'normal',
  'high',
  'critical',
]);

export const TaskReviewStatusSchema = z.enum([
  'pending',
  'approved',
  'rejected',
]);

export const TaskAssignmentSourceSchema = z.enum([
  'none',
  'scheduler',
  'manual',
]);

export const TaskAcceptanceGateSchema = z
  .object({
    id: IdentifierSchema,
    name: z.string().min(1).max(256),
    kind: z.enum(['test', 'artifact', 'review', 'manual']),
    status: z.enum(['pending', 'passed', 'failed']),
    evidence: z.string().min(1).max(4_096).nullable(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.status === 'passed' && value.evidence === null) {
      context.addIssue({
        code: 'custom',
        path: ['evidence'],
        message: 'passed gate requires evidence',
      });
    }
  });

export const TaskAssignmentSchema = z
  .object({
    agentId: IdentifierSchema.nullable(),
    source: TaskAssignmentSourceSchema,
    reason: z.string().min(1).max(2_048).nullable(),
    assignedAt: TimestampSchema.nullable(),
  })
  .strict();

export const TaskRecordSchema = z
  .object({
    id: IdentifierSchema,
    projectId: IdentifierSchema,
    parentTaskId: IdentifierSchema.nullable(),
    title: z.string().min(1).max(256),
    description: z.string().max(8_192),
    priority: TaskPrioritySchema,
    weight: z.number().int().min(1).max(100),
    estimatedMinutes: z.number().int().positive().max(525_600).nullable(),
    dueAt: TimestampSchema.nullable(),
    requiredCapabilities: z.array(IdentifierSchema).max(128),
    candidateAgentIds: z.array(IdentifierSchema).max(128),
    budgetPolicyId: IdentifierSchema.nullable(),
    permissionScope: z.array(ShortTextSchema).max(128),
    status: TaskStatusSchema,
    completion: z.number().min(0).max(1),
    assignment: TaskAssignmentSchema,
    acceptanceGates: z.array(TaskAcceptanceGateSchema).max(128),
    reviewStatus: TaskReviewStatusSchema,
    artifacts: z.array(ShortTextSchema).max(256),
    testResults: z.array(ShortTextSchema).max(256),
    revision: z.number().int().nonnegative(),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (value.parentTaskId === value.id) {
      context.addIssue({
        code: 'custom',
        path: ['parentTaskId'],
        message: 'task cannot be its own parent',
      });
    }

    if (
      value.assignment.source !== 'none' &&
      value.assignment.agentId === null
    ) {
      context.addIssue({
        code: 'custom',
        path: ['assignment', 'agentId'],
        message: 'Assigned task requires an Agent identity',
      });
    }

    if (value.assignment.source === 'manual' && value.assignment.reason === null) {
      context.addIssue({
        code: 'custom',
        path: ['assignment', 'reason'],
        message: 'manual assignment requires a reason',
      });
    }

    if (value.status !== 'completed') {
      return;
    }

    if (value.completion !== 1) {
      context.addIssue({
        code: 'custom',
        path: ['completion'],
        message: 'completed task requires completion of 1',
      });
    }
    if (value.acceptanceGates.length === 0) {
      context.addIssue({
        code: 'custom',
        path: ['acceptanceGates'],
        message: 'completed task requires at least one acceptance gate',
      });
    } else if (
      value.acceptanceGates.some((gate) => gate.status !== 'passed')
    ) {
      context.addIssue({
        code: 'custom',
        path: ['acceptanceGates'],
        message: 'completed task requires all acceptance gates to pass',
      });
    }
    if (value.reviewStatus !== 'approved') {
      context.addIssue({
        code: 'custom',
        path: ['reviewStatus'],
        message: 'completed task requires approved review',
      });
    }
  });

export const TaskDependencySchema = z
  .object({
    projectId: IdentifierSchema,
    taskId: IdentifierSchema,
    dependsOnTaskId: IdentifierSchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (value.taskId === value.dependsOnTaskId) {
      context.addIssue({
        code: 'custom',
        path: ['dependsOnTaskId'],
        message: 'task cannot depend on itself',
      });
    }
  });

export const WeightedProgressSchema = z
  .object({
    completion: z.number().min(0).max(1),
    known: z.boolean(),
    totalWeight: z.number().nonnegative(),
    completedWeight: z.number().nonnegative(),
  })
  .strict();

export const TaskRecommendationSchema = z
  .object({
    agentId: IdentifierSchema,
    score: z.number().int(),
    reasons: z.array(z.string().min(1).max(1_024)).max(64),
  })
  .strict();

export const ScheduledTaskSchema = z
  .object({
    taskId: IdentifierSchema,
    priority: TaskPrioritySchema,
    weight: z.number().int().min(1).max(100),
    dueAt: TimestampSchema.nullable(),
    recommendations: z.array(TaskRecommendationSchema).max(256),
    missingCapabilities: z.array(IdentifierSchema).max(128),
  })
  .strict();

export const ProjectSnapshotSchema = z
  .object({
    project: ProjectRecordSchema,
    tasks: z.array(TaskRecordSchema).max(4_096),
    dependencies: z.array(TaskDependencySchema).max(16_384),
    progress: WeightedProgressSchema,
    scheduledTasks: z.array(ScheduledTaskSchema).max(4_096),
    invalidDependencies: z.array(IdentifierSchema).max(4_096),
    generatedAt: TimestampSchema,
  })
  .strict();

export const ProjectCreateRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(160),
    description: z.string().max(4_096).default(''),
    workspaceRoot: z.string().trim().min(1).max(2_048),
  })
  .strict();

export const TaskCreateRequestSchema = z
  .object({
    parentTaskId: IdentifierSchema.nullable().default(null),
    title: z.string().trim().min(1).max(256),
    description: z.string().max(8_192).default(''),
    priority: TaskPrioritySchema.default('normal'),
    weight: z.number().int().min(1).max(100).default(1),
    estimatedMinutes: z
      .number()
      .int()
      .positive()
      .max(525_600)
      .nullable()
      .default(null),
    dueAt: TimestampSchema.nullable().default(null),
    requiredCapabilities: z.array(IdentifierSchema).max(128).default([]),
    candidateAgentIds: z.array(IdentifierSchema).max(128).default([]),
    budgetPolicyId: IdentifierSchema.nullable().default(null),
    permissionScope: z.array(ShortTextSchema).max(128).default([]),
    acceptanceGates: z.array(TaskAcceptanceGateSchema).max(128).default([]),
    artifacts: z.array(ShortTextSchema).max(256).default([]),
    testResults: z.array(ShortTextSchema).max(256).default([]),
  })
  .strict();

export const TaskPatchRequestSchema = z
  .object({
    expectedRevision: z.number().int().nonnegative(),
    parentTaskId: IdentifierSchema.nullable().optional(),
    title: z.string().trim().min(1).max(256).optional(),
    description: z.string().max(8_192).optional(),
    priority: TaskPrioritySchema.optional(),
    weight: z.number().int().min(1).max(100).optional(),
    estimatedMinutes: z
      .number()
      .int()
      .positive()
      .max(525_600)
      .nullable()
      .optional(),
    dueAt: TimestampSchema.nullable().optional(),
    requiredCapabilities: z.array(IdentifierSchema).max(128).optional(),
    candidateAgentIds: z.array(IdentifierSchema).max(128).optional(),
    budgetPolicyId: IdentifierSchema.nullable().optional(),
    permissionScope: z.array(ShortTextSchema).max(128).optional(),
    acceptanceGates: z
      .array(TaskAcceptanceGateSchema)
      .max(128)
      .optional(),
    artifacts: z.array(ShortTextSchema).max(256).optional(),
    testResults: z.array(ShortTextSchema).max(256).optional(),
    completion: z.number().min(0).max(1).optional(),
    reviewStatus: TaskReviewStatusSchema.optional(),
  })
  .strict();

export const TaskDependencyReplaceRequestSchema = z
  .object({
    expectedRevision: z.number().int().nonnegative(),
    dependsOnTaskIds: z.array(IdentifierSchema).max(512),
  })
  .strict()
  .superRefine((value, context) => {
    if (new Set(value.dependsOnTaskIds).size !== value.dependsOnTaskIds.length) {
      context.addIssue({
        code: 'custom',
        path: ['dependsOnTaskIds'],
        message: 'dependency IDs must be unique',
      });
    }
  });

export const TaskTransitionRequestSchema = z
  .object({
    expectedRevision: z.number().int().nonnegative(),
    status: TaskStatusSchema,
  })
  .strict();

export const TaskAssignmentOverrideRequestSchema = z
  .object({
    expectedRevision: z.number().int().nonnegative(),
    agentId: IdentifierSchema,
    reason: z.string().trim().min(1).max(2_048),
  })
  .strict();

export type ProjectStatus = z.infer<typeof ProjectStatusSchema>;
export type ProjectRecord = z.infer<typeof ProjectRecordSchema>;
export type TaskStatus = z.infer<typeof TaskStatusSchema>;
export type TaskPriority = z.infer<typeof TaskPrioritySchema>;
export type TaskReviewStatus = z.infer<typeof TaskReviewStatusSchema>;
export type TaskAssignmentSource = z.infer<
  typeof TaskAssignmentSourceSchema
>;
export type TaskAcceptanceGate = z.infer<
  typeof TaskAcceptanceGateSchema
>;
export type TaskAssignment = z.infer<typeof TaskAssignmentSchema>;
export type TaskRecord = z.infer<typeof TaskRecordSchema>;
export type TaskDependency = z.infer<typeof TaskDependencySchema>;
export type WeightedProgress = z.infer<typeof WeightedProgressSchema>;
export type TaskRecommendation = z.infer<
  typeof TaskRecommendationSchema
>;
export type ScheduledTask = z.infer<typeof ScheduledTaskSchema>;
export type ProjectSnapshot = z.infer<typeof ProjectSnapshotSchema>;
export type ProjectCreateRequest = z.infer<
  typeof ProjectCreateRequestSchema
>;
export type TaskCreateRequest = z.infer<typeof TaskCreateRequestSchema>;
export type TaskPatchRequest = z.infer<typeof TaskPatchRequestSchema>;
export type TaskDependencyReplaceRequest = z.infer<
  typeof TaskDependencyReplaceRequestSchema
>;
export type TaskTransitionRequest = z.infer<
  typeof TaskTransitionRequestSchema
>;
export type TaskAssignmentOverrideRequest = z.infer<
  typeof TaskAssignmentOverrideRequestSchema
>;
