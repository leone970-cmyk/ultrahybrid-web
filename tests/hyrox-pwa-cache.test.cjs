'use strict';

const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const dir = path.join(__dirname,'..');
const source = fs.readFileSync(path.join(dir,'sw.js'),'utf8');
const html = fs.readFileSync(path.join(dir,'index.html'),'utf8');
const packageKey = 'bp-site-v2';
const scope = 'https://example.test/ultra/';
const asset = name => new URL(name,scope).href;
const names = ['hyrox-team-strategy.2bf42277.js','hyrox-planner-ui.a1920f51.js'];
const documentWith = (...files) => '<!DOCTYPE html>'+files.map(file=>'<script src="'+file+'"></script>').join('');
class Reply {
  constructor(body, type='text/html', status=200) {
    this.body=body; this.mime=type; this.status=status;
    this.type='basic'; this.ok=status>=200 && status<300; this.redirected=false;
    this.headers={get:key=>key.toLowerCase()==='content-type'?type:null};
  }
  clone(){return new Reply(this.body,this.mime,this.status);}
  async text(){return this.body;}
}
function worker(){
  const handlers=new Map(), cachesByName=new Map(), requests=[], remote=new Map();
  const state={online:true,claimed:false,skipped:false};
  const key=input=>typeof input==='string'?input:input.url;
  const cache={
    async open(name){
      if(!cachesByName.has(name))cachesByName.set(name,new Map());
      const values=cachesByName.get(name);
      return {async match(u){return values.get(key(u))?.clone();},async put(u,r){values.set(key(u),r.clone());}};
    },
    keys:async()=>[...cachesByName.keys()],
    delete:async(name)=>cachesByName.delete(name)
  };
  class Request {constructor(url,opts={}){this.url=key(url);Object.assign(this,opts);}}
  const fetch=async(q,opts={})=>{
    const url=key(q);
    requests.push({url,cache:opts.cache||q.cache});
    if(!state.online)throw Error('offline');
    const value=remote.get(url);
    if(!value)return new Reply('missing','text/plain',404);
    return typeof value==='function'?value():value.clone();
  };
  vm.runInNewContext(source,{self:{registration:{scope},location:{origin:new URL(scope).origin},
    addEventListener:(name,fn)=>handlers.set(name,fn),clients:{claim:()=>{state.claimed=true;}},
    skipWaiting:()=>{state.skipped=true;}},URL,Request,fetch,caches:cache,
    setTimeout:(fn,ms)=>setTimeout(fn,Math.min(ms,50)),clearTimeout});
  function dispatch(event,request){
    const tasks=[];let response;
    handlers.get(event)({request,waitUntil:p=>tasks.push(p),respondWith:p=>{response=p;}});
    return {response,done:Promise.all(tasks)};
  }
  const get=(url,mode='cors',method='GET')=>dispatch('fetch',{url,method,mode});
  const c=()=>cache.open(packageKey);
  return {state,requests,remote,cache,c,get,dispatch};
}

test('the scripts loaded by HTML exist under content-revision URLs and keep legacy paths',()=>{
  for(const name of names){
    const [,stem,hash]=name.match(/^(.*)\.([a-f0-9]{8})\.js$/);
    const immutable=fs.readFileSync(path.join(dir,name)),legacy=fs.readFileSync(path.join(dir,stem+'.js'));
    const digest=createHash('sha1').update('blob '+immutable.length+'\0').update(immutable).digest('hex');
    assert.equal(digest.slice(0,8),hash);
    assert.deepEqual(immutable,legacy);
    assert.ok(html.includes('<script src="'+name+'"></script>'));
    assert.ok(!html.includes('<script src="'+stem+'.js"></script>'));
    assert.ok(source.includes(name));
  }
  assert.match(html,/register\("sw\.js",\{scope:"\.\/",updateViaCache:"none"\}\)/);
});

