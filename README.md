# Facebook Marketplace for OpenTabs

Search Marketplace and read vehicle listings from a signed-in Facebook tab.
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

Set the city and radius in Marketplace first. Check the current location before
running a search, especially if another job uses the same browser profile.

```sh
opentabs tool call mazda-marketplace__marketplace_current_location '{}'
opentabs tool call mazda-marketplace__marketplace_search \
  '{"query":"mazda3","state":"MD","min_year":2014,"max_year":2018,"max_price":7000,"sedan_only":true,"exclude_sold":true}'
```

Search reads the first server-rendered results page. The plugin applies the
filters locally. Narrowing the price range does not fetch additional pages.
A result outside the selected radius can still appear. The state filter uses
the location label, and the sedan filter looks for the word "sedan" in the title.

For repeat searches, pass `known_prices` as a JSON object mapping listing IDs
to the previous `price_amount` strings. The plugin skips matching prices.
Omit this field to pick up changes to descriptions or other details.

## Listing details

Copy a listing ID from the search response. Keep it as a string to avoid
losing digits when a client parses JSON.

```sh
opentabs tool call mazda-marketplace__marketplace_item '{"id":"1234567890123456"}'
opentabs tool call mazda-marketplace__marketplace_batch \
  '{"ids":["1234567890123456","2345678901234567"]}'
```

The IDs above are placeholders. The first read fetches a listing page and
looks for a compatible Facebook query. When it finds one, the plugin reuses
the query for up to 15 minutes, changing the listing ID on each request.
The returned `source` is `graphql` for a direct query or `relay` for data
extracted from a page. Neither path navigates the active tab.

A batch accepts one to ten IDs and reads each distinct ID once, in order.
It reserves time to return before the OpenTabs execution timeout. Process
`items` first. If `remaining` contains IDs, submit those in the next call.
If the response includes `error`, resolve it before resuming.

A `matched` result means the plugin found a title for the requested ID.
An `unverified` result does not establish that the vehicle sold. Mileage,
title status, description and location can be absent. Use the search location
when the detail response omits it, and treat missing title status as unknown.

## Saved listings

| Tool suffix | Required browser page | Behavior |
| --- | --- | --- |
| `marketplace_saved_list` | Marketplace saved items | Reads links currently rendered on the page. Scroll first to load more. |
| `marketplace_save` | Requested listing | Clicks Save and checks for Unsave. |
| `marketplace_unsave` | Requested listing | Clicks Unsave and checks for Save. |

Prefix each suffix with `mazda-marketplace__`. The list tool takes `{}`.
Save and Unsave take the same ID argument as the item tool. If the returned
status is `unconfirmed`, inspect the listing before retrying. With multiple
Facebook tabs open, pass the target `tabId` from `browser_list_tabs`.

## Development

`npm test` compiles the TypeScript sources and runs the Node test suite with
synthetic data. No Facebook account is needed for the tests. After a change,
run `npm run build` and verify the loaded tools with `opentabs tool list`.
Restart the OpenTabs server if it still serves the previous build.

Facebook's internal query names, response fields and page controls can change
independently. When diagnosing a failed read, compare the requested ID,
`source`, `status` and optional `transport_note` before changing the parser.
Keep session credentials and listing exports out of the repository.
