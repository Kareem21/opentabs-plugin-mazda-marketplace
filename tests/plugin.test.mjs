import test from 'node:test';
import assert from 'node:assert/strict';
import plugin from '../dist/index.js';

const call = async (name, params) => {
  const t = plugin.tools.find((t) => t.name === 'marketplace_' + name);
  return t.output.parse(await t.handle(t.input.parse(params)));
};
test('invalid IDs are rejected before any request', async () => {
  await assert.rejects(call('item', { id: '123456/../anything' }));
  await assert.rejects(call('batch', { ids: Array(11).fill('123456') }));
});
function mock(t, states) {
  const calls = [];
  globalThis.require = (k) =>
    k === 'CurrentUserInitialData'
      ? { USER_ID: '1' }
      : k.endsWith('RelayOperation')
        ? '123456789012'
        : { token: 'mock' };
  t.after(() => {
    delete globalThis.require;
  });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, '/api/graphql/');
    const body = new URLSearchParams(init.body);
    const op = body.get('fb_api_req_friendly_name');
    calls.push(op);
    if (op.endsWith('Mutation')) {
      assert.equal(JSON.parse(body.get('variables')).input.story_id, '456');
      return Response.json({ data: { ok: true } });
    }
    const target = { id: '123456', story: { id: '456', save_info: { viewer_save_state: states.shift() } } };
    return Response.json({ data: { viewer: { marketplace_product_details_page: { target } } } });
  });
  return calls;
}
for (const [tool, states, expected] of [
  ['save', ['NOT_SAVED', 'SAVED'], 'saved'],
  ['unsave', ['SAVED', 'NOT_SAVED'], 'unsaved'],
  ['save', ['NOT_SAVED', 'NOT_SAVED'], 'unconfirmed'],
  ['save', ['SAVED'], 'already_saved'],
  ['unsave', ['NOT_SAVED'], 'already_unsaved'],
]) {
  test('mock bookmark ' + expected, async (t) => {
    const n = states.length === 1 ? 1 : 3;
    const calls = mock(t, states);
    assert.equal((await call(tool, { id: '123456' })).status, expected);
    assert.equal(calls.length, n);
  });
}
test('unknown save state prevents mutation', async (t) => {
  const calls = mock(t, []);
  await assert.rejects(call('save', { id: '123456' }), /Cannot verify/);
  assert.equal(calls.length, 1);
});
