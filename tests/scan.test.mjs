import {batch,matches} from '../dist/scan.js';
import test from 'node:test';
import assert from 'node:assert/strict';
const hit={id:'12345',title:'2014 Mazda3 Sedan',location:'Germantown, MD',price_amount:'4500.00',is_sold:false};
test('bounded filters exclude missing values, sold and out-of-state hits',()=>{
 const filters={state:'md',min_year:2005,max_year:2018,min_price:1000,max_price:7000,sedan_only:true,exclude_sold:true};
 assert(matches(hit,filters));
 for(const patch of [{is_sold:true},{title:'Mazda3 Sedan'},{price_amount:''},{title:'2014 Mazda3 Hatchback'},{location:'Fairfax, VA'},{price_amount:'8000'}])assert(!matches({...hit,...patch},filters));
});
test('batch stops on error and leaves a resumable queue',async()=>{
 const calls=[];
 const result=await batch(['a','a','b','c'],async id=>{calls.push(id);if(id==='b')throw Error('429');return id},async()=>{});
 assert.deepEqual(calls,['a','b']);
 assert.deepEqual(result,{items:['a'],remaining:['b','c'],error:'429'});
});
test('a short time budget preserves completed results and unstarted IDs',async()=>{
 const result=await batch(['a','b','c'],async id=>id,async()=>{},4000);
 assert.deepEqual(result,{items:['a'],remaining:['b','c']});
});
test('interrupted reads stay in the queue',async()=>{
 const keepAlive=setTimeout(()=>{},500);
 try {
   const result=await batch(['a','b'],async(id,signal)=>new Promise((resolve,reject)=>{
     signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
   }),async()=>{},15);
   assert.deepEqual(result.remaining,['a','b']);
   assert.equal(result.error,'Batch time limit reached');
 } finally { clearTimeout(keepAlive); }
});
