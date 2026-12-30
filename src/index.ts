import {detail, payloads, type Detail} from './detail.js';
import {batch, matches} from './scan.js';
import {
  defineTool,
  fetchFromPage,
  getCurrentUrl,
  querySelectorAll,
  waitForSelector,
  ToolError,
  waitUntil,
  sleep,
  OpenTabsPlugin,
  type ToolDefinition,
} from '@opentabs-dev/plugin-sdk';
import { z } from 'zod';
import { findListingQuery, type ListingQuery } from './relay.js';
import { graphql, isAuthenticated, waitForAuth } from './fb-api.js';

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

interface RawListing {
  id?: string;
  marketplace_listing_title?: string;
  listing_price?: { formatted_amount?: string; amount?: string };
  location?: { reverse_geocode?: { city?: string; state?: string } };
  marketplace_listing_seller?: { name?: string };
  primary_listing_photo?: { image?: { uri?: string } };
  is_sold?: boolean;
}

const mapListing = (l: RawListing) => {
  const geo = l.location?.reverse_geocode;
  return {
    id: l.id ?? '',
    title: l.marketplace_listing_title ?? '',
    price: l.listing_price?.formatted_amount ?? '',
    price_amount: l.listing_price?.amount ?? '',
    location: [geo?.city, geo?.state].filter(Boolean).join(', '),
    seller_name: l.marketplace_listing_seller?.name ?? '',
    image_url: l.primary_listing_photo?.image?.uri ?? '',
    is_sold: l.is_sold ?? false,
  };
};

const extractScripts = (html: string): string[] => {
  const out: string[] = [];
  for (const m of html.matchAll(/<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/g)) {
    out.push(m[1] ?? '');
  }
  return out;
};

const marketplaceSearch = defineTool({
  name: 'marketplace_search',
  displayName: 'Marketplace Search',
  description:
    'Search Facebook Marketplace for listings using the session location. Fetches the search page and extracts ' +
    'structured listing data (id, title, price, location, seller, sold state) from the server-rendered Relay cache.',
  summary: 'Search Marketplace listings',
  icon: 'shopping-bag',
  group: 'Marketplace',
  input: z.object({
    query: z.string().trim().min(1).max(150),
    state: z.string().regex(/^[a-zA-Z]{2}$/).optional(),
    min_price: z.number().nonnegative().optional(), max_price: z.number().nonnegative().optional(),
    min_year: z.number().int().optional(), max_year: z.number().int().optional(),
    sedan_only: z.boolean().optional(), exclude_sold: z.boolean().optional(),
    known_prices: z.record(z.string(),z.string()).optional().describe('Previous ID to price_amount map. Suppresses unchanged known prices only.'),
  }),
  output: z.object({ listings: z.array(listingSchema), search_url: z.string() }),
  handle: async params => {
    const searchUrl = `https://www.facebook.com/marketplace/search/?query=${encodeURIComponent(params.query)}`;
    const resp = await fetchFromPage(searchUrl, { headers: { Accept: 'text/html' } });
    if (!resp.ok || /\/(login|checkpoint|challenge)\b/.test(resp.url)) {
      throw ToolError.internal('Search blocked or signed out. HTTP ' + resp.status);
    }
    const html = await resp.text();
    let foundFeed = false;
    const acc: RawListing[] = [];
    for (const script of extractScripts(html)) {
      if (!script.includes('MarketplaceSearchContentContainer')) continue;
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(script) as Record<string, unknown>;
      } catch {
        continue;
      }
      const reqs = (data?.require ?? []) as unknown[];
      for (const req of reqs) {
        const r = req as unknown[];
        if (r[0] !== 'ScheduledServerJS') continue;
        const bboxes = (r[3] ?? []) as Array<{ __bbox?: { require?: unknown[] } }>;
        for (const bbox of bboxes) {
          const innerReqs = (bbox?.__bbox?.require ?? []) as unknown[][];
          for (const inner of innerReqs) {
            if (inner[0] !== 'RelayPrefetchedStreamCache' || inner[1] !== 'next') continue;
            const args = inner[3] as unknown[] | undefined;
            const key = args?.[0] as string | undefined;
            if (!key?.includes('MarketplaceSearchContentContainer')) continue;
            const payload = args?.[1] as { __bbox?: { result?: { data?: Record<string, unknown> } } } | undefined;
            const resultData = payload?.__bbox?.result?.data;
            const search = resultData?.marketplace_search as { feed_units?: { edges?: Array<{ node?: { listing?: RawListing } }> } } | undefined;
            if (Array.isArray(search?.feed_units?.edges)) foundFeed = true;
            for (const edge of search?.feed_units?.edges ?? []) {
              if (edge.node?.listing) acc.push(edge.node.listing);
            }
          }
        }
      }
    }
    if (!foundFeed) throw ToolError.internal('No Marketplace feed found. Check login and search format.');
    const seen = new Set<string>();
    const listings = [];
    for (const l of acc) {
      const m = mapListing(l);
      if (!matches(m, params)) continue;
      const previous = params.known_prices?.[m.id];
      if (previous?.trim() && m.price_amount && Number(previous) === Number(m.price_amount)) continue;
      if (m.id && !seen.has(m.id)) { seen.add(m.id); listings.push(m); }
    }
    return { listings, search_url: searchUrl };
  },
});


