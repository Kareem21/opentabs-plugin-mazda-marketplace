import { batch } from '../dist/scan.js';
import test from 'node:test';
import assert from 'node:assert/strict';
test('batch stops on error and leaves a resumable queue', async () => {
  const calls = [];
  const result = await batch(
    ['a', 'a', 'b', 'c'],
    async (id) => {
      calls.push(id);
      if (id === 'b') throw Error('429');
      return id;
    },
    async () => {},
  );
  assert.deepEqual(calls, ['a', 'b']);
  assert.deepEqual(result, { items: ['a'], remaining: ['b', 'c'], error: '429' });
});
test('a short time budget preserves completed results and unstarted IDs', async () => {
  const result = await batch(
    ['a', 'b', 'c'],
    async (id) => id,
    async () => {},
    4000,
  );
  assert.deepEqual(result, { items: ['a'], remaining: ['b', 'c'] });
});
test('interrupted reads stay in the queue', async () => {
  const keepAlive = setTimeout(() => {}, 500);
  try {
    const result = await batch(
      ['a', 'b'],
      async (id, signal) =>
        new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
      async () => {},
      15,
    );
    assert.deepEqual(result.remaining, ['a', 'b']);
    assert.equal(result.error, 'Batch time limit reached');
  } finally {
    clearTimeout(keepAlive);
  }
});
