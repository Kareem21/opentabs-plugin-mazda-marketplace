import test from 'node:test';
import assert from 'node:assert/strict';
import { detail } from '../dist/detail.js';

const target = {
  id: '123456',
  marketplace_listing_title: '2014 Mazda3',
  listing_price: { amount: '4500.00' },
  location: { reverse_geocode: { city: 'Germantown', state: 'MD' } },
};
const other = {
  id: '987654',
  marketplace_listing_title: '2017 Corolla',
  description: 'Salvage',
  mileage: 1200,
  vehicle_title_status: 'salvage',
};
const read = (...data) => detail(target.id, data);
test('exact item takes precedence over recommendations and unrelated text', () => {
  const row = read({ items: [other, target] });
  assert.equal(row.status, 'matched');
  assert.equal(row.title, target.marketplace_listing_title);
  assert.equal(row.location, 'Germantown, MD');
  assert.equal(row.price_amount, '4500.00');
  for (const k of ['description', 'title_status', 'mileage', 'is_sold']) assert.equal(row[k], undefined);
});
test('no target returns no inferred data', () => {
  assert.deepEqual(read({ id: target.id, related: other }), {
    id: target.id,
    status: 'unverified',
    source: 'graphql',
  });
});
test('deep split payloads and text escaping', () => {
  let v = { ...target, custom_sub_titles: ['Driven 139,452 miles', 'Clean title'], is_sold: false };
  for (let i = 0; i < 25; i++) v = { nested: [v] };
  const description = 'A "quoted" sentence\nAnother line';
  const row = read(v, { id: target.id, redacted_description: { text: description } });
  assert.equal(row.description, description);
  assert.equal(row.mileage, '139,452');
  assert.equal(row.title_status, 'clean title');
  assert.equal(row.is_sold, false);
});
test('title prefix ID and kilometers', () => {
  const row = read([
    { ...other, id: '1234567' },
    { ...target, vehicle_odometer_data: { value: 230000, unit: 'KILOMETERS' } },
  ]);
  assert.equal(row.title, target.marketplace_listing_title);
  assert.equal(row.mileage, undefined);
});
