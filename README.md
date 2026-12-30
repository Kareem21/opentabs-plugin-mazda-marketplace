# Facebook Marketplace for OpenTabs

Search Marketplace and read listings from a signed-in Facebook tab.
The plugin started as a Mazda search tool, which is why its OpenTabs name is
`mazda-marketplace`. It has no make or model restriction.

## Installation

The plugin was tested with Node.js 26 and OpenTabs 0.0.116 in Brave.
Run these commands from the repository root.

```sh
npm install -g @opentabs-dev/cli@0.0.116
npm ci
npm test
opentabs start --background
npm run build
opentabs config set localPlugins.add "$PWD"
opentabs doctor
```

Load the OpenTabs extension in the browser profile you use for Facebook.
For an unpacked installation, enable developer mode in the browser's extensions
page and select `~/.opentabs/extension`. Open Marketplace, sign in, and enable
the tools you need in the OpenTabs side panel. Leave Save and Unsave set to
ask for approval if the client only needs to read listings.

## Search

Open a signed-in Facebook Marketplace search tab. Run one query with a city
and radius, or replace `location` with numeric `latitude` and `longitude`.

```sh
opentabs tool call mazda-marketplace__marketplace_search \
  '{"query":"office chair","location":"Germantown, MD","radius_miles":10,"limit":100}'
```

The plugin resolves the city through Marketplace address search. For ambiguous
locations, use a more specific label or coordinates. The radius is converted
to the nearest whole kilometre, with a minimum of one. Search leaves account
settings unchanged and returns Facebook's results in order. The only local
selection step is deduplication by listing ID.

Optional filters include dollar amounts in `min_price` and `max_price`,
`category_id` (a numeric string), `available`, `item_condition`, and
`last_n_days` (today plus the preceding N UTC dates). Supported sort orders
are `PRICE_ASCEND`, `PRICE_DESCEND`, `CREATION_TIME_DESCEND` and
`DISTANCE_ASCEND`. Set `limit` to a positive integer up to 20,000 or omit it
for all results.

## Pagination

Each request uses the same Marketplace pagination operation. The first
cursor is null. Each later request follows the preceding end cursor, even
when a page has no organic listings. This follows the
[reference iterator](https://github.com/XD-MHLOO/facebook-gql-scraper/blob/651aceb257f32419d67e71bcc7b5b729d9231569/facebook_gql_scraper/structures.py#L4036).

OpenTabs limits execution time. A tool call reads up to eight pages by
default. Set `max_pages` from 1 to 20 to adjust the per-call budget.

| Reason | Caller action |
| --- | --- |
| `end` | Facebook reported the end of the feed. |
| `limit` | The requested number of unique results was returned. |
| `budget`, `page_limit` | Append the returned listings. Repeat the original input with the returned `resume` object. |
| `error`, `missing_feed` | Keep partial results. Resolve the cause before resuming. |
| `missing_cursor`, `cursor_loop`, `safety_limit` | Stop and mark the search incomplete. |

The checkpoint includes the center, filters, UTC day, previous cursors and
seen IDs. The safety bounds are 500 pages and 20,000 checkpoint IDs.
`total` counts distinct listings across calls. `requests` counts feed
requests in the current call and excludes location lookup.

## Other tools

Prefix the following names with `mazda-marketplace__`.

| Tool | Input | Behavior |
| --- | --- | --- |
| marketplace_item | id | Read the requested listing by string ID through GraphQL. |
| marketplace_batch | ids | Read up to ten IDs. Check remaining IDs and errors. |
| marketplace_current_location | {} | Read the account location label. Each search has its own center and radius. |
| marketplace_save | id | Check the current bookmark, save if needed and verify. |
| marketplace_unsave | id | Check the current bookmark, remove if needed and verify. |
| marketplace_saved_list | {} | Read visible listings on an open Marketplace Saved page. This separate tool uses the DOM. |

An unverified detail response does not establish sale status. Never retry
an unconfirmed bookmark change automatically. Inspect its state first.

## Migration

The prior first-page, cursor and price-band tools are replaced by
`marketplace_search`. Provide a center and radius on each new search.
Vehicle preferences, local state filters and keyword expansion are outside
the search tool. The registered plugin ID stays unchanged for existing
OpenTabs permissions.
