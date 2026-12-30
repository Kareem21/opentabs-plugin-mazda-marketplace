// Only reuse a page-provided Marketplace detail read. Do not accept operation
// names, IDs or variable templates from the tool caller.
type Obj = Record<string,unknown>;
export type ListingQuery = {name:string; docId:string; variables:Obj; key:string};
const isObject=(v:unknown):v is Obj=>!!v && typeof v==='object' && !Array.isArray(v);
const detailOp=/^(?:Comet)?Marketplace(?:PDP|ProductDetail|Item|Listing)\w*Query$/;
const idKeys=/^(?:listing|item|marketplace_listing|product|target|story)?_?id$/i;

export function findListingQuery(values:Iterable<unknown>, id:string):ListingQuery|undefined {
  let best:ListingQuery|undefined;
  function visit(value:unknown,depth:number){
    if(!value || typeof value!=='object'||depth>55)return;
    if(isObject(value)){
      const params=isObject(value.params)?value.params:{};
      const name=value.queryName??value.operationName??params.name;
      const docId=value.queryID??value.queryId??value.doc_id??params.id;
      const vars=value.variables;
      if(typeof name==='string' && detailOp.test(name) && typeof docId==='string'
        && /^\d{10,25}$/.test(docId) && isObject(vars) && !Object.hasOwn(vars,'input')
        && (!params.operationKind||params.operationKind==='query')){
        const keys=Object.keys(vars).filter(k=>idKeys.test(k)&&vars[k]===id);
        const key=keys[0];
        if(key && keys.length===1){
          const extra={...vars};
          delete extra[key];
          if(!JSON.stringify(extra).includes(id) && (!best||/PDPContainer|PDPQuery/.test(name)))
            best={name,docId,variables:{...extra,[key]:id},key};
        }
      }
    }
    for(const part of Object.values(value))visit(part,depth+1);
  }
  for(const value of values)visit(value,0);
  return best;
}
