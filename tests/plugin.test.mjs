import test from 'node:test';
import assert from 'node:assert/strict';
import plugin from '../dist/index.js';

const call=async(name,params)=>{
  const t=plugin.tools.find(t=>t.name==='marketplace_'+name);
  return t.output.parse(await t.handle(t.input.parse(params)));
};
const html=data=>new Response('<script type="application/json">'+JSON.stringify(data)+'</script>');
test('item transport uses the matching page read template then GraphQL, with no write',async t=>{
 const doc='123456789012345', calls=[];
 globalThis.require=name=>name==='CurrentUserInitialData'?{USER_ID:'1'}:{token:'mock'};
 t.after(()=>{delete globalThis.require});
 t.mock.method(globalThis,'fetch',async(url,init)=>{
   calls.push(url);
   if(url==='/api/graphql/'){
     const body=new URLSearchParams(init.body);
     assert.equal(body.get('doc_id'),doc);
     assert.equal(body.get('fb_api_req_friendly_name'),'MarketplacePDPQuery');
     assert.equal(JSON.parse(body.get('variables')).listingID,'987654');
     return Response.json({data:{listing:{id:'987654',marketplace_listing_title:'Sedan B',listing_price:{amount:'4000'},redacted_description:{text:'Test B'}}}});
   }
   return html({listing:{id:'123456',marketplace_listing_title:'Sedan A'},queryID:doc,queryName:'MarketplacePDPQuery',variables:{listingID:'123456'}});
 });
 const r=await call('batch',{ids:['123456','123456','987654']});
 assert.equal(r.error,undefined);
 assert.deepEqual(r.items.map(x=>x.source),['relay','graphql']);
 assert.equal(r.items[1].description,'Test B');
 assert.equal(calls.length,2);
});
test('search handles Relay feed, deduplication and price changes',async t=>{
 const hit=(id,amount)=>({node:{listing:{id,marketplace_listing_title:'2014 Mazda3 Sedan',listing_price:{amount},location:{reverse_geocode:{city:'Germantown',state:'MD'}}}}});
 const data={marketplace_search:{feed_units:{edges:[hit('123456','4500.00'),hit('123456','4500'),hit('987654','5000')]}}};
 const inner=['RelayPrefetchedStreamCache','next',null,['MarketplaceSearchContentContainer',{__bbox:{result:{data}}}]];
 t.mock.method(globalThis,'fetch',async()=>html({require:[['ScheduledServerJS',null,null,[{__bbox:{require:[inner]}}]]]}));
 const r=await call('search',{query:'sedan',state:'MD',known_prices:{'123456':'4900','987654':'5000.00'}});
 assert.deepEqual(r.listings.map(x=>x.id),['123456']);
});
test('invalid IDs are rejected before any request',async()=>{
 await assert.rejects(call('item',{id:'123456/../anything'}));
 await assert.rejects(call('batch',{ids:Array(11).fill('123456')}));
});
