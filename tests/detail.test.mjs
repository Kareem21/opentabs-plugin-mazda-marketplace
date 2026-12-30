import test from 'node:test';
import assert from 'node:assert/strict';
import {detail,payloads} from '../dist/detail.js';

const target={id:'123456', marketplace_listing_title:'2014 Mazda3', listing_price:{amount:'4500.00'},location:{reverse_geocode:{city:'Germantown',state:'MD'}}};
const other={id:'987654', marketplace_listing_title:'2017 Corolla',description:'Salvage',mileage:1200,vehicle_title_status:'salvage'};
const script=data=>'<script type="application/json">'+JSON.stringify(data)+'</script>';
const read=html=>detail(target.id,payloads(html,target.id));
test('exact item takes precedence over recommendations and unrelated text',()=>{
 const row=read(script({items:[other,target]})+'Clean title. Driven 70,000 miles');
 assert.equal(row.status,'matched');
 assert.equal(row.title,target.marketplace_listing_title);
 assert.equal(row.location,'Germantown, MD');
 assert.equal(row.price_amount,'4500.00');
 for(const k of ['description','title_status','mileage','is_sold'])assert.equal(row[k],undefined);
});
test('no target returns no inferred data',()=>{
 assert.deepEqual(read(script({id:target.id,related:other})),{id:target.id,status:'unverified',source:'relay'});
});
test('deep split payloads and text escaping',()=>{
 let v={...target,custom_sub_titles:['Driven 139,452 miles','Clean title'],is_sold:false};
 for(let i=0;i<25;i++)v={nested:[v]};
 const description='A "quoted" sentence\nAnother line';
 const row=read(script(v)+script({id:target.id,redacted_description:{text:description}}));
 assert.equal(row.description,description);
 assert.equal(row.mileage,'139,452');
 assert.equal(row.title_status,'clean title');
 assert.equal(row.is_sold,false);
});
test('malformed script, title prefix ID and kilometers',()=>{
 const row=read('<script type="application/json">123456bad</script>'+script([{...other,id:'1234567'},{...target,vehicle_odometer_data:{value:230000,unit:'KILOMETERS'}}]));
 assert.equal(row.title,target.marketplace_listing_title);
 assert.equal(row.mileage,undefined);
});
import {findListingQuery} from '../dist/relay.js';
test('only reuse page-supplied read queries scoped to the requested ID',()=>{
 const q={queryName:'MarketplacePDPQuery',queryID:'12345678901234',variables:{listingID:target.id}};
 assert.equal(findListingQuery([{nested:[q]}],target.id).key,'listingID');
 for(const patch of [{queryName:'MarketplacePDPMutation'},{queryName:'OtherQuery'},{variables:{listingID:other.id}},{variables:{listingID:target.id,input:{}}},{queryID:'bad'}])assert.equal(findListingQuery([{...q,...patch}],target.id),undefined);
});
test('PDP targetId and Relay params are accepted only for one unambiguous read',()=>{
 const q={params:{name:'MarketplacePDPContainerQuery',id:'12345678901234',operationKind:'query'},variables:{targetId:target.id}};
 assert.equal(findListingQuery([q],target.id).key,'targetId');
 assert.equal(findListingQuery([{...q,variables:{...q.variables,id:target.id}}],target.id),undefined);
 assert.equal(findListingQuery([{...q,params:{...q.params,operationKind:'mutation'}}],target.id),undefined);
});
