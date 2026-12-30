import { coordinates, resolveCity } from './location.js';
import { z } from 'zod';
import { graphql } from './fb-api.js';
import { mapListing, type RawListing, type Listing } from './paginate.js';

const checkpoint = z.object({
  center: coordinates,
  search: z.string(),
  day: z.number().int().nonnegative(),
  cursors: z.array(z.string().min(1)).max(500),
  ids: z.array(z.string()).max(20000),
});
export const cursorInput = z.object({
  query: z.string().trim().min(1).max(150),
  latitude: coordinates.shape.latitude.optional(),
  longitude: coordinates.shape.longitude.optional(),
  location: z.string().trim().min(1).max(150).optional(),
  limit: z.union([z.literal('all'), z.number().int().positive().max(20000)]).optional(),
  category_id: z.string().regex(/^\d+$/).optional(),
  radius_miles: z.number().positive().max(497),
  min_price: z.number().nonnegative().max(2147483647).optional(),
  max_price: z.number().nonnegative().max(2147483647).optional(),
  last_n_days: z.number().int().positive().max(365).optional(),
  sort_by: z.enum(['PRICE_DESCEND', 'PRICE_ASCEND', 'CREATION_TIME_DESCEND', 'DISTANCE_ASCEND']).optional(),
  item_condition: z.enum(['new', 'used_like_new', 'used_good', 'used_fair']).optional(),
  available: z.boolean().optional(),
  max_pages: z.number().int().min(1).max(20).optional(),
  resume: checkpoint.optional(),
});
export const cursorMeta = {
  center: coordinates,
  total: z.number(),
  requests: z.number(),
  duplicates: z.number(),
  done: z.boolean(),
  reason: z.string(),
  resume: checkpoint.optional(),
  error: z.string().optional(),
};
type Search = z.infer<typeof cursorInput>;
type Feed = {
  edges?: { node?: { listing?: RawListing } }[];
  page_info?: { has_next_page?: boolean; end_cursor?: string | null };
};
type Payload = { marketplace_search?: { feed_units?: Feed } };

export function variables(p: Search, day: number, cursor: string | null) {
  if ((p.min_price ?? 0) > (p.max_price ?? 2147483647)) throw Error('Invalid price interval');
  const days = p.last_n_days ? Array.from({ length: p.last_n_days + 1 }, (_, i) => day - i).join(';') : null;
  return {
    count: 24,
    cursor,
    scale: 1,
    params: {
      bqf: { callsite: 'COMMERCE_MKTPLACE_WWW', query: p.query },
      browse_request_params: {
        commerce_enable_local_pickup: true,
        commerce_enable_shipping: true,
        commerce_search_and_rp_available: p.available ?? true,
        commerce_search_and_rp_category_id: p.category_id ? [p.category_id] : [],
        commerce_search_and_rp_condition: p.item_condition ?? null,
        commerce_search_and_rp_ctime_days: days,
        filter_location_latitude: p.latitude,
        filter_location_longitude: p.longitude,
        filter_price_lower_bound: Math.round((p.min_price ?? 0) * 100),
        filter_price_upper_bound: Math.round((p.max_price ?? 2147483647) * 100),
        filter_radius_km: Math.max(1, Math.round(p.radius_miles * 1.609344)),
        ...(p.sort_by ? { commerce_search_sort_by: p.sort_by } : {}),
      },
      custom_request_params: {
        browse_context: null,
        contextual_filters: [],
        referral_code: null,
        referral_ui_component: null,
        saved_search_strid: null,
        search_vertical: 'C2C',
        seo_url: null,
        serp_landing_settings: { virtual_category_id: '' },
        surface: 'SEARCH',
        virtual_contextual_filters: [],
      },
    },
  };
}

export async function paginate(p: Search) {
  const deadline = Date.now() + 19000;
  const day = p.resume?.day ?? Math.floor(Date.now() / 86400000);
  const hasCoords = p.latitude !== undefined || p.longitude !== undefined;
  if (Boolean(p.location) === hasCoords) throw Error('Specify a location or a coordinate pair');
  const center = p.location ? (p.resume?.center ?? (await resolveCity(p.location))) : coordinates.parse(p);
  const resolved = { ...p, ...center };
  const limit = typeof p.limit === 'number' ? p.limit : Infinity;
  const search = JSON.stringify([p.location, p.limit ?? 'all', variables(resolved, day, null)]);
  if (p.resume && search !== p.resume.search) throw Error('Resume requires identical search filters');
  const cursors = [...(p.resume?.cursors ?? [])];
  const ids = new Set(p.resume?.ids);
  const listings: Listing[] = [];

  let requests = 0,
    duplicates = 0;
  function stop(reason: string, resumable = false, error?: string) {
    return {
      center,
      total: ids.size,
      listings,
      requests,
      duplicates,
      reason,
      done: reason === 'end' || reason === 'limit',
      ...(resumable ? { resume: { center, search, day, cursors, ids: [...ids] } } : {}),
      ...(error ? { error } : {}),
    };
  }
  while (requests < (p.max_pages ?? 8)) {
    if (Date.now() + 3500 > deadline) return stop('budget', true);
    const signal = AbortSignal.timeout(Math.min(7000, deadline - Date.now()));
    let pages: Payload[];
    try {
      requests++;
      pages = await graphql<Payload>(
        'CometMarketplaceSearchContentPaginationQuery',
        variables(resolved, day, cursors.at(-1) ?? null),
        signal,
      );
    } catch (e) {
      return stop(
        'error',
        true,
        signal.aborted ? 'Request timed out' : e instanceof Error ? e.message : 'Search failed',
      );
    }
    const feeds = pages.flatMap((page) => page.marketplace_search?.feed_units ?? []);
    if (!feeds.some((f) => Array.isArray(f.edges))) return stop('missing_feed', true);

    for (const feed of feeds) {
      for (const edge of feed.edges ?? []) {
        const row = edge?.node?.listing;
        if (!row?.id) continue;
        if (ids.has(row.id)) {
          duplicates++;
          continue;
        }
        ids.add(row.id);
        listings.push(mapListing(row));
        if (ids.size >= limit) return stop('limit');
      }
    }
    const info = feeds.filter((f) => f.page_info).at(-1)?.page_info;
    if (info?.has_next_page === false) return stop('end');
    const next = info?.end_cursor;
    if (info?.has_next_page !== true || !next) return stop('missing_cursor');
    if (cursors.includes(next)) return stop('cursor_loop');
    // A page can contain only recommendations or no organic rows.
    // Follow advancing cursors until Facebook ends the connection.
    if (cursors.length >= 499 || ids.size > 20000) return stop('safety_limit');
    cursors.push(next);
    if (requests < (p.max_pages ?? 8)) await new Promise((resolve) => setTimeout(resolve, 350));
  }
  return stop('page_limit', true);
}
