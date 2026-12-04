import test from 'node:test';
import assert from 'node:assert/strict';
import { createHyroxHandler } from '../supabase/functions/hyrox-results/handler.mjs';
import { directUrl, hyresultProps, hyresultHtml, hyresultSearchHtml, hyresultProfileProps } from './fixtures/hyresult.mjs';

const actor = 'h6rO9Y744eNYMv0WT';
const dataset = 'DatasetTest1234567';
const fixedTime = Date.parse('2026-12-04T20:00:00Z');
const source = 'https://results.hyrox.com/season-8/?content=detail&event=HPRO_TEST&idp=RESULT_TEST';
const fixture = {
  season: '25/26', eventName: '2026 Example', division: 'HYROX PRO - Saturday',
  entryName: 'Example, Runner (BRA)', raceDate: '2026-04-25', resultStatus: 'finished',
  raceCode: 'HPRO_TEST', resultId: 'RESULT_TEST', sourceResultUrl: source,
  finishTime: '01:23:59', transitionTime: '00:07:30', overallRank: 90,
  stationSplits: Array.from({length: 8}, (_, i) => ({stationNumber: i + 1, splitTime: '00:03:00'})),
  runningLegSplits: Array.from({length: 8}, (_, i) => ({legNumber: i + 1, splitTime: '00:04:00'})),
};
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {status, headers: {'Content-Type': 'application/json', ...headers}});
const body = (action, extra = {}, auth = 'Bearer test-session', origin = 'https://ultrahybrid.com.br') => new Request('https://project.example/functions/v1/hyrox-results', {method:'POST',headers:{'Content-Type':'application/json',...(auth ? {Authorization:auth}:{}),...(origin ? {Origin:origin}: {})},body:JSON.stringify({action,...extra})});

function setup({ rows = [fixture], token = 'test-apify-secret', referenceSecret = '', explicit = dataset, user = 'user-one', authStatus = 200, scanLimit = '5000', runActor = actor, responseHook } = {}) {
  const calls = [];
  let currentTime = fixedTime;
  const settings = { SUPABASE_URL:'https://project.example', SUPABASE_PUBLISHABLE_KEYS:JSON.stringify({default:'public-test-key'}), APIFY_TOKEN:token, HYROX_REFERENCE_SECRET:referenceSecret, APIFY_HYROX_DATASET_ID:explicit, APIFY_HYROX_MAX_SCAN:scanLimit };
  const handler = createHyroxHandler({env:key=>settings[key],now:()=>currentTime,fetch:async (url, init)=>{
    calls.push({url,init});
    if (url === 'https://project.example/auth/v1/user') return json({id:user},authStatus);
    if (responseHook) { const response = responseHook(url,init); if(response) return response; }
    if (url === 'https://www.hyresult.com/result/RESULT_TEST') return new Response(hyresultHtml(), {headers:{'content-type':'text/html'}});
    if (url.startsWith('https://www.hyresult.com/search?')) return new Response(hyresultSearchHtml(new URL(url).searchParams.get('q')), {headers:{'content-type':'text/html'}});
    if (url === 'https://www.hyresult.com/athlete/runner-example') return new Response(hyresultHtml(hyresultProfileProps()), {headers:{'content-type':'text/html'}});
    if (url === `https://api.apify.com/v2/actors/${actor}/runs/last?status=SUCCEEDED`) return json({data:{actId:runActor,status:'SUCCEEDED',defaultDatasetId:dataset}});
    if (url.startsWith(`https://api.apify.com/v2/datasets/${dataset}/items?`)) {
      const parsed = new URL(url), offset = Number(parsed.searchParams.get('offset')), limit = Number(parsed.searchParams.get('limit'));
      return json(rows.slice(offset,offset+limit),200,{'x-apify-pagination-total':String(rows.length)});
    }
    throw new Error('Unexpected URL '+url);
  }});
  return { handler, calls, setTime:time=>currentTime=time };
}

