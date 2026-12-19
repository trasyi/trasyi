import { expect, test } from 'bun:test';
import { runParity } from './run.ts';

test('parity harness: all field comparisons and privacy assertions pass', async () => {
  const { checks, failed } = await runParity();
  const failures = checks.filter((c) => !c.ok).map((c) => c.name);
  expect(failures).toEqual([]);
  expect(failed).toBe(0);
  expect(checks.length).toBeGreaterThan(15);
});
