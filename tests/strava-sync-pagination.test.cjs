'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
const source=html.slice(html.indexOf('async function stravaActivities('),html.indexOf('async function stravaDisconnect('));
const end=Date.parse('2026-12-05T15:00:00Z')/1000, day=86400;
const row=(id,t)=>({id:'strava-'+id,start:new Date(t*1000).toISOString()});
function create(mode,data,replace) {
  const requests=[],writes=[];let active=true;
  const normalized=(params,isServer)=>{
    const after=Number(params.after)||end-90*day,before=Number(params.before)||end+1;
    const per=isServer?200:params.per,page=isServer?1:params.page||1;
    const sorted=data.filter(a=>{const t=Date.parse(a.start)/1000;return t>after&&t<before;}).sort((a,b)=>b.start.localeCompare(a.start));
    return sorted.slice((page-1)*per,page*per).reverse();
  };
  async function request(params,isServer) {
    const number=requests.length;requests.push(params);
    const normal=normalized(params,isServer);
    return replace?await replace({params,number,normal,setActive:v=>{active=v;}}):normal;
  }
  class Clock extends Date{static now(){return end*1000;}}
  const ctx=vm.createContext({Date:Clock,URLSearchParams,ctxNow:()=> 'A',ctxOk:()=>active,
    actsMerge:list=>writes.push(Array.from(list)),stravaMode:()=>mode,stravaToken:async()=>({expires_at:end+5000,athlete:{id:'A'}}),
    mapServerActivity:r=>r,mapStravaActivity:r=>r,
    bpIntegration:async (action,params)=>{assert.equal(action,'sync');return {activities:await request(params,true)};},
    stravaGet:async(token,p)=>{const qs=new URL(p,'https://fixture.invalid').searchParams;
      return request({after:Number(qs.get('after')),before:Number(qs.get('before')),page:Number(qs.get('page')),per:Number(qs.get('per_page'))},false);}
  });
  vm.runInContext(source,ctx);
  return {sync:(db={})=>ctx.stravaSync(db),requests,writes};
}
const distinct=(n,first,step)=>Array.from({length:n},(_,i)=>row(i+1,first-i*step));
test('server fills a saturated first page over the 84-day window with shuffled rows, tied timestamps and no duplicates',async()=>{
  const data=distinct(310,end-60,11000);data[200]=row(201,Date.parse(data[199].start)/1000);
  const h=create('server',data);const r=await h.sync();
  assert.equal(r.count,data.length);assert.equal(h.writes.length,1);assert.equal(new Set(h.writes[0].map(x=>x.id)).size,data.length);
  assert.ok(h.requests.length>1 && h.requests.length<=17);
  assert.ok(h.requests.slice(1).every(q=>q.after>=end-84*day-1&&q.before<=end+1));
  assert.match(r.notice,/limita cada consulta/);
});
test('an unsaturated server reply needs just one call and preserves the original 90-day horizon',async()=>{
  const data=[row(1,end-87*day)];const h=create('server',data);const result=await h.sync();
  assert.equal(result.count,1);assert.equal(h.requests.length,1);assert.equal(result.notice,'');
});
test('a server with over 200 activities in one second returns an explicit limitation and continues for older seconds',async()=>{
  const rows=Array.from({length:240},(_,i)=>row(i+1,end-day)).concat(row(241,end-12*day));
  const h=create('server',rows);const result=await h.sync();
  assert.ok(h.requests.length<10);assert.match(result.notice,/pode omitir/);
  assert.ok(h.writes[0].some(x=>x.id==='strava-241'));
  assert.equal(result.count,201);
});
test('personal pagination continues after short pages until empty, deduplicates and preserves the legacy time horizon',async()=>{
 const data=[row(9,end-109*day),row(2,end-day),row(1,end-day),row(3,end-2*day)];
 const h=create('personal',data,({number,params,normal})=>{
  if(number===0)return [data[0],data[1]];
  return [null,[data[1]],[data[2],data[1]],[data[3]],[]][params.page];
 });const result=await h.sync();assert.equal(result.count,4);assert.equal(result.notice,'');assert.ok(h.writes[0].some(x=>x.id==='strava-9'));
 assert.equal(h.requests[0].after,end-120*day);assert.equal(h.requests[0].per,100);
 assert.deepEqual(h.requests.slice(1).map(q=>q.page),[1,2,3,4]);assert.ok(h.requests.slice(1).every(q=>q.after>=end-84*day-1));
});
test('repeated pages terminate with partial-coverage feedback; a dense personal history obeys the 500-item cap',async()=>{
 const same=[row(1,end-day)];const stuck=create('personal',same,()=>same);assert.match((await stuck.sync()).notice,/repetiu/);assert.equal(stuck.requests.length,3);
 const dense=create('personal',distinct(640,end-1,600));const result=await dense.sync();
 assert.equal(result.count,500);assert.equal(dense.writes[0].length,500);assert.match(result.notice,/500/);
});
test('a 429 or account change partway through aborts without writing any partially fetched activities',async()=>{
 for(const state of ['rate','switch'])for(const mode of ['server','personal']){
   const h=create(mode,distinct(251,end-10,500),({number,normal,setActive})=>{
     if(number===1){if(state==='rate')throw new Error('429');setActive(false);}
     return normal;
   });
   await assert.rejects(h.sync(),state==='rate'?/429/:/conta mudou/);
   assert.equal(h.requests.length,2);assert.equal(h.writes.length,0);
 }
});
test('historical race calibration is requested once with its original bounds and deduplicated against the current import',async()=>{
 const t=end-110*day;const dayOfRace=new Date(t*1000).toISOString().slice(0,10),race={date:dayOfRace,name:'Evento'};
 const marker=Math.floor(Date.parse(dayOfRace+'T12:00:00')/1000);
 const h=create('personal',[row(1,t),row(2,end-2*day)]);
 const result=await h.sync({hyrox:{_history:[race]}});
 assert.equal(result.count,2);assert.equal(result.calib.n,1);
 const old=h.requests.at(-1);assert.equal(old.after,marker-49*day);assert.equal(old.before,marker+day);
});