test('rejects missing authentication and foreign origins before any upstream request',async()=>{
  const app=setup();
  assert.equal((await app.handler(body('search',{name:'Runner Example'},''))).status,401);
  assert.equal((await app.handler(body('search',{name:'Runner Example'},'Bearer test','https://evil.example'))).status,403);
  assert.equal(app.calls.length,0);
});

test('validates the Supabase session; never forwards user JWT to Apify',async()=>{
  const invalid=setup({authStatus:401});
  assert.equal((await invalid.handler(body('search',{provider:'apify',name:'Runner Example'}))).status,401);
  assert.equal(invalid.calls.length,1);
  const valid=setup();
  const response=await valid.handler(body('search',{provider:'apify',name:'Runner Example'}));
  assert.equal(response.status,200);
  assert.equal(valid.calls[0].init.headers.Authorization,'Bearer test-session');
  for(const call of valid.calls.slice(1)) {
    assert.equal(call.init.headers.Authorization,'Bearer test-apify-secret');
    assert.equal(call.init.method,'GET');
    assert.equal(call.init.redirect,'error');
    assert.ok(!call.url.includes('secret'));
  }
});

test('unconfigured service is explicit and does not contact Apify',async()=>{
  const app=setup({token:''});
  const status=await (await app.handler(body('status'))).json();
  assert.deepEqual(status,{providers:[{id:'hyresult',label:'Nome ou link · HYRESULT',configured:false,supports:['name','url']},{id:'apify',label:'Apify · HYROX',configured:false,supports:['name','url']}],canStartApify:false});
  const response=await app.handler(body('search',{provider:'apify',name:'Runner Example'}));
  assert.equal(response.status,503);
  assert.match((await response.json()).error,/configurada pelo responsável/);
  assert.ok(app.calls.every(call=>call.url.endsWith('/auth/v1/user')));
});

test('Auth outages and rate limits do not report an expired user session',async()=>{
  for(const authStatus of [503,429]) {
    const app=setup({authStatus});
    const response=await app.handler(body('search',{provider:'apify',name:'Runner Example'}));
    assert.equal(response.status,503,`Auth ${authStatus} is temporary unavailability`);
    assert.deepEqual(await response.json(),{error:'Não foi possível verificar a sessão. Tente novamente.'});
    assert.equal(app.calls.length,1);
    assert.ok(app.calls[0].url.endsWith('/auth/v1/user'));
  }
});

test('Auth unauthorized and forbidden responses still deny the session',async()=>{
  for(const authStatus of [401,403]) {
    const app=setup({authStatus});
    const response=await app.handler(body('search',{provider:'apify',name:'Runner Example'}));
    assert.equal(response.status,401,`Auth ${authStatus} denies user access`);
    assert.deepEqual(await response.json(),{error:'Sessão expirada. Entre novamente.'});
    assert.equal(app.calls.length,1);
    assert.ok(app.calls[0].url.endsWith('/auth/v1/user'));
  }
});

test('search and detail preserve the selected public result with a user-bound reference',async()=>{
  const app=setup();
  const found=await (await app.handler(body('search',{provider:'apify',name:'runner example'}))).json();
  assert.equal(found.items.length,1);
  assert.equal(found.items[0].name,fixture.entryName);
  assert.equal(found.items[0].sourceId,'hyrox:8:HPRO_TEST:RESULT_TEST');
  const reference=found.items[0].reference;
  const detail=await app.handler(body('detail',{provider:'apify',reference}));
  assert.equal(detail.status,200);
  const data=await detail.json();
  assert.equal(data.result.total,'1:23:59');
  assert.equal(data.result.legs.run_8,'04:00');
  assert.equal(data.result.legs.roxzone,'07:30');
  assert.equal(data.result.importedAt,'2026-12-04T20:00:00.000Z');
  const other=setup({user:'user-two'});
  assert.equal((await other.handler(body('detail',{reference}))).status,400);
  assert.equal(other.calls.length,1);
});