const itemId=z.string().regex(/^\d{5,25}$/);
const detailSchema=z.object({
 id:itemId,title:z.string().optional(),price:z.string().optional(),price_amount:z.string().optional(),
 mileage:z.string().optional(),location:z.string().optional(),description:z.string().optional(),
 seller_name:z.string().optional(),title_status:z.string().optional(),is_sold:z.boolean().optional(),
 transport_note:z.string().optional(),status:z.enum(['matched','unverified']),source:z.enum(['relay','graphql'])
});
let listingQuery: ListingQuery | undefined;
let expiresAt=0;
async function readItem(id:string, signal:AbortSignal=AbortSignal.timeout(19000)):Promise<Detail>{
 let reason='no compatible query';
 if(Date.now()>=expiresAt)listingQuery=undefined;
 if(listingQuery){
   reason='query did not match listing';
   const q=listingQuery;
   try{
     const data=await graphql(q.name,{...q.variables,[q.key]:id},q.docId,signal);
     const result=detail(id,[data],'graphql');
     if(result.status==='matched' && (result.price || result.price_amount))return result;
   }catch(e){
     if(!(e instanceof ToolError && e.message==='GraphQL response contained no data'))throw e;
     reason='query returned no data';
   }
   listingQuery=undefined;
 }

 const resp=await fetchFromPage('https://www.facebook.com/marketplace/item/'+id+'/',{signal,headers:{Accept:'text/html'}});
 if(!resp.ok)throw ToolError.internal('Listing HTTP '+resp.status);
 if(/\/(login|checkpoint|challenge)\b/.test(resp.url))throw ToolError.internal('Facebook sign-in required');
 const values=[...payloads(await resp.text(),id)];
 const result=detail(id,values);
 if(result.status==='matched' && reason==='no compatible query'){
   listingQuery=findListingQuery(values,id);
   if(listingQuery){
     expiresAt=Date.now()+15*60*1000;
     reason='query prepared';
   }
 }
 return {...result,transport_note:reason};
}
const marketplaceItem=defineTool({
 name:'marketplace_item',displayName:'Marketplace Item Detail',description:'Read only data matching the requested listing ID, without navigating. Unverified means missing data, not sold.',
 summary:'Fetch listing detail',icon:'file-text',group:'Marketplace',
 input:z.object({id:itemId}), output:detailSchema,handle:async ({id})=>readItem(id)
});
const marketplaceBatch=defineTool({
 name:'marketplace_batch',displayName:'Marketplace listing batch',description:'Read up to ten listing IDs in order. Deduplicates IDs. Resume with remaining IDs when the time budget is reached. Stop on errors.',
 summary:'Read multiple listings',icon:'file-text',group:'Marketplace',
 input:z.object({ids:z.array(itemId).min(1).max(10)}),
 output:z.object({items:z.array(detailSchema),remaining:z.array(itemId),error:z.string().optional()}),
 handle:async ({ids})=>batch(ids,readItem,()=>sleep(350))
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
      items.push({ id: m[1] ?? '', title: txt.slice(0, 120), url: `https://www.facebook.com/marketplace/item/${m[1]}/`, price });
    }
    return { items, count: items.length };
  },
});

const saveButtons = (label: 'Save' | 'Unsave') =>
  (querySelectorAll('[role="button"]') as Element[]).filter(
    e => ((e as HTMLElement).getAttribute('aria-label') || '') === label,
  );

