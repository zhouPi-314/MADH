import { describe, expect, it } from 'vitest';

import { createCancellationCoordinator } from './cancellation.js';

describe('CancellationCoordinator', () => {
  it('reports unavailable when no executor is registered', async () => {
    const coordinator = createCancellationCoordinator();

    await expect(
      coordinator.cancel('task.one', 'User cancelled'),
    ).resolves.toMatchObject({
      acknowledged: false,
      status: 'unavailable',
    });
  });

  it('reports acknowledgement from the registered executor', async () => {
    const coordinator = createCancellationCoordinator();
    coordinator.register('task.one', {
      async cancel(taskId, reason) {
        return {
          acknowledged: taskId === 'task.one' && reason === 'Stop',
          detail: 'Executor terminated the task process tree.',
        };
      },
    });

    await expect(coordinator.cancel('task.one', 'Stop')).resolves.toEqual({
      acknowledged: true,
      status: 'acknowledged',
      detail: 'Executor terminated the task process tree.',
    });
  });

  it('turns an executor timeout into an explicit unconfirmed result', async () => {
    const coordinator = createCancellationCoordinator();
    coordinator.register('task.slow', {
      cancel: () => new Promise(() => undefined),
    });

    await expect(
      coordinator.cancel('task.slow', 'Stop', 20),
    ).resolves.toMatchObject({
      acknowledged: false,
      status: 'unconfirmed',
    });
  });

  it('forgets an unregistered executor', async () => {
    const coordinator = createCancellationCoordinator();
    coordinator.register('task.one', {
      cancel: async () => ({ acknowledged: true, detail: 'Stopped' }),
    });
    coordinator.unregister('task.one');

    await expect(coordinator.cancel('task.one', 'Stop')).resolves.toMatchObject({
      acknowledged: false,
      status: 'unavailable',
    });
  });

  it('cancels every active executor during service shutdown', async () => {
    const coordinator = createCancellationCoordinator();
    for (const taskId of ['task.one', 'task.two']) {
      coordinator.register(taskId, {
        cancel: async () => ({
          acknowledged: true,
          detail: `${taskId} stopped`,
        }),
      });
    }

    await expect(
      coordinator.cancelAll('MADH service shutdown'),
    ).resolves.toEqual([
      {
        acknowledged: true,
        status: 'acknowledged',
        detail: 'task.one stopped',
      },
      {
        acknowledged: true,
        status: 'acknowledged',
        detail: 'task.two stopped',
      },
    ]);
  });
});
