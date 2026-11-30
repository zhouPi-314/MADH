import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const requiredKeys = [
  'timestamp',
  'startupMs',
  'idleRssMb',
  'idleCpuPercent',
  'healthLatencyMs',
  'eventLatencyMs',
  'dbBytes',
];

test(
  'S1 measurement script emits complete real-sample records',
  { timeout: 60_000 },
  () => {
    const result = spawnSync(
      process.execPath,
      ['scripts/measure-s1.mjs', '--rounds', '1', '--json-only'],
      {
        cwd: new URL('../..', import.meta.url),
        encoding: 'utf8',
        timeout: 50_000,
      },
    );

    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout.trim());
    assert.ok(Array.isArray(output.samples));
    assert.ok(output.samples.length >= 1);

    for (const sample of output.samples) {
      for (const key of requiredKeys) {
        assert.ok(Object.hasOwn(sample, key), `missing sample key ${key}`);
      }
      assert.equal(typeof sample.startupMs, 'number');
      assert.equal(typeof sample.idleRssMb, 'number');
      assert.equal(typeof sample.idleCpuPercent, 'number');
      assert.equal(typeof sample.healthLatencyMs, 'number');
      assert.equal(typeof sample.eventLatencyMs, 'number');
      assert.equal(typeof sample.dbBytes, 'number');
    }
  },
);
