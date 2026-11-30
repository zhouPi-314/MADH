import type {
  RoleBinding,
  RoleRecord,
  TaskRecord,
} from '@madh/contracts';

export type TaskExecutionAuthorization =
  | {
      ok: true;
      grantedPermissions: string[];
    }
  | {
      ok: false;
      code:
        | 'permission_scope_required'
        | 'role_binding_required'
        | 'permission_denied';
      message: string;
      missingPermissions?: string[];
    };

export function authorizeTaskExecution(
  task: Pick<TaskRecord, 'permissionScope'>,
  agentId: string,
  roles: ReadonlyArray<RoleRecord>,
  bindings: ReadonlyArray<RoleBinding>,
): TaskExecutionAuthorization {
  if (task.permissionScope.length === 0) {
    return {
      ok: false,
      code: 'permission_scope_required',
      message: 'Execution requires an explicit task permission scope',
    };
  }

  const enabledRoleIds = new Set(
    bindings
      .filter((binding) => binding.agentId === agentId && binding.enabled)
      .map((binding) => binding.roleId),
  );
  if (enabledRoleIds.size === 0) {
    return {
      ok: false,
      code: 'role_binding_required',
      message: `Agent ${agentId} has no enabled role binding`,
    };
  }

  const grantedPermissions = new Set(
    roles
      .filter((role) => enabledRoleIds.has(role.id))
      .flatMap((role) => role.permissions),
  );
  const requiredPermissions = [...new Set(task.permissionScope)];
  const missingPermissions = requiredPermissions.filter(
    (permission) => !grantedPermissions.has(permission),
  );
  if (missingPermissions.length > 0) {
    return {
      ok: false,
      code: 'permission_denied',
      message: `Agent ${agentId} lacks task permissions: ${missingPermissions.join(', ')}`,
      missingPermissions,
    };
  }

  return {
    ok: true,
    grantedPermissions: requiredPermissions,
  };
}
