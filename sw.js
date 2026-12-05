// Black Panther: service worker.
// 1) Site guardado no aparelho para abrir sem internet: as páginas (index.html, banco.html) e o config.js vão pela rede
//    primeiro (versão nova sempre que tem internet) e, sem internet ou com a rede travada, saem da cópia guardada.
//    As bibliotecas fixas (React, Supabase, fontes do Google) ficam guardadas e saem da cópia.
//    Nunca guarda dados: chamadas ao Supabase, Strava, IA, imagens de outros sites e qualquer .json passam direto pela rede.
//    App instalado (UltraHybrid): o manifesto vai pela rede primeiro; os ícones têm nome com versão (uh-…-v1.png) e
//    saem da cópia (ícone novo = nome novo, então nunca fica preso no antigo).
// 2) Avisos do cronômetro: tocar no aviso volta para a aba do app que mandou.
const V='bp-site-v2'; // Cache público compartilhado com as versões anteriores do app.
const SCOPE=self.registration.scope;   // https://ultrahybrid.com.br/ ou https://leone970-cmyk.github.io/black-panther/
const ROOT=new URL(SCOPE).pathname;
const HOME=new URL('./',SCOPE).href,BANCO=new URL('banco.html',SCOPE).href,CONFIG=new URL('config.js',SCOPE).href;
const MANIFEST=new URL('manifest.webmanifest',SCOPE).href;
const STRATEGY=['hyrox-strategy.js','hyrox-strategy-ui.js','hyrox-team-strategy.js','hyrox-planner-ui.js'].map(file=>new URL(file,SCOPE).href);
const RELEASE_SCRIPTS=['hyrox-team-strategy.2bf42277.js','hyrox-planner-ui.bef0429f.js'].map(file=>new URL(file,SCOPE).href);
const RELEASE_NAME=/^hyrox-(?:team-strategy|planner-ui)\.[a-f0-9]{8,40}\.js$/;
const ICONS=['uh-icon-192-v1.png','uh-icon-512-v1.png','uh-maskable-192-v1.png','uh-maskable-512-v1.png','uh-apple-180-v1.png','uh-favicon-32-v1.png','uh-favicon-16-v1.png','uh-favicon-v1.ico'].map(f=>new URL(f,SCOPE).href);
const ICON_RX=/^(uh-[a-z0-9-]+\.(png|ico)|favicon\.ico)$/;
const LIBS=['https://unpkg.com/react@18.3.1/umd/react.production.min.js','https://unpkg.com/react-dom@18.3.1/umd/react-dom.production.min.js','https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.117.2'];
const LIB_HOSTS=['unpkg.com','cdn.jsdelivr.net','fonts.googleapis.com','fonts.gstatic.com'];

const okPage=r=>r&&r.ok&&!r.redirected&&r.type==='basic';
async function keep(key,res){try{const c=await caches.open(V);await c.put(key,res);}catch(e){}}

function isReleaseScript(url){
  return url.origin===self.location.origin && !url.search && url.pathname.startsWith(ROOT) &&
    RELEASE_NAME.test(url.pathname.slice(ROOT.length));
}
function isScriptResponse(response){
  return okPage(response) && /javascript|ecmascript/i.test(response.headers.get('Content-Type')||'');
}
async function keepPage(cache,page){
  const html=await page.clone().text();
  const urls=new Set();
  for(const tag of html.matchAll(/<script\b[^>]*?\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi)){
    const url=new URL(tag[1],SCOPE);
    if(isReleaseScript(url))urls.add(url.href);
  }
  // Só substitui a página offline depois de guardar os scripts que ela solicita.
  await Promise.all([...urls].map(url=>ensureScript(cache,url)));
  await cache.put(HOME,page);
}
async function ensureScript(cache,url){
  if(await cache.match(url))return;
  const script=await fetch(new Request(url,{cache:'no-cache'}));
  if(!isScriptResponse(script))throw new Error('Script indisponível');
  await cache.put(url,script);
}
self.addEventListener('install',e=>{e.waitUntil((async()=>{
  const c=await caches.open(V);
  await Promise.all([
    fetch(new Request(HOME,{cache:'no-cache'})).then(r=>okPage(r)?keepPage(c,r):null).catch(()=>null),
    ...[BANCO,CONFIG,MANIFEST,...STRATEGY].map(u=>fetch(new Request(u,{cache:'no-cache'})).then(r=>okPage(r)?c.put(u,r):null).catch(()=>null)),
    ...ICONS.map(u=>c.match(u).then(h=>h||fetch(u).then(r=>okPage(r)?c.put(u,r):null)).catch(()=>null)),
    ...LIBS.map(u=>c.match(u).then(h=>h||fetch(new Request(u,{mode:'cors',credentials:'omit'})).then(r=>r.ok?c.put(u,r):null)).catch(()=>null))]);
  await Promise.all(RELEASE_SCRIPTS.map(url=>ensureScript(c,url).catch(()=>null)));
  await self.skipWaiting();
})());});
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));

