import test from 'node:test';
import assert from 'node:assert/strict';
import { RateLimiter } from '../src/tms/rateLimiter.ts';

/** a clock that only moves when somebody sleeps */
function rig(limit: number, reserve = 0) {
  let t = 1_000_000;
  const l = new RateLimiter({ limit, reserve, now: () => t, sleep: async (ms) => { await new Promise((r) => setImmediate(r)); t += ms; } });
  const log: Array<[string, number]> = [];
  const go = (name: string, background = false, key = 'k') => l.acquire(key, background).then(() => void log.push([name, t - 1_000_000]));
  return { l, go, log };
}

test('never more than the limit inside any one minute, in order', async () => {
  const { go, log } = rig(3);
  await Promise.all(Array.from({ length: 8 }, (_, i) => go(String(i))));
  assert.deepEqual(log.map((x) => x[0]), ['0', '1', '2', '3', '4', '5', '6', '7']);
  assert.deepEqual(log.map((x) => x[1]), [0, 0, 0, 60_000, 60_000, 60_000, 120_000, 120_000]);
});

test('background calls leave room for a customer who is waiting', async () => {
  const { go, log } = rig(4, 1);
  const sweep = Promise.all([1, 2, 3, 4, 5].map((i) => go(`feed${i}`, true)));
  await go('customer');
  assert.deepEqual(log.at(-1), ['customer', 0]);
  await sweep;
  assert.equal(log.length, 6);
});

test('a customer goes ahead of background calls that queued first', async () => {
  const { go, log } = rig(2, 1);
  await Promise.all([go('a'), go('b'), go('feed', true), go('customer')]);
  assert.ok(log.findIndex((x) => x[0] === 'customer') < log.findIndex((x) => x[0] === 'feed'));
});

test('background work still finishes when the reserve is as big as the limit', async () => {
  const { go, log } = rig(1, 5);
  await Promise.all([go('feed1', true), go('feed2', true)]);
  assert.equal(log.length, 2);
});

test('a 429 stops both lanes until it has passed, and other keys carry on', async () => {
  const { l, go, log } = rig(5);
  l.block('k', 30_000);
  await go('other', false, 'k2');
  assert.deepEqual(log[0], ['other', 0]);
  await Promise.all([go('a'), go('feed', true)]);
  assert.deepEqual(log.slice(1), [['a', 30_000], ['feed', 30_000]]);
});