test('rejects tampered and expired references without reading a dataset',async()=>{
  const app=setup();
  const found=await (await app.handler(body('search',{provider:'apify',name:'Runner Example'}))).json();
  const reference=found.items[0].reference;
  const count=app.calls.length;
  assert.equal((await app.handler(body('detail',{reference:'a'+reference}))).status,400);
  app.setTime(fixedTime+3600001);
  assert.equal((await app.handler(body('detail',{reference}))).status,400);
  assert.equal(app.calls.length,count+2);
});

test('official URLs are matched by season, race and result ID; arbitrary URLs never fetched',async()=>{
  const app=setup();
  const found=await (await app.handler(body('search',{provider:'apify',url:source}))).json();
  assert.equal(found.items.length,1);
  const wrong=await (await app.handler(body('search',{provider:'apify',url:source.replace('season-8','season-7')}))).json();
  assert.equal(wrong.items.length,0);
  const count=app.calls.length;
  assert.equal((await app.handler(body('search',{url:'https://127.0.0.1/secret'}))).status,400);
  assert.equal(app.calls.length,count+1);
  assert.ok(app.calls.every(call=>!call.url.startsWith('https://results.hyrox.com')));
});

test('missing configured dataset resolves only the fixed actor last successful run',async()=>{
  const app=setup({explicit:''});
  assert.equal((await app.handler(body('search',{provider:'apify',name:'Runner Example'}))).status,200);
  assert.ok(app.calls.some(call=>call.url===`https://api.apify.com/v2/actors/${actor}/runs/last?status=SUCCEEDED`));
  const wrong=setup({explicit:'',runActor:'unrelatedActor123'});
  assert.equal((await wrong.handler(body('search',{provider:'apify',name:'Runner Example'}))).status,404);
  assert.equal(wrong.calls.length,2);
});

test('a dataset scan limit does not incorrectly report absence from all official results',async()=>{
  const rows=Array.from({length:150},()=>({...fixture,entryName:'Someone Else'}));
  rows[120]=fixture;
  const app=setup({rows,scanLimit:'100'});
  const data=await (await app.handler(body('search',{provider:'apify',name:'Runner Example'}))).json();
  assert.equal(data.items.length,0);
  assert.equal(data.partial,true);
  assert.equal(data.scanTruncated,true);
  assert.match(data.message,/não confirma ausência/);
});

test('nonfinishers can be listed but cannot be imported as completed results',async()=>{
  const app=setup({rows:[{...fixture,resultStatus:'disqualified'}]});
  const found=await (await app.handler(body('search',{provider:'apify',name:'Runner Example'}))).json();
  assert.equal(found.items[0].eligible,false);
  assert.equal((await app.handler(body('detail',{reference:found.items[0].reference}))).status,400);
});

test('upstream auth failures are sanitized and no API response leaks the token',async()=>{
  const app=setup({responseHook:()=>json({error:'test-apify-secret'},403)});
  const response=await app.handler(body('search',{provider:'apify',name:'Runner Example'}));
  assert.equal(response.status,502);
  const text=await response.text();
  assert.ok(!text.includes('test-apify-secret'));
  assert.match(text,/credencial do Apify/);
});

test('preflight allows only known origins and paid-run actions are not exposed',async()=>{
  const app=setup();
  const response=await app.handler(new Request('https://project.example/functions/v1/hyrox-results',{method:'OPTIONS',headers:{Origin:'https://ultrahybrid.com.br'}}));
  assert.equal(response.status,204);
  assert.equal(response.headers.get('access-control-allow-origin'),'https://ultrahybrid.com.br');
  assert.equal(app.calls.length,0);
  assert.equal((await app.handler(body('start'))).status,400);
  assert.equal(app.calls.length,1);
});