const clickSaveFlow = async (id: string, want: 'Save' | 'Unsave'): Promise<{ status: string; item_id: string; labels?: string[] }> => {
  const url = getCurrentUrl();
  if (!/^\d+$/.test(id) || new URL(url).pathname.replace(/\/$/, "") !== `/marketplace/item/${id}`) {
    throw ToolError.validation(
      `No listing tab open for item ${id}. Open https://www.facebook.com/marketplace/item/${id}/ ` +
        '(e.g. with the built-in browser_navigate_tab tool), then retry.',
    );
  }
  await waitForSelector('[role="button"]', { timeout: 20000 });
  const current = [...saveButtons('Save'), ...saveButtons('Unsave')];
  if (!current.length) throw ToolError.internal('No Save/Unsave button found on the page.');
  if (want === 'Save' && current.some(e => (e.getAttribute('aria-label') || '') === 'Unsave')) {
    return { status: 'already_saved', item_id: id };
  }
  if (want === 'Unsave' && !current.some(e => (e.getAttribute('aria-label') || '') === 'Save')) {
    return { status: 'already_unsaved', item_id: id };
  }
  const target = current.find(e => (e.getAttribute('aria-label') || '') === want);
  if (!target) throw ToolError.internal(`Button ${want} not found.`);
  (target as HTMLElement).click();
  await waitUntil(() => saveButtons(want === 'Save' ? 'Unsave' : 'Save').length > 0, { interval: 500, timeout: 10000 }).catch(() => undefined);
  const after = [...saveButtons('Save'), ...saveButtons('Unsave')].map(e => String(e.getAttribute('aria-label') || ''));
  const confirmed = after.includes(want === 'Save' ? 'Unsave' : 'Save');
  return { status: confirmed ? (want === 'Save' ? 'saved' : 'unsaved') : 'unconfirmed', item_id: id, labels: after };
};

const marketplaceSave = defineTool({
  name: 'marketplace_save',
  displayName: 'Save Listing',
  description:
    'Save (bookmark) a Marketplace listing. The listing page must be open in the browser tab ' +
    '(https://www.facebook.com/marketplace/item/<id>/). Clicks the Save control and verifies it flips to Unsave.',
  summary: 'Save a listing',
  icon: 'bookmark-plus',
  group: 'Saved',
  input: z.object({ id: z.string() }),
  output: z.object({ status: z.string(), item_id: z.string(), labels: z.array(z.string()).optional() }),
  handle: async params => clickSaveFlow(params.id, 'Save'),
});

const marketplaceUnsave = defineTool({
  name: 'marketplace_unsave',
  displayName: 'Unsave Listing',
  description: 'Remove a Marketplace listing from your saved items. The listing page must be open in the tab.',
  summary: 'Unsave a listing',
  icon: 'bookmark-minus',
  group: 'Saved',
  input: z.object({ id: z.string() }),
  output: z.object({ status: z.string(), item_id: z.string(), labels: z.array(z.string()).optional() }),
  handle: async params => clickSaveFlow(params.id, 'Unsave'),
});

const marketplaceCurrentLocation = defineTool({
  name: 'marketplace_current_location',
  displayName: 'Current Marketplace Location',
  description: 'Read the currently active Marketplace search location and radius from the marketplace page.',
  summary: 'Read current location',
  icon: 'locate',
  group: 'Marketplace',
  input: z.object({}),
  output: z.object({ location: z.string().optional(), radius: z.string().optional() }),
  handle: async () => {
    const m = document.body.innerText.match(/Location\s*\n?\s*([^\n]+)\s*\n?\s*·\s*Within\s*([^\n]+)/);
    return { location: m?.[1]?.trim(), radius: m?.[2]?.trim() };
  },
});

class MazdaMarketplace extends OpenTabsPlugin {
  readonly name = 'mazda-marketplace';
  readonly description = 'Reusable Facebook Marketplace scraper: search, item detail, saved list, save/unsave, location read';
  override readonly displayName = 'Mazda Marketplace';
  readonly urlPatterns = ['*://*.facebook.com/*'];
  override readonly homepage = 'https://www.facebook.com/marketplace';
  readonly tools: ToolDefinition[] = [
    marketplaceSearch,
    marketplaceItem,
    marketplaceBatch,
    marketplaceSavedList,
    marketplaceSave,
    marketplaceUnsave,
    marketplaceCurrentLocation,
  ];
  async isReady(): Promise<boolean> {
    if (isAuthenticated()) return true;
    return waitForAuth();
  }
}

export default new MazdaMarketplace();