// A navegação e os scripts revalidam o cache HTTP. A cópia offline usa a URL exata da versão.
function netFirst(event,key,ms,write=true){
  const network=fetch(event.request,{cache:'no-cache'});
  const cache=caches.open(V);
  event.waitUntil(network.then(async response=>{
    if(!write||!okPage(response))return;
    const copy=response.clone(),target=await cache;
    if(key===HOME){await keepPage(target,copy);return;}
    if(isReleaseScript(new URL(key))&&!isScriptResponse(copy))return;
    await target.put(key,copy);
  }).catch(()=>{}));
  return cache.then(c=>c.match(key)).then(hit=>{
    if(!hit)return network;
    return new Promise(resolve=>{
      const timer=setTimeout(()=>resolve(hit),ms);
      network.then(r=>{clearTimeout(timer);resolve(r.ok||r.type==='opaqueredirect'?r:hit);},
        ()=>{clearTimeout(timer);resolve(hit);});
    });
  });
}

// ícone com versão no nome: cópia guardada primeiro (mesmo site)
async function iconFirst(req){
  const c=await caches.open(V),hit=await c.match(req.url,{ignoreSearch:true});if(hit)return hit;
  const r=await fetch(req);if(okPage(r))keep(req.url,r.clone());return r;
}
// biblioteca com versão fixa: cópia guardada primeiro; se não tem, busca (com CORS, para não guardar resposta opaca)
async function cacheFirst(req){
  const c=await caches.open(V),hit=await c.match(req.url);if(hit)return hit;
  try{const r=await fetch(new Request(req.url,{mode:'cors',credentials:'omit'}));if(r.ok)keep(req.url,r.clone());return r;}
  catch(e){return fetch(req);}
}
self.addEventListener('fetch',e=>{
  const req=e.request;if(req.method!=='GET')return;let u;try{u=new URL(req.url);}catch(x){return;}
  if(/\.json$/i.test(u.pathname))return;   // dados nunca entram na cópia
  if(u.origin===self.location.origin){
    if(req.mode==='navigate'){
      const p=u.pathname,key=p===ROOT||p===ROOT+'index.html'?HOME:p===ROOT+'banco.html'?BANCO:null;
      if(key)e.respondWith(netFirst(e,key,4000,!u.search));
      return;
    }
    if(u.search)return;
    if(u.pathname===ROOT+'config.js')e.respondWith(netFirst(e,CONFIG,3000));
    else if(STRATEGY.includes(u.href)||isReleaseScript(u))e.respondWith(netFirst(e,u.href,3000));
    else if(u.pathname===ROOT+'manifest.webmanifest')e.respondWith(netFirst(e,MANIFEST,3000));
    else if(u.pathname.startsWith(ROOT)&&ICON_RX.test(u.pathname.slice(ROOT.length)))e.respondWith(iconFirst(req));
    return;
  }
  const lib=LIB_HOSTS.includes(u.hostname)&&(u.hostname.startsWith('fonts.')||/@\d/.test(u.pathname));
  if(lib)e.respondWith(cacheFirst(req));
});

// tocar no aviso: volta para a aba do app que mandou (nunca a tela da TV), ou abre o app se a aba foi fechada
function bpPick(cs,url,scope){
  const app=c=>c.url.startsWith(scope)&&!/[?&]tv(=|&|$)/.test(c.url);
  return cs.find(c=>c.url.split('#')[0]===url&&app(c))||cs.find(c=>app(c)&&c.focused)||cs.find(app)||null;
}
self.addEventListener('notificationclick',e=>{
  e.notification.close();
  const scope=self.registration.scope;let url=(e.notification.data&&e.notification.data.url)||scope;
  if(typeof url!=='string'||!url.startsWith(scope)||/[?&]tv(=|&|$)/.test(url))url=scope;
  e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(cs=>{
    const c=bpPick(cs,url,scope);
    if(c&&'focus' in c)return c.focus();
    if(self.clients.openWindow)return self.clients.openWindow(url);
  }));
});