test('empty and malformed dataset rows preserve the raw offset used by detail',async()=>{
  const app=setup({rows:[{},[],null,fixture]});
  const found=await (await app.handler(body('search',{provider:'apify',url:source}))).json();
  assert.equal(found.items.length,1);
  const response=await app.handler(body('detail',{reference:found.items[0].reference}));
  assert.equal(response.status,200);
  const data=await response.json();
  assert.equal(data.result.athlete,fixture.entryName);
  const datasetCalls=app.calls.filter(call=>call.url.includes('/datasets/'));
  assert.ok(datasetCalls.every(call=>call.url.includes('skipEmpty=false')&&!call.url.includes('clean=true')));
  assert.match(datasetCalls.at(-1).url,/offset=3&limit=1/);
});

test('punctuation-only names cannot enumerate a dataset',async()=>{
  const app=setup();
  const response=await app.handler(body('search',{name:'...'}));
  assert.equal(response.status,400);
  assert.equal(app.calls.length,1);
});

test('auto URL search reads HYRESULT directly without requiring or calling an Apify dataset',async()=>{
  const app=setup({explicit:'',responseHook:url=>url.startsWith('https://api.apify.com/')?json({error:'No dataset'},404):null});
  const response=await app.handler(body('search',{provider:'auto',url:directUrl}));
  assert.equal(response.status,200);
  const found=await response.json();
  assert.equal(found.provider,'hyresult');
  assert.equal(found.items.length,1);
  assert.equal(found.items[0].sourceId,'hyrox:8:HD_MEETING_TEST:RESULT_TEST');
  assert.equal(found.items[0].sourceUrl,directUrl);
  assert.equal(found.items[0].provider,'hyresult');
  const detail=await app.handler(body('detail',{provider:'auto',reference:found.items[0].reference}));
  assert.equal(detail.status,200);
  const result=(await detail.json()).result;
  assert.equal(result.total,'1:10:47');
  assert.equal(result.penaltySeconds,180);
  assert.equal(result.analysisTotalSeconds,4067);
  assert.equal(result.importedAt,'2026-12-04T20:00:00.000Z');
  assert.ok(app.calls.every(call=>!call.url.startsWith('https://api.apify.com/')));
  for(const call of app.calls.filter(call=>call.url.startsWith('https://www.hyresult.com/'))) {
    assert.deepEqual(call.init.headers,{Accept:'text/html','User-Agent':'UltraHybrid/1.0 (+https://ultrahybrid.com.br)'});
    assert.equal(call.init.redirect,'error');
    assert.equal(call.init.method,'GET');
  }
});

test('a dedicated stable reference secret enables URL imports without an Apify token',async()=>{
  const app=setup({token:'',referenceSecret:'a-dedicated-stable-private-secret'});
  const status=await (await app.handler(body('status'))).json();
  assert.equal(status.providers.find(provider=>provider.id==='hyresult').configured,true);
  assert.equal(status.providers.find(provider=>provider.id==='apify').configured,false);
  const found=await (await app.handler(body('search',{url:directUrl}))).json();
  assert.equal(found.items.length,1);
  assert.equal((await app.handler(body('detail',{reference:found.items[0].reference}))).status,200);
  const nameSearch=await app.handler(body('search',{provider:'apify',name:'Runner Example'}));
  assert.equal(nameSearch.status,503);
  assert.match((await nameSearch.json()).error,/Cole o link individual/);
  assert.ok(app.calls.every(call=>!call.url.startsWith('https://api.apify.com/')));
});

