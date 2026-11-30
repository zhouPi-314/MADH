import type {
  RoleBinding,
  RoleRecord,
  TaskRecord,
} from '@madh/contracts';
import { describe, expect, it } from 'vitest';

import { authorizeTaskExecution } from './authorization.js';

const roles: RoleRecord[] = [
  {
    id: 'role.developer',
    name: 'Developer',
    description: 'Implements scoped work',
    permissions: ['workspace.read', 'workspace.write', 'process.spawn'],
  },
  {
    id: 'role.reviewer',
    name: 'Reviewer',
    description: 'Reviews without writing',
    permissions: ['workspace.read'],
  },
];

function task(permissionScope: string[]): Pick<TaskRecord, 'permissionScope'> {
  return { permissionScope };
}

describe('task execution authorization', () => {
  it('requires an explicit enabled role binding', () => {
    const bindings: RoleBinding[] = [
      { roleId: 'role.developer', agentId: 'agent.one', enabled: false },
    ];

    expect(
      authorizeTaskExecution(
        task(['workspace.read']),
        'agent.one',
        roles,
        bindings,
      ),
    ).toMatchObject({
      ok: false,
      code: 'role_binding_required',
    });
  });

  it('denies any task permission not granted by enabled roles', () => {
    const bindings: RoleBinding[] = [
      { roleId: 'role.reviewer', agentId: 'agent.one', enabled: true },
    ];

    expect(
      authorizeTaskExecution(
        task(['workspace.read', 'workspace.write']),
        'agent.one',
        roles,
        bindings,
      ),
    ).toEqual({
      ok: false,
      code: 'permission_denied',
      message:
        'Agent agent.one lacks task permissions: workspace.write',
      missingPermissions: ['workspace.write'],
    });
  });

  it('allows a fully granted scope from multiple enabled role bindings', () => {
    const bindings: RoleBinding[] = [
      { roleId: 'role.reviewer', agentId: 'agent.one', enabled: true },
      { roleId: 'role.developer', agentId: 'agent.one', enabled: true },
    ];

    expect(
      authorizeTaskExecution(
        task(['workspace.read', 'process.spawn']),
        'agent.one',
        roles,
        bindings,
      ),
    ).toEqual({
      ok: true,
      grantedPermissions: ['workspace.read', 'process.spawn'],
    });
  });

  it('fails closed when the task has no declared permission scope', () => {
    const bindings: RoleBinding[] = [
      { roleId: 'role.developer', agentId: 'agent.one', enabled: true },
    ];

    expect(
      authorizeTaskExecution(task([]), 'agent.one', roles, bindings),
    ).toMatchObject({
      ok: false,
      code: 'permission_scope_required',
    });
  });
});