test('navigation and hosted scripts revalidate the HTTP cache and retain the exact shell for offline use',async()=>{
  const w=worker(), c=await w.c(); const current=documentWith(...names);
  w.remote.set(scope,new Reply(current));
  for(const name of names)w.remote.set(asset(name),new Reply(name,'text/javascript'));
  w.remote.set(asset('hyrox-planner-ui.js'),new Reply('legacy','text/javascript'));
  await w.dispatch('install').done;assert.ok(w.state.skipped);
  for(const name of [scope,...names.map(asset)])assert.ok(await c.match(name));
  const created=w.get(scope,'navigate');
  assert.equal((await created.response).body,current);await created.done;
  const js=w.get(asset(names[0]));assert.equal((await js.response).body,names[0]);await js.done;
  assert.ok(w.requests.filter(r=>r.url===scope||names.map(asset).includes(r.url)).every(r=>r.cache==='no-cache'));
  const foreign=await w.cache.open('bp-site-account-data');await foreign.put('prefs',new Reply('sentinel'));
  await w.dispatch('activate').done;assert.ok(w.state.claimed);
  assert.equal((await foreign.match('prefs')).body,'sentinel');
  w.state.online=false;
  for(const [url,mode,expected] of [[scope,'navigate',current],[asset('index.html'),'navigate',current],
    [asset(names[0]),'cors',names[0]],[asset(names[1]),'cors',names[1]],[asset('hyrox-planner-ui.js'),'cors','legacy']]){
    const event=w.get(url,mode);assert.equal((await event.response).body,expected);await event.done;
  }
  const missing=w.get(asset('hyrox-planner-ui.12345678.js'));
  await assert.rejects(missing.response,/offline/);await missing.done;
});

test('an incomplete new release cannot replace the last complete offline shell; at slow speeds the exact cached version opens',async()=>{
  const w=worker(), c=await w.c(),oldName='hyrox-planner-ui.12345678.js';
  const old=documentWith(oldName),current=documentWith(...names);
  await c.put(scope,new Reply(old));await c.put(asset(oldName),new Reply('old','text/javascript'));
  w.remote.set(scope,new Reply(current));w.remote.set(asset(names[0]),new Reply('new team','application/javascript'));
  w.remote.set(asset(names[1]),new Reply('<html>missing</html>'));
  const attempt=w.get(scope,'navigate');await attempt.response;await attempt.done;
  assert.equal((await c.match(scope)).body,old);
  assert.equal(await c.match(asset(names[1])),undefined);
  w.state.online=false;
  const offline=w.get(scope,'navigate');assert.equal((await offline.response).body,old);await offline.done;
  w.state.online=true;
  let release;w.remote.set(asset(oldName),()=>new Promise(resolve=>{release=resolve;}));
  const slow=w.get(asset(oldName));assert.equal((await slow.response).body,'old');
  release(new Reply('revalidated','application/javascript'));await slow.done;
  assert.equal((await c.match(asset(oldName))).body,'revalidated');
});

test('private URLs, JSON, API requests and POSTs stay outside the cache; a query does not overwrite the public home',async()=>{
  const w=worker(),c=await w.c();await c.put(scope,new Reply('public'));
  for(const [url,mode,method] of [[asset('profile.JSON?v=1'),'navigate','GET'],
    [asset('hyrox-planner-ui.js?token=fake'),'cors','GET'],
    [asset('config.js'),'cors','POST'],
    ['https://example.test/elsewhere/hyrox-planner-ui.12345678.js','cors','GET'],
    ['https://api.example.test/athlete','cors','GET']]){
    const event=w.get(url,mode,method);assert.equal(event.response,undefined);await event.done;
  }
  const query=scope+'?code=example';w.remote.set(query,new Reply('callback'));
  const nav=w.get(query,'navigate');assert.equal((await nav.response).body,'callback');await nav.done;
  assert.equal((await c.match(scope)).body,'public');assert.equal(await c.match(query),undefined);
});