test('direct references reject altered, expired, cross-user and cross-provider selections before fetching',async()=>{
  const app=setup();
  const found=await (await app.handler(body('search',{url:directUrl}))).json();
  const reference=found.items[0].reference;
  const calls=app.calls.length;
  assert.equal((await app.handler(body('detail',{provider:'apify',reference}))).status,400);
  assert.equal((await app.handler(body('detail',{reference:'a'+reference}))).status,400);
  assert.equal(app.calls.length,calls+2);
  const other=setup({user:'user-two'});
  assert.equal((await other.handler(body('detail',{reference}))).status,400);
  assert.equal(other.calls.length,1);
  app.setTime(fixedTime+3600001);
  assert.equal((await app.handler(body('detail',{reference}))).status,400);
  assert.equal(app.calls.length,calls+3);
});

test('detail detects a material change since direct search instead of silently importing changed data',async()=>{
  let changed=false;
  const app=setup({responseHook:url=>{
    if(!changed || !url.startsWith('https://www.hyresult.com/'))return null;
    const props=hyresultProps();props.find(prop=>prop.station==='t_r4').time++;
    return new Response(hyresultHtml(props),{headers:{'content-type':'text/html'}});
  }});
  const found=await (await app.handler(body('search',{url:directUrl}))).json();
  changed=true;
  const response=await app.handler(body('detail',{reference:found.items[0].reference}));
  assert.equal(response.status,409);
  assert.match((await response.json()).error,/dados da fonte mudaram/);
});

test('explicit Apify name search with no dataset guides users to the direct source',async()=>{
  const app=setup({explicit:'',responseHook:url=>url.startsWith('https://api.apify.com/')?json({error:'No dataset'},404):null});
  const response=await app.handler(body('search',{provider:'apify',name:'Runner Example'}));
  assert.equal(response.status,404);
  assert.match((await response.json()).error,/Cole o link individual/);
  assert.ok(app.calls.every(call=>!call.url.startsWith('https://www.hyresult.com/')));
});

test('long valid official links survive a bounded signed reference without embedding the draft',async()=>{
  const app=setup();
  const url=directUrl+'&navigation='+('a'.repeat(3500));
  const found=await (await app.handler(body('search',{url}))).json();
  assert.equal(found.items.length,1);
  assert.ok(found.items[0].reference.length<8192);
  const payload=JSON.parse(Buffer.from(found.items[0].reference.split('.')[0],'base64url').toString('utf8'));
  assert.equal(payload.provider,'hyresult');
  assert.equal(typeof payload.digest,'string');
  assert.equal(payload.result,undefined);
  assert.equal((await app.handler(body('detail',{reference:found.items[0].reference}))).status,200);
});

test('auto name search uses public HYRESULT without any Apify token or dataset and keeps secrets off the public request',async()=>{
  const app=setup({token:'',referenceSecret:'stable-private-signing-key',explicit:''});
  const status=await (await app.handler(body('status'))).json();
  assert.deepEqual(status.providers.find(x=>x.id==='hyresult').supports,['name','url']);
  assert.equal(status.providers.find(x=>x.id==='hyresult').configured,true);
  const response=await app.handler(body('search',{name:'Runner Example'}));
  assert.equal(response.status,200);
  const found=await response.json();
  assert.equal(found.provider,'hyresult');assert.equal(found.items.length,1);
  assert.equal(found.items[0].resultId,'RESULT_TEST');assert.equal(found.items[0].sourceSeason,'8');
  assert.equal(found.items[0].profileName,'Runner Example');
  assert.equal(found.items[0].sourceUrl,'');assert.equal(found.partial,true);
  const reference=found.items[0].reference;
  const payload=JSON.parse(Buffer.from(reference.split('.')[0],'base64url').toString('utf8'));
  assert.equal(payload.kind,'name');assert.equal(payload.provider,'hyresult');assert.equal(payload.selection.profile.slug,'runner-example');
  assert.equal(payload.result,undefined);
  const detail=await app.handler(body('detail',{provider:'hyresult',reference}));
  assert.equal(detail.status,200);
  const data=await detail.json();
  assert.equal(data.result.sourceId,'hyrox:8:HD_MEETING_TEST:RESULT_TEST');
  assert.equal(data.result.legs.roxzone,'04:39');assert.equal(data.result.importedAt,'2026-12-04T20:00:00.000Z');
  assert.ok(!JSON.stringify(found).includes('stable-private-signing-key'));
  assert.ok(app.calls.every(call=>!call.url.startsWith('https://api.apify.com/')));
  assert.ok(app.calls.filter(call=>call.url.startsWith('https://www.hyresult.com/')).every(call=>
    call.init.method==='GET'&&call.init.redirect==='error'&&!call.init.headers.Authorization&&!call.init.headers.apikey&&!call.init.headers.Cookie));
});

