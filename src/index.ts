import { cursorInput, cursorMeta, paginate } from './cursor.js';
import { readItem, setSaved } from './item.js';
import { batch } from './scan.js';
import {
  defineTool,
  getCurrentUrl,
  querySelectorAll,
  ToolError,
  sleep,
  OpenTabsPlugin,
  type ToolDefinition,
} from '@opentabs-dev/plugin-sdk';
import { z } from 'zod';

import { graphql, withProviders, isAuthenticated, waitForAuth } from './fb-api.js';

// ---------------------------------------------------------------------------
// Schemas / mapping (Facebook Marketplace Relay shapes)
// ---------------------------------------------------------------------------

const listingSchema = z.object({
  id: z.string(),
  title: z.string(),
  price: z.string(),
  price_amount: z.string(),
  location: z.string(),
  seller_name: z.string(),
  image_url: z.string(),
  is_sold: z.boolean(),
});

const marketplaceSearch = defineTool({
  name: 'marketplace_search',
  displayName: 'Marketplace search',
  description:
    'One Marketplace query. Set location or latitude and longitude, plus radius_miles. Omit limit for all results. Repeat with the same inputs and resume on budget or page_limit. Do not change the query or filter locations.',
  summary: 'Search Marketplace with native pagination',
  icon: 'search',
  group: 'Marketplace',
  input: cursorInput,
  output: z.object({ listings: z.array(listingSchema), ...cursorMeta }),
  handle: paginate,
});

const itemId = z.string().regex(/^\d{5,25}$/);
const detailSchema = z.object({
  id: itemId,
  title: z.string().optional(),
  price: z.string().optional(),
  price_amount: z.string().optional(),
  mileage: z.string().optional(),
  location: z.string().optional(),
  description: z.string().optional(),
  seller_name: z.string().optional(),
  title_status: z.string().optional(),
  is_sold: z.boolean().optional(),
  status: z.enum(['matched', 'unverified']),
  source: z.literal('graphql'),
});
const marketplaceItem = defineTool({
  name: 'marketplace_item',
  displayName: 'Marketplace Item Detail',
  description:
    'Read only data matching the requested listing ID, without navigating. Unverified means missing data, not sold.',
  summary: 'Fetch listing detail',
  icon: 'file-text',
  group: 'Marketplace',
  input: z.object({ id: itemId }),
  output: detailSchema,
  handle: async ({ id }) => readItem(id),
});
const marketplaceBatch = defineTool({
  name: 'marketplace_batch',
  displayName: 'Marketplace listing batch',
  description:
    'Read up to ten listing IDs in order. Deduplicates IDs. Resume with remaining IDs when the time budget is reached. Stop on errors.',
  summary: 'Read multiple listings',
  icon: 'file-text',
  group: 'Marketplace',
  input: z.object({ ids: z.array(itemId).min(1).max(10) }),
  output: z.object({
    items: z.array(detailSchema),
    remaining: z.array(itemId),
    error: z.string().optional(),
  }),
  handle: async ({ ids }) => batch(ids, readItem, () => sleep(350)),
});

const savedSchema = z.object({
  id: z.string(),
  title: z.string(),
  url: z.string(),
  price: z.string().optional(),
});

const marketplaceSavedList = defineTool({
  name: 'marketplace_saved_list',
  displayName: 'Saved Marketplace Listings',
  description:
    'Read the saved Marketplace listings from the open saved page (facebook.com/marketplace/you/saved) via DOM. ' +
    'Scroll the page first if you need more than the initially rendered rows. Returns id, title, url, price per row.',
  summary: 'List saved listings',
  icon: 'bookmark',
  group: 'Saved',
  input: z.object({}),
  output: z.object({ items: z.array(savedSchema), count: z.number().int() }),
  handle: async () => {
    const url = getCurrentUrl();
    if (!url.includes('/marketplace/you/saved')) {
      throw ToolError.validation('Open facebook.com/marketplace/you/saved in the tab first, then retry.');
    }
    const anchors = querySelectorAll('a[href*="/marketplace/item/"]') as HTMLAnchorElement[];
    const seen = new Set<string>();
    const items = [];
    for (const a of anchors) {
      const m = (a.getAttribute('href') || '').match(/item\/(\d+)/);
      if (!m) continue;
      if (seen.has(m[1] ?? '')) continue;
      seen.add(m[1] ?? '');
      const txt = (a.innerText || '').trim().replace(/\n+/g, ' | ');
      const price = (txt.match(/\$[\d,]+/) || [])[0];
      items.push({
        id: m[1] ?? '',
        title: txt.slice(0, 120),
        url: `https://www.facebook.com/marketplace/item/${m[1]}/`,
        price,
      });
    }
    return { items, count: items.length };
  },
});

function bookmark(save: boolean) {
  return defineTool({
    name: save ? 'marketplace_save' : 'marketplace_unsave',
    displayName: save ? 'Save Listing' : 'Unsave Listing',
    description:
      'Change the bookmark only on explicit request. Verify state first and after the operation. Never retry an unconfirmed write automatically.',
    summary: save ? 'Save a listing' : 'Unsave a listing',
    icon: save ? 'bookmark-plus' : 'bookmark-minus',
    group: 'Saved',
    input: z.object({ id: itemId }),
    output: z.object({ status: z.string(), item_id: itemId }),
    handle: async ({ id }) => setSaved(id, save),
  });
}

const marketplaceCurrentLocation = defineTool({
  name: 'marketplace_current_location',
  displayName: 'Current Marketplace Location',
  description:
    'Read the Facebook account Marketplace location. Search requests use their own radius and center.',
  summary: 'Read current location',
  icon: 'locate',
  group: 'Marketplace',
  input: z.object({}),
  output: z.object({ location: z.string() }),
  handle: async () => {
    const name = 'CometMarketplaceLeftRailNavigationContainerQuery';
    const vars = withProviders(name, { category_ranking_enabled: false, buyLocation: null });
    type Data = { viewer?: { marketplace_feed_stories?: { buy_location?: { display_name?: string } } } };
    const data = await graphql<Data>(name, vars, AbortSignal.timeout(8000));
    const location = data[0]?.viewer?.marketplace_feed_stories?.buy_location?.display_name;
    if (!location) throw ToolError.internal('Marketplace did not return a location');
    return { location };
  },
});

class FacebookMarketplace extends OpenTabsPlugin {
  readonly name = 'mazda-marketplace';
  readonly description =
    'Reusable Facebook Marketplace scraper: search, item detail, saved list, save/unsave, location read';
  override readonly displayName = 'Facebook Marketplace';
  readonly urlPatterns = ['*://*.facebook.com/*'];
  override readonly homepage = 'https://www.facebook.com/marketplace';
  readonly tools: ToolDefinition[] = [
    marketplaceSearch,
    marketplaceItem,
    marketplaceBatch,
    marketplaceSavedList,
    bookmark(true),
    bookmark(false),
    marketplaceCurrentLocation,
  ];
  async isReady(): Promise<boolean> {
    if (isAuthenticated()) return true;
    return waitForAuth();
  }
}

export default new FacebookMarketplace();
