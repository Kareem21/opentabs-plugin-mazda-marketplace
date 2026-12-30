import { z } from 'zod';
import { fbRequire, graphql } from './fb-api.js';

export const coordinates = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});
type Point = z.infer<typeof coordinates>;
type Address = { single_line_address?: string; location?: Point };
type SearchResult = { city_street_search?: { street_results?: { edges?: { node?: Address }[] } } };
const normalize = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s.,]+/g, '');

export async function resolveCity(location: string): Promise<Point> {
  const query = expandState(location);
  // Load the Relay operation definition without opening the dialog.
  const dialog = fbRequire<{ root: { load: () => Promise<unknown> } }>(
    'MarketplaceBuyLocationDialog.entrypoint',
  );
  if (dialog?.root?.load) await dialog.root.load();
  const result = await graphql<SearchResult>(
    'MarketplaceSearchAddressDataSourceQuery',
    {
      params: {
        caller: 'MARKETPLACE',
        country_filter: null,
        integration_strategy: 'STRING_MATCH',
        page_category: ['CITY', 'SUBCITY', 'NEIGHBORHOOD', 'POSTAL_CODE'],
        query,
        radius: null,
        search_type: 'PLACE_TYPEAHEAD',
      },
    },
    AbortSignal.timeout(5500),
  );
  const options = new Map<string, Point>();
  const labels = new Set<string>();
  for (const part of result) {
    for (const edge of part.city_street_search?.street_results?.edges ?? []) {
      const label = edge.node?.single_line_address;
      const point = coordinates.safeParse(edge.node?.location);
      if (!label || !point.success) continue;
      labels.add(label);
      if (normalize(query) === normalize(expandState(label)))
        options.set(JSON.stringify(point.data), point.data);
    }
  }
  const match = options.values().next().value;
  if (options.size === 1 && match) return match;
  throw Error(
    'No unique city match. Supply coordinates or a more specific label. Suggestions: ' +
      [...labels].slice(0, 5).join(' / '),
  );
}

// Marketplace can return no suggestions for abbreviated US state names.
const states: Record<string, string> = {
  AL: 'Alabama',
  AK: 'Alaska',
  AZ: 'Arizona',
  AR: 'Arkansas',
  CA: 'California',
  CO: 'Colorado',
  CT: 'Connecticut',
  DE: 'Delaware',
  FL: 'Florida',
  GA: 'Georgia',
  HI: 'Hawaii',
  ID: 'Idaho',
  IL: 'Illinois',
  IN: 'Indiana',
  IA: 'Iowa',
  KS: 'Kansas',
  KY: 'Kentucky',
  LA: 'Louisiana',
  ME: 'Maine',
  MD: 'Maryland',
  MA: 'Massachusetts',
  MI: 'Michigan',
  MN: 'Minnesota',
  MS: 'Mississippi',
  MO: 'Missouri',
  MT: 'Montana',
  NE: 'Nebraska',
  NV: 'Nevada',
  NH: 'New Hampshire',
  NJ: 'New Jersey',
  NM: 'New Mexico',
  NY: 'New York',
  NC: 'North Carolina',
  ND: 'North Dakota',
  OH: 'Ohio',
  OK: 'Oklahoma',
  OR: 'Oregon',
  PA: 'Pennsylvania',
  RI: 'Rhode Island',
  SC: 'South Carolina',
  SD: 'South Dakota',
  TN: 'Tennessee',
  TX: 'Texas',
  UT: 'Utah',
  VT: 'Vermont',
  VA: 'Virginia',
  WA: 'Washington',
  WV: 'West Virginia',
  WI: 'Wisconsin',
  WY: 'Wyoming',
};
function expandState(location: string) {
  return location.replace(/,\s*([a-z]{2})$/i, (full, abbr) =>
    states[abbr.toUpperCase()] ? ', ' + states[abbr.toUpperCase()] : full,
  );
}
