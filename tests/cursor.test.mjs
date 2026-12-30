import test from 'node:test';
import assert from 'node:assert/strict';
import { paginate, variables, cursorInput } from '../dist/cursor.js';

const base = { query: 'mazda 6', latitude: 38.8951, longitude: -77.0367, radius_miles: 20, max_pages: 1 };
const page = (ids, next, more = true) => ({
  data: {
    marketplace_search: {
      feed_units: {
        edges: ids.map((id) => ({ node: { listing: { id } } })),
        page_info: { end_cursor: next, has_next_page: more },
      },
    },
  },
});
function mock(t, ...pages) {
  const calls = [];
  globalThis.require = (name) =>
    name === 'CurrentUserInitialData'
      ? { USER_ID: '1' }
      : name.endsWith('RelayOperation')
        ? '1234567890'
        : { token: 'mock' };
  t.after(() => {
    delete globalThis.require;
  });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const body = new URLSearchParams(init.body);
    calls.push([url, body.get('fb_api_req_friendly_name'), JSON.parse(body.get('variables')).cursor]);
    const item = pages.shift();
    return item instanceof Response ? item : Response.json(item);
  });
  return calls;
}
test('reference request uses cents, km, inclusive UTC day IDs and sort', () => {
  const v = variables(
    { ...base, min_price: 1520.15, max_price: 7000, last_n_days: 2, sort_by: 'PRICE_ASCEND' },
    100,
    null,
  );
  const b = v.params.browse_request_params;
  assert.equal(b.filter_radius_km, 32);
  assert.equal(b.filter_price_lower_bound, 152015);
  assert.equal(b.filter_price_upper_bound, 700000);
  assert.equal(b.commerce_search_and_rp_ctime_days, '100;99;98');
  assert.equal(b.commerce_search_sort_by, 'PRICE_ASCEND');
  assert.throws(() => cursorInput.parse({ ...base, latitude: 92 }));
  assert.throws(() => variables({ ...base, min_price: 10, max_price: 1 }, 100, null));
});
test('page boundary resumes, rejects changed filters and drops duplicate IDs', async (t) => {
  const calls = mock(t, page(['1', '1'], 'abc'), page(['1', '2'], null, false));
  const first = await paginate(base);
  assert.equal(first.duplicates, 1);
  assert.equal(first.reason, 'page_limit');
  await assert.rejects(paginate({ ...base, latitude: 2, resume: first.resume }), /identical/);
  const second = await paginate({ ...base, resume: first.resume });
  assert.equal(second.done, true);
  assert.equal(second.duplicates, 1);
  assert.deepEqual(
    second.listings.map((x) => x.id),
    ['2'],
  );
  assert.deepEqual(
    calls,
    [null, 'abc'].map((c) => ['/api/graphql/', 'CometMarketplaceSearchContentPaginationQuery', c]),
  );
});
for (const [reason, response] of [
  ['cursor_loop', page(['2'], 'abc')],
  ['missing_cursor', page(['3'], null)],
  ['missing_feed', { data: {} }],
  ['error', new Response('', { status: 429 })],
  ['error', { ...page([], null, false), errors: [{ code: 42 }] }],
]) {
  test('stops without reporting completion on ' + reason, async (t) => {
    mock(t, page(['1'], 'abc'), response);
    const r = await paginate({ ...base, max_pages: 3 });
    assert.equal(r.reason, reason);
    assert.equal(r.requests, 2);
    assert.equal(r.done, false);
    assert.equal(r.listings[0].id, '1');
  });
}
test('a warning and an empty page with a fresh cursor can precede real results', async (t) => {
  mock(t, { ...page([], 'a'), errors: [{ severity: 'WARNING' }] }, page(['2'], null, false));
  const r = await paginate({ ...base, max_pages: 2 });
  assert.equal(r.done, true);
  assert.equal(r.listings[0].id, '2');
});
test('advancing empty pages can continue across a resume', async (t) => {
  mock(t, page([], 'a'), page([], 'b'));
  const first = await paginate(base);
  const second = await paginate({ ...base, resume: first.resume });
  assert.equal(second.reason, 'page_limit');
  assert.equal(second.done, false);
});
test('one location lookup, no postfilter, exact cumulative limit', async (t) => {
  const addr = {
    node: { single_line_address: 'Germantown, Maryland', location: { latitude: 39, longitude: -77 } },
  };
  const calls = mock(
    t,
    { data: { city_street_search: { street_results: { edges: [addr] } } } },
    page(['1'], 'abc'),
    page(['1', '2', '3'], null, false),
  );
  const args = { query: 'desk', location: 'Germantown, MD', radius_miles: 10, max_pages: 1, limit: 2 };
  const first = await paginate(args);
  const last = await paginate({ ...args, resume: first.resume });
  assert.equal(calls.length, 3);
  assert.equal(calls[0][1], 'MarketplaceSearchAddressDataSourceQuery');
  assert.deepEqual(
    last.listings.map((x) => x.id),
    ['2'],
  );
  assert.equal(last.total, 2);
  assert.equal(last.reason, 'limit');
  assert.equal(last.duplicates, 1);
});
test('never silently fall back to a default location', async (t) => {
  const calls = mock(t, { data: { city_street_search: { street_results: { edges: [] } } } });
  await assert.rejects(paginate({ query: 'desk', radius_miles: 10 }));
  await assert.rejects(paginate({ ...base, location: 'Denver' }));
  await assert.rejects(paginate({ query: 'desk', location: 'ambiguous', radius_miles: 10 }), /No unique/);
  assert.equal(calls.length, 1);
});
