import { approvedRaceURL, extractRace } from './race-metadata.mjs';
import { createBackgroundSync, sanitizeRegistrationDiagnostics, isStravaWebhookPath } from './background-sync.mjs';
const env=(key:string)=>Deno.env.get(key)||'';
const base=env('SUPABASE_URL'),app=env('APP_URL');
// Chaves do Supabase: aceita as novas (sb_secret_/sb_publishable_) e as antigas (service_role/anon), que saem de uso no fim de 2026.
const fromJSON=(name:string)=>{try{const j=JSON.parse(env(name)||'{}');return String(j.default||Object.values(j)[0]||'');}catch{return '';}};
const serverKeys=[fromJSON('SUPABASE_SECRET_KEYS'),env('SUPABASE_SERVICE_ROLE_KEY')].filter(Boolean);
const publicKey=fromJSON('SUPABASE_PUBLISHABLE_KEYS')||env('SUPABASE_ANON_KEY');
let keyIx=0;
const keyHeaders=(k:string):Record<string,string>=>k.startsWith('sb_')?{apikey:k}:{apikey:k,Authorization:'Bearer '+k};
async function serverFetch(path:string,init:{method?:string,body?:string,headers?:Record<string,string>}={}){
 for(let i=keyIx;i<serverKeys.length;i++){
  const r=await fetch(base+path,{method:init.method||'GET',body:init.body,headers:{...keyHeaders(serverKeys[i]),...(init.headers||{})},signal:AbortSignal.timeout(15000)});
  if(r.status===401&&i+1<serverKeys.length){keyIx=i+1;continue;}// chave recusada (ex.: chaves antigas desligadas): tenta a outra
  return r;
 }
 throw new Error('Chave do servidor ausente.');
}
const whoIs=(auth:string)=>fetch(base+'/auth/v1/user',{headers:{apikey:publicKey||serverKeys[0]||'',Authorization:auth},signal:AbortSignal.timeout(10000)});
// endereços do app que podem chamar a função: o APP_URL (celular, github.io) e o painel do computador (ultrahybrid.com.br). Opcional: segredo APP_ORIGINS com outros, separados por vírgula.
const APP_ORIGINS=(appOrigin:string)=>[appOrigin,'https://leone970-cmyk.github.io','https://ultrahybrid.com.br','https://www.ultrahybrid.com.br',...String(Deno.env.get('APP_ORIGINS')||'').split(',').map(s=>s.trim()).filter(Boolean).map(u=>{try{return new URL(u).origin;}catch{return '';}})].filter(Boolean);
const corsFor=(req:Request,appOrigin:string)=>({'Access-Control-Allow-Origin':appOrigin,'Access-Control-Allow-Headers':(req.headers.get('access-control-request-headers')||'authorization, x-client-info, apikey, content-type, x-retry-count').slice(0,500),'Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Max-Age':'600','Vary':'Origin, Access-Control-Request-Headers'});
const clientId=env('STRAVA_CLIENT_ID'),secret=env('STRAVA_CLIENT_SECRET');
const encoder=new TextEncoder(),decoder=new TextDecoder();
const b64=(bytes:Uint8Array)=>btoa(String.fromCharCode(...bytes));
const un64=(value:string)=>Uint8Array.from(atob(value),c=>c.charCodeAt(0));
// Chave dos tokens do Strava: TOKEN_ENCRYPTION_KEY (32 bytes em Base64) se existir; senão é derivada da chave de servidor do Supabase (ninguém precisa criar nem copiar).
// Se a chave de servidor for trocada, os alunos só precisam conectar o Strava de novo.
let cachedKey:CryptoKey|null=null;
async function cipherKey(){
 if(cachedKey)return cachedKey;
 const own=env('TOKEN_ENCRYPTION_KEY'),master=serverKeys[0];
 if(!own&&!master)throw new Error('Conexão não configurada.');
 const raw=own?un64(own):new Uint8Array(await crypto.subtle.sign('HMAC',await crypto.subtle.importKey('raw',encoder.encode(master),{name:'HMAC',hash:'SHA-256'},false,['sign']),encoder.encode('black-panther/strava-tokens/v1')));
 if(raw.length!==32)throw new Error('Conexão não configurada.');
 cachedKey=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt']);return cachedKey;
}
async function seal(value:unknown){const iv=crypto.getRandomValues(new Uint8Array(12)),body=await crypto.subtle.encrypt({name:'AES-GCM',iv},await cipherKey(),encoder.encode(JSON.stringify(value)));return b64(iv)+'.'+b64(new Uint8Array(body));}
async function unseal(value:string){const [iv,body]=value.split('.');return JSON.parse(decoder.decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:un64(iv)},await cipherKey(),un64(body))));}
async function hash(value:string){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(value))),b=>b.toString(16).padStart(2,'0')).join('');}
async function database(path:string,method='GET',body?:unknown,prefer='return=representation'){const r=await serverFetch('/rest/v1/'+path,{method,headers:{'Content-Type':'application/json',Prefer:prefer},body:body===undefined?undefined:JSON.stringify(body)});if(!r.ok)throw new Error('Não foi possível guardar a conexão.');return r.status===204?[]:await r.json();}
const integrationError=(code:string,message:string)=>Object.assign(new Error(message),{code});
const reconnectError=()=>integrationError('reauthorization_required','A autorização do Strava expirou ou não foi aceita. Conecte novamente.');
const transientError=()=>integrationError('temporarily_unavailable','A conexão está temporariamente indisponível. Tente novamente.');
const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const first=(value:any)=>Array.isArray(value)?value[0]:value;
async function tokenRequest(fields:Record<string,string>){
 let r:Response;
 try{r=await fetch('https://www.strava.com/oauth/token',{method:'POST',body:new URLSearchParams({client_id:clientId,client_secret:secret,...fields}),redirect:'error',signal:AbortSignal.timeout(15000)});}catch{throw transientError();}
 if(!r.ok){if([400,401,403].includes(r.status))throw reconnectError();throw transientError();}
 let t:any;try{t=await r.json();}catch{throw transientError();}
 if(typeof t.access_token!=='string'||!t.access_token||typeof t.refresh_token!=='string'||!t.refresh_token||!Number.isFinite(Number(t.expires_at)))throw transientError();
 return t;
}
async function storeToken(user:string,t:any){await database('integration_strava_tokens?on_conflict=user_id','POST',{user_id:user,credentials:await seal({access_token:t.access_token,refresh_token:t.refresh_token,expires_at:t.expires_at}),updated_at:new Date().toISOString()},'resolution=merge-duplicates,return=representation');}
const readToken=async(user:string)=>first(await database('integration_strava_tokens?user_id=eq.'+encodeURIComponent(user)+'&select=credentials,updated_at'));
async function decodeToken(row:any){
 if(!row?.credentials)throw reconnectError();
 let token:any;try{token=await unseal(row.credentials);}catch{throw reconnectError();}
 if(typeof token.access_token!=='string'||typeof token.refresh_token!=='string'||!Number.isFinite(Number(token.expires_at)))throw reconnectError();
 return token;
}
async function tokenFor(user:string,options:{forceRefresh?:boolean}={}){
 const initial=await readToken(user),initialToken=await decodeToken(initial);
 if(!options.forceRefresh&&Number(initialToken.expires_at)>Date.now()/1000+60)return initialToken;
 const acquired=first(await database('rpc/integration_sync_lock_token','POST',{p_user_id:user}));
 const lease=typeof acquired==='string'?acquired:acquired?.integration_sync_lock_token;
 if(!uuid(lease))throw integrationError('token_refresh_busy','A conexão está sendo atualizada. Tente novamente em instantes.');
 try{
  // Re-read after the database lock: another request may already have renewed it.
  const current=await readToken(user),token=await decodeToken(current);
  const fresh=Number(token.expires_at)>Date.now()/1000+60;
  if(fresh&&(!options.forceRefresh||current.credentials!==initial.credentials))return token;
  const refreshed=await tokenRequest({grant_type:'refresh_token',refresh_token:token.refresh_token});
  const replacement=await seal({access_token:refreshed.access_token,refresh_token:refreshed.refresh_token,expires_at:refreshed.expires_at});
  // OAuth reconnection or deletion can occur while the remote refresh is in flight.
  // A CAS PATCH never recreates a deleted token or overwrites a newer authorization.
  const changed=await database('integration_strava_tokens?user_id=eq.'+encodeURIComponent(user)+'&credentials=eq.'+encodeURIComponent(current.credentials)+'&select=user_id','PATCH',{credentials:replacement,updated_at:new Date().toISOString()});
  if(Array.isArray(changed)&&changed.length===1)return refreshed;
  const latest=await decodeToken(await readToken(user));
  if(Number(latest.expires_at)<=Date.now()/1000+60)throw integrationError('token_refresh_busy','A conexão está sendo atualizada. Tente novamente em instantes.');
  return latest;
 }finally{
  // An unlock failure must not expose credentials or discard a completed refresh;
  // the server-side lease will expire and can only be removed by its own token.
  try{await database('rpc/integration_sync_unlock_token','POST',{p_user_id:user,p_lease_token:lease});}catch{/* lease expiry recovers the lock */}
 }
}
async function secretMatches(expected:unknown,received:unknown){
 if(typeof expected!=='string'||expected.length<16||typeof received!=='string'||received.length>512)return false;
 const [a,b]=await Promise.all([hash(expected),hash(received)]);let difference=0;
 for(let i=0;i<a.length;i++)difference|=a.charCodeAt(i)^b.charCodeAt(i);
 return difference===0;
}
const background=createBackgroundSync({db:database,fetch,now:Date.now,baseUrl:base+'/functions/v1/athlete-integrations',clientId,clientSecret:secret,tokenFor});
async function bootstrapLegacyConnections(config:any){
 const summary={connected:0,deferred:0};
 if(config.next_activity_at&&Date.parse(config.next_activity_at)>Date.now())return summary;
 const [tokens,connections]=await Promise.all([
  database('integration_strava_tokens?select=user_id,updated_at&order=user_id.asc&limit=1000'),
  database('integration_sync_connections?select=user_id&limit=1000'),
 ]);
 const known=new Set((Array.isArray(connections)?connections:[]).map((row:any)=>row.user_id));
 // Existing token ownership is resolved only on the server. No athlete/profile
 // payload is returned to the worker caller or to logs. Existing mappings are kept.
 const missing=(Array.isArray(tokens)?tokens:[]).filter((row:any)=>uuid(row.user_id)&&!known.has(row.user_id));
 // Rotate the bounded bootstrap batch so two stale credentials cannot starve
 // every other legacy connection across successive minute-based worker runs.
 const offset=missing.length?(Math.floor(Date.now()/60000)*2)%missing.length:0;
 const candidates=Array.from({length:Math.min(2,missing.length)},(_,index)=>missing[(offset+index)%missing.length]);
 for(const row of candidates){
  try{
   let token=await tokenFor(row.user_id);
   const getAthlete=(access:string)=>fetch('https://www.strava.com/api/v3/athlete',{headers:{Authorization:'Bearer '+access},redirect:'error',signal:AbortSignal.timeout(12000)});
   let r=await getAthlete(token.access_token);
   if(r.status===401){token=await tokenFor(row.user_id,{forceRefresh:true});r=await getAthlete(token.access_token);}
   if(r.status===429){
    let resume=(Math.floor(Date.now()/900000)+1)*900000+1000;
    for(const prefix of ['x-ratelimit','x-readratelimit']){
     const limits=(r.headers.get(prefix+'-limit')||'').split(',').map(Number),usage=(r.headers.get(prefix+'-usage')||'').split(',').map(Number);
     if(limits.length===2&&usage.length===2&&limits[1]>0&&usage[1]>=limits[1])resume=(Math.floor(Date.now()/86400000)+1)*86400000+1000;
    }
    const retryAt=new Date(resume).toISOString();await database('integration_sync_config?id=eq.1&or=(next_activity_at.is.null,next_activity_at.lt.'+encodeURIComponent(retryAt)+')','PATCH',{next_activity_at:retryAt});
    summary.deferred++;break;
   }
   if(!r.ok)throw transientError();
   const athlete=await r.json(),athleteId=String(athlete?.id||'');
   if(!/^[1-9][0-9]{0,19}$/.test(athleteId)||(typeof athlete.id==='number'&&!Number.isSafeInteger(athlete.id)))throw transientError();
   const authorizedAt=typeof row.updated_at==='string'&&Number.isFinite(Date.parse(row.updated_at))?new Date(row.updated_at).toISOString():new Date().toISOString();
   // The token FK prevents bootstrapping an account that was disconnected during
   // the lookup; reconnect=false cannot reactivate or replace an existing mapping.
   const mapped=first(await database('rpc/integration_sync_connect','POST',{p_user_id:row.user_id,p_athlete_id:athleteId,p_authorized_at:authorizedAt,p_reconnect:false}));
   if(mapped?.connected===true)summary.connected++;else summary.deferred++;
  }catch{summary.deferred++;}
 }
 return summary;
}
function callbackResult(status:string){const url=new URL(app);url.searchParams.set('strava',status);return Response.redirect(url.href,303);}
Deno.serve(async(req:Request)=>{
 const incoming=new URL(req.url);
 // Machine callbacks are authenticated independently and never require a user's JWT.
 if(isStravaWebhookPath(incoming.pathname)||incoming.searchParams.get('strava_webhook')==='1')return background.webhook(req);
 if(incoming.searchParams.get('sync_worker')==='1'){
  const machineReply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
  if(req.method!=='POST')return machineReply({ok:false,error:'method_not_allowed'},405);
  let authorized=false;
  try{
   const config=first(await database('integration_sync_config?id=eq.1'));
   if(!config||!await secretMatches(config.worker_secret,req.headers.get('x-sync-secret')))return machineReply({ok:false,error:'invalid_worker'},401);
   if(config.enabled!==true)return machineReply({ok:false,error:'background_disabled'},409);
   authorized=true;
   const bootstrap=await bootstrapLegacyConnections(config);
   const result:any={...await background.tick(),bootstrap};
   const count=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?value:0;
   // Persist an explicit operational projection, never activities, IDs, errors
   // from upstream, credentials, or any other fields added to the worker result.
   const summary={ok:result.ok===true,subscription:typeof result.subscription==='string'&&/^[a-z_]{1,60}$/.test(result.subscription)?result.subscription:'unknown',claimed:count(result.claimed),processed:count(result.processed),retried:count(result.retried),discarded:count(result.discarded),paused:result.paused===true,displayOnly:true,bootstrap:{connected:count(bootstrap.connected),deferred:count(bootstrap.deferred)},...sanitizeRegistrationDiagnostics(result)};
   await database('integration_sync_config?id=eq.1','PATCH',{last_tick_at:new Date().toISOString(),last_tick_summary:summary});
   return machineReply(result);
  }catch{
   const failure={ok:false,error:'sync_temporarily_unavailable'};
   if(authorized){try{await database('integration_sync_config?id=eq.1','PATCH',{last_tick_at:new Date().toISOString(),last_tick_summary:failure});}catch{/* A later authorized tick can restore observability. */}}
   return machineReply(failure,503);
  }
 }
 const origin=req.headers.get('origin'),appOrigin=app?new URL(app).origin:'',okOrigin=!!origin&&APP_ORIGINS(appOrigin).includes(origin),cors=corsFor(req,okOrigin?origin:appOrigin);
 const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{...cors,'Content-Type':'application/json','Cache-Control':'no-store'}});
 if(origin&&!okOrigin)return reply({error:'Origem não autorizada.'},403);
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers:cors});
 const callback=base+'/functions/v1/athlete-integrations?callback=1';
 if(req.method==='GET'&&incoming.searchParams.has('callback')){
  try{
   const state=incoming.searchParams.get('state');if(!state||state.length>200)throw new Error();
   const records=await database('integration_oauth_states?state_hash=eq.'+await hash(state)+'&expires_at=gt.'+encodeURIComponent(new Date().toISOString()),'DELETE');
   if(records.length!==1)throw new Error();
   const scope=(incoming.searchParams.get('scope')||'').split(/[ ,]+/);
   if(incoming.searchParams.has('error')||(!scope.includes('activity:read')&&!scope.includes('activity:read_all')))return callbackResult('denied');
   const code=incoming.searchParams.get('code');if(!code)throw new Error();
   const t=await tokenRequest({grant_type:'authorization_code',code,redirect_uri:callback}),athleteId=String(t.athlete?.id||'');
   if(!/^[1-9][0-9]{0,19}$/.test(athleteId)||(typeof t.athlete?.id==='number'&&!Number.isSafeInteger(t.athlete.id)))throw new Error();
   await storeToken(records[0].user_id,t);
   await database('rpc/integration_sync_connect','POST',{p_user_id:records[0].user_id,p_athlete_id:athleteId,p_authorized_at:new Date().toISOString(),p_reconnect:true});
   return callbackResult('connected');
  }catch{return app?callbackResult('error'):reply({error:'Conexão não configurada.'},503);}
 }
 if(req.method!=='POST')return reply({error:'Método não permitido.'},405);
 try{
  const auth=req.headers.get('Authorization')||'';if(!auth.startsWith('Bearer '))return reply({error:'Entre na sua conta.'},401);
  const userResponse=await whoIs(auth);if(!userResponse.ok)return [401,403].includes(userResponse.status)?reply({error:'Sessão expirada. Entre novamente.'},401):reply({error:'Não foi possível verificar a sessão. Tente novamente.'},503);
  const user=(await userResponse.json()).id;if(!user)return reply({error:'Sessão inválida.'},401);
  const raw=await req.text();if(raw.length>4096)return reply({error:'Solicitação muito grande.'},413);const input=JSON.parse(raw);
  if(input.action==='race-import'){
   const hosts=(env('RACE_ALLOWED_HOSTS')||'hyrox.com,www.hyrox.com,www.sympla.com.br,www.ticketsports.com.br').split(',').map(s=>s.trim().toLowerCase());
   let url=approvedRaceURL(input.url,hosts),response:Response|undefined;
   for(let n=0;n<4;n++){response=await fetch(url,{redirect:'manual',headers:{Accept:'text/html'},signal:AbortSignal.timeout(12000)});if(response.status>=300&&response.status<400){url=approvedRaceURL(new URL(response.headers.get('location')||'',url).href,hosts);continue;}break;}
   if(!response?.ok||!response.headers.get('content-type')?.includes('text/html'))throw new Error('Não foi possível ler essa página. Preencha os dados manualmente.');
   const reader=response.body?.getReader();if(!reader)throw new Error('Página vazia.');let size=0,html='';const decode=new TextDecoder();
   try{while(true){const r=await reader.read();if(r.done)break;size+=r.value.byteLength;if(size>1500000)throw new Error('Página muito grande para leitura automática.');html+=decode.decode(r.value,{stream:true});}html+=decode.decode();}finally{await reader.cancel();}
   return reply({race:extractRace(html,url.href)});
  }
  if(!app||!clientId||!secret)return reply({error:'O coach ainda precisa ativar a integração Strava.'},503);
  // Só quem tem treino (aluno) conecta o próprio Strava; assim o coach não mistura as atividades dele no treino de um aluno.
  const own=await database('athlete_data?id=eq.'+user+'&select=id');
  if(!Array.isArray(own)||!own.length)return reply({error:'O Strava é conectado pelo aluno, no app dele. Você vê os resultados que ele registrar nos treinos.'},403);
  if(input.action==='connect'){
   await cipherKey();await database('integration_oauth_states?expires_at=lt.'+encodeURIComponent(new Date().toISOString()),'DELETE');
   await database('integration_oauth_states?user_id=eq.'+user,'DELETE');const state=b64(crypto.getRandomValues(new Uint8Array(32)));
   await database('integration_oauth_states','POST',{state_hash:await hash(state),user_id:user,expires_at:new Date(Date.now()+600000).toISOString()});
   const url=new URL('https://www.strava.com/oauth/authorize');url.search=new URLSearchParams({client_id:clientId,redirect_uri:callback,response_type:'code',approval_prompt:'force',scope:'activity:read',state}).toString();return reply({url:url.href});
  }
  if(input.action==='background-cache')return reply(await background.cache(user));
  const rows=await database('integration_strava_tokens?user_id=eq.'+user+'&select=credentials');
  if(input.action==='status'){
   const state=await background.status(user);
   return reply({...state,connected:rows.length===1,automatic:rows.length===1&&state.automatic});
  }
  if(!rows.length)return reply({error:'Conecte sua conta Strava primeiro.'},409);
  if(input.action==='disconnect'){
   const token=await decodeToken(rows[0]);
   const r=await fetch('https://www.strava.com/oauth/revoke',{method:'POST',headers:{Authorization:'Basic '+btoa(clientId+':'+secret)},body:new URLSearchParams({token:token.refresh_token,token_type_hint:'refresh_token'}),redirect:'error',signal:AbortSignal.timeout(12000)});
   if(!r.ok)throw new Error('Não foi possível revogar o acesso. Tente novamente.');
   await database('integration_strava_tokens?user_id=eq.'+encodeURIComponent(user)+'&credentials=eq.'+encodeURIComponent(rows[0].credentials),'DELETE');
   const remaining=await readToken(user);return reply({connected:Boolean(remaining)});
  }
  const token=await tokenFor(user);
  if(input.action==='sync'){
   // Padrão: últimos 90 dias. Opcional: período fechado (after/before em segundos) de até 120 dias, nos últimos 3 anos, para calibrar a estimativa de prova.
   const now=Math.floor(Date.now()/1000);let after=now-90*86400,before=0;
   if(input.after!==undefined||input.before!==undefined){const a=Number(input.after),b=Number(input.before);if(!Number.isInteger(a)||!Number.isInteger(b)||a<now-3*365*86400||b<=a||b>now+86400||b-a>120*86400)return reply({error:'Período inválido.'},400);after=a;before=b;}
   const query=new URLSearchParams({per_page:'200',page:'1',after:String(after)});if(before)query.set('before',String(before));
   const r=await fetch('https://www.strava.com/api/v3/athlete/activities?'+query.toString(),{headers:{Authorization:'Bearer '+token.access_token},signal:AbortSignal.timeout(15000)});
   if(r.status===429)return reply({error:'Limite temporário do Strava. Tente novamente mais tarde.'},429);if(!r.ok)throw new Error('Não foi possível consultar o Strava. Reconecte sua conta se a autorização foi revogada.');
   const activities=(await r.json()).map((a:any)=>({id:String(a.id),name:String(a.name||'Atividade').slice(0,200),sport:a.sport_type||a.type,date:a.start_date,distance:Number(a.distance)||0,duration:Number(a.moving_time)||0,hr:Math.round(Number(a.average_heartrate)||0),latlng:Array.isArray(a.start_latlng)&&a.start_latlng.length===2&&Number.isFinite(Number(a.start_latlng[0]))?[Math.round(Number(a.start_latlng[0])*100)/100,Math.round(Number(a.start_latlng[1])*100)/100]:null,temp:Number.isFinite(Number(a.average_temp))&&a.average_temp!==null?Number(a.average_temp):null,elev:Math.round(Number(a.total_elevation_gain)||0)}));return reply({activities});
  }
  if(input.action==='activity'){
   // Detalhe de uma atividade do próprio atleta (tempo, distância e FC por ponto). Nada é guardado no servidor.
   const id=String(input.id||'');if(!/^\d{1,20}$/.test(id))return reply({error:'Atividade inválida.'},400);
   const r=await fetch('https://www.strava.com/api/v3/activities/'+id+'/streams?keys=time,distance,heartrate&key_by_type=true',{headers:{Authorization:'Bearer '+token.access_token},signal:AbortSignal.timeout(15000)});
   if(r.status===429)return reply({error:'Limite temporário do Strava. Tente novamente mais tarde.'},429);if(!r.ok)return reply({error:'O Strava não enviou o detalhe desta atividade.'},404);
   const s=await r.json(),pick=(k:string)=>Array.isArray(s?.[k]?.data)?s[k].data.slice(0,20000).map((v:unknown)=>Number(v)||0):null;
   return reply({streams:{t:pick('time'),d:pick('distance'),hr:pick('heartrate')}});
  }
  return reply({error:'Ação desconhecida.'},400);
 }catch(error){return reply({error:error instanceof Error?error.message:'Não foi possível concluir a solicitação.'},400);}
});

