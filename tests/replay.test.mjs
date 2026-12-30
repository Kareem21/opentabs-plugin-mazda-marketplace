import test from 'node:test';
import assert from 'node:assert/strict';
import plugin from '../dist/index.js';
const records = Array.from({ length: 100 }, (_, i) => ({
  id: String(100000 + i),
  title: `2014 Mazda3 Sedan ${i}`,
  location: 'Washington, DC',
  price_amount: String(3000 + i),
  is_sold: false,
}));
const listing = ({ id, title, location, price_amount, is_sold }) => {
  const [city, state] = location.split(', ');
  return {
    id,
    marketplace_listing_title: title,
    location: { reverse_geocode: { city, state } },
    listing_price: { amount: price_amount },
    is_sold,
  };
};
test('100 synthetic search records in simulated item pages with mismatched recommendations', async (t) => {
  const tool = plugin.tools.find((t) => t.name === 'marketplace_item');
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
    const id = JSON.parse(new URLSearchParams(init.body).get('variables')).targetId;
    const i = records.findIndex((x) => x.id === id);
    const data = {
      related: { ...listing(records[(i + 1) % records.length]), mileage: '999999', title_status: 'salvage' },
      target: listing(records[i]),
    };
    return Response.json({ data });
  });
  assert.equal(new Set(records.map((x) => x.id)).size, 100);
  for (const record of records) {
    const result = tool.output.parse(await tool.handle(tool.input.parse({ id: record.id })));
    assert.equal(result.status, 'matched');
    for (const field of ['id', 'title', 'location', 'price_amount'])
      assert.equal(result[field], record[field].trim());
    assert.equal(result.title_status, undefined);
    assert.equal(result.mileage, undefined);
  }
});
