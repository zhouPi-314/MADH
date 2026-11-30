import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  setProcessTreePaused,
  terminateProcessTree,
} from './windows-process-control.js';

const children = new Set<ReturnType<typeof spawn>>();

afterEach(() => {
  for (const child of children) {
    child.kill('SIGKILL');
  }
  children.clear();
});

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 2_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error('condition was not observed before timeout');
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('Windows process tree control', () => {
  it.skipIf(process.platform !== 'win32')(
    'stops observable work while paused and resumes the same process',
    async () => {
      const child = spawn(
        process.execPath,
        [
          '-e',
          "setInterval(() => process.stdout.write('tick\\n'), 25)",
        ],
        {
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        },
      );
      children.add(child);
      let ticks = 0;
      child.stdout.on('data', (chunk: Buffer) => {
        ticks += chunk.toString('utf8').split('tick').length - 1;
      });

      await waitFor(() => ticks >= 2);
      await setProcessTreePaused(child.pid as number, true);
      await new Promise((resolve) => setTimeout(resolve, 100));
      const pausedTicks = ticks;
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(ticks).toBe(pausedTicks);

      await setProcessTreePaused(child.pid as number, false);
      await waitFor(() => ticks > pausedTicks);
      expect(child.exitCode).toBeNull();
    },
  );

  it.skipIf(process.platform !== 'win32')(
    'terminates the root process and descendants',
    async () => {
      const directory = await mkdtemp(path.join(tmpdir(), 'madh-tree-stop-'));
      const pidFile = path.join(directory, 'grandchild.pid');
      const child = spawn(
        process.execPath,
        [
          '-e',
          [
            "const {spawn}=require('node:child_process')",
            "const fs=require('node:fs')",
            "const grandchild=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true})",
            "fs.writeFileSync(process.argv[1],String(grandchild.pid))",
            'setInterval(()=>{},1000)',
          ].join(';'),
          pidFile,
        ],
        {
          stdio: 'ignore',
          windowsHide: true,
        },
      );
      children.add(child);
      try {
        await waitFor(() => {
          return existsSync(pidFile);
        });
        const grandchildPid = Number(await readFile(pidFile, 'utf8'));

        await terminateProcessTree(child.pid as number);
        await new Promise((resolve) => setTimeout(resolve, 150));

        expect(child.exitCode).not.toBeNull();
        expect(() => process.kill(grandchildPid, 0)).toThrow();
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  );
});
