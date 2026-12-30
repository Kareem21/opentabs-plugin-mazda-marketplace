type Detail = {
  id: string;
  title?: string;
  price?: string;
  price_amount?: string;
  mileage?: string;
  location?: string;
  description?: string;
  seller_name?: string;
  title_status?: string;
  is_sold?: boolean;
  status: 'matched' | 'unverified';
  source: 'graphql';
};
type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' ? (v as Obj) : {});
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const label = (v: unknown) => str(v) || str(obj(v).text);
export function detail(id: string, values: Iterable<unknown>): Detail {
  const out: Detail = { id, status: 'unverified', source: 'graphql' };
  function visit(v: unknown, depth: number) {
    if (!v || typeof v !== 'object' || depth > 55) return;
    const l = obj(v);
    if (
      str(l.id) === id &&
      ('listing_price' in l ||
        'marketplace_listing_title' in l ||
        'redacted_description' in l ||
        'vehicle_odometer_data' in l ||
        /Marketplace.*Listing/.test(str(l.__typename)))
    ) {
      const price = obj(l.listing_price),
        geo = obj(obj(l.location).reverse_geocode);
      const put = (k: Exclude<keyof Detail, 'id' | 'source' | 'status' | 'is_sold'>, value: string) => {
        if (value && !out[k]) out[k] = value;
      };
      put('title', str(l.marketplace_listing_title) || str(l.title));
      put('price', str(price.formatted_amount));
      put('price_amount', str(price.amount) || str(l.price_amount));
      put('location', [str(geo.city), str(geo.state)].filter(Boolean).join(', '));
      put('seller_name', str(obj(l.marketplace_listing_seller).name));
      put(
        'description',
        label(l.redacted_description) || label(l.description) || label(l.listing_description),
      );
      if (typeof l.is_sold === 'boolean') out.is_sold = l.is_sold;
      const attrs = JSON.stringify([
        l.custom_sub_titles_with_rendering_flags,
        l.custom_sub_titles,
        l.attribute_data,
        l.attribute_groups,
        l.marketplace_listing_attributes,
        l.vehicle_odometer_data,
        l.vehicle_data,
        l.vehicle_features,
      ]);
      const odo = obj(l.vehicle_odometer_data);
      const miles =
        attrs.match(/(?:Driven\s+)?([\d,]+)\s*(?:miles|mi\b)/i)?.[1] ||
        (/^miles?$/i.test(str(odo.unit)) ? str(odo.value) : '') ||
        str(l.mileage);
      if (miles && /^\d[\d,]*$/.test(miles)) put('mileage', miles);
      const status =
        str(l.vehicle_title_status) ||
        str(l.title_status) ||
        attrs.match(/\b(rebuilt|salvage|clean title)\b/i)?.[1];
      if (status) put('title_status', status.toLowerCase());
    }
    for (const child of Object.values(l)) visit(child, depth + 1);
  }
  for (const v of values) visit(v, 0);
  if (out.title) out.status = 'matched';
  return out;
}