test('name selections are signed, user-bound, provider-bound and expiring before public detail requests',async()=>{
  const app=setup();
  const found=await (await app.handler(body('search',{provider:'auto',name:'Runner Example'}))).json();
  const reference=found.items[0].reference,count=app.calls.length;
  assert.equal((await app.handler(body('detail',{reference:'a'+reference}))).status,400);
  assert.equal((await app.handler(body('detail',{provider:'apify',reference}))).status,400);
  assert.equal(app.calls.length,count+2);
  const other=setup({user:'other-user'});
  assert.equal((await other.handler(body('detail',{reference}))).status,400);assert.equal(other.calls.length,1);
  app.setTime(fixedTime+3600001);
  assert.equal((await app.handler(body('detail',{reference}))).status,400);assert.equal(app.calls.length,count+3);
});

test('homonymous profiles produce selectable distinct results instead of automatically choosing the first athlete',async()=>{
  const profiles=[{name:'Runner Example',slug:'runner-example',url:'https://www.hyresult.com/athlete/runner-example'},
    {name:'Runner Example',slug:'runner-example-2',url:'https://www.hyresult.com/athlete/runner-example-2'}];
  const app=setup({responseHook:url=>{
    if(url.includes('/search?'))return new Response(hyresultSearchHtml('Runner Example',profiles),{headers:{'content-type':'text/html'}});
    if(url===profiles[1].url){const props=hyresultProfileProps(profiles[1]);props[1].races[0].idp='RESULT_OTHER';props[1].races[0].team.forEach(x=>{x.idp='RESULT_OTHER';});return new Response(hyresultHtml(props),{headers:{'content-type':'text/html'}});}
  }});
  const found=await (await app.handler(body('search',{provider:'hyresult',name:'Runner Example'}))).json();
  assert.equal(found.items.length,2);assert.equal(found.profiles,2);
  assert.notEqual(found.items[0].reference,found.items[1].reference);
  assert.deepEqual(new Set(found.items.map(x=>x.profileUrl)),new Set(profiles.map(x=>x.url)));
  assert.match(found.message,/nomes iguais/i);
});

test('name detail rejects changed public identity or summary and never imports another profile result',async()=>{
  let changed=false;
  const app=setup({responseHook:url=>{
    if(!changed||!url.includes('/result/'))return null;
    const props=hyresultProps();props[0].athletes[0].slug='unrelated-runner';
    return new Response(hyresultHtml(props),{headers:{'content-type':'text/html'}});
  }});
  const found=await (await app.handler(body('search',{provider:'auto',name:'Runner Example'}))).json();changed=true;
  const detail=await app.handler(body('detail',{reference:found.items[0].reference}));
  assert.equal(detail.status,409);assert.match((await detail.json()).error,/perfil selecionado/);
});

test('public name-source failure is sanitized and does not silently fall back to Apify',async()=>{
  const app=setup({responseHook:url=>url.includes('/search?')?new Response('secret-private-upstream-response',{status:403,headers:{'content-type':'text/html'}}):null});
  const response=await app.handler(body('search',{provider:'auto',name:'Runner Example'}));
  assert.equal(response.status,502);assert.ok(!(await response.text()).includes('secret-private'));
  assert.ok(app.calls.every(call=>!call.url.startsWith('https://api.apify.com/')));
});
