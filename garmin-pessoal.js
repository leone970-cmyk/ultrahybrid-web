'use strict';
(()=>{
const $=id=>document.getElementById(id), site='https://yijsgmunsqlqnvbincsy.supabase.co';
const endpoint=site+'/functions/v1/garmin-pessoal';
$('url').textContent=endpoint+'/mcp';
let timer,client,busy=false,revision=0;
function msg(t,bad=false){$('msg').textContent=t;$('msg').classList.toggle('error',bad)}
function clear(){clearTimeout(timer);$('key').value='';$('key').type='password';$('show').textContent='Mostrar';$('secret').hidden=true}
function reset(){revision++;clear();$('inside').hidden=true;$('login').hidden=true;$('history').replaceChildren();$('stats').replaceChildren();$('note').textContent='';$('feedback').textContent=''}
const errors={entre:'Entre na sua conta para continuar.',perfil:'A conexão pessoal está disponível somente no perfil de atleta autorizado. Confira se você está no perfil de treinador.',configurar_garmin:'A chave pessoal ainda não está configurada.',autorizacao_garmin:'A Garmin recusou a chave. Confira se ela está correta e dentro da validade.',limite_garmin:'A Garmin pediu uma pausa. Tente novamente mais tarde.',garmin_indisponivel:'Não foi possível consultar a Garmin neste momento.',controle_de_acesso_indisponivel:'O servidor de acesso está indisponível.',servidor_indisponivel:'O serviço ainda não está configurado.'};
const explain=e=>errors[e.message]||'Não foi possível concluir a consulta. Confira a conexão e tente mais tarde.';
async function api(action,fields={}){
 const {data,error}=await client.auth.getSession();
 if(error||!data.session)throw Error('entre');
 const r=await fetch(endpoint+'/app',{method:'POST',cache:'no-store',redirect:'error',credentials:'omit',referrerPolicy:'no-referrer',headers:{'Content-Type':'application/json',Authorization:'Bearer '+data.session.access_token},body:JSON.stringify({action,...fields}),signal:AbortSignal.timeout(32000)});
 const result=await r.json();
 if(!r.ok)throw Error(result.error||'rede');
 return result;
}
function lock(v){busy=v;for(const n of ['issue','stop','refresh','recheck','again','days'])$(n).disabled=v}
function state(vence){
 $('state').textContent=vence?'Chave emitida com validade até '+new Date(vence).toLocaleDateString('pt-BR')+'. A confirmação da conexão é feita dentro do Claude.':'Nenhuma chave do Claude ativa.';
 $('issue').textContent=vence?'Substituir chave do Claude':'Gerar chave do Claude';
 $('stop').hidden=!vence;
}
function fail(e){
 if(['entre','perfil'].includes(e.message)){reset();$('login').hidden=false}
 if(['configurar_garmin','autorizacao_garmin'].includes(e.message))$('setup').hidden=false;
 msg(explain(e),true);
}
async function load(){
 if(busy)return;
 reset();const seq=revision;lock(true);msg('Verificando sua sessão…');
 try{
  const info=await api('status');
  if(seq!==revision)return;
  $('login').hidden=true;$('inside').hidden=false;
  $('setup').hidden=info.configurado;$('panel').hidden=!info.configurado;
  $('link').hidden=!(info.configurado||info.vence);state(info.vence);$('issue').hidden=!info.configurado;
  msg(info.configurado?'Chave cadastrada. Consulte o Garmin para confirmar o acesso.':'Falta cadastrar a chave da Garmin no servidor.');
 }catch(e){fail(e)}finally{lock(false)}
}
function metric(name,value){
 const card=document.createElement('div');card.className='stat';
 const label=document.createElement('small'),txt=document.createElement('b');label.textContent=name;txt.textContent=value;card.append(label,txt);$('stats').append(card);
}
const fmt=n=>n.toLocaleString('pt-BR',{maximumFractionDigits:2});
const latest=(rows,k)=>rows.filter(v=>v[k]!=null).at(-1);
const dd=s=>s.slice(8,10)+'/'+s.slice(5,7);
const pace=s=>Math.floor(s/60)+':'+String(s%60).padStart(2,'0')+'/km';
const duration=s=>Math.floor(s/3600)+'h'+String(Math.floor((s%3600)/60)).padStart(2,'0');
function render(all){
 const {treinos=[],sono=[],recuperacao=[],vfc=[],vo2=[]}=all;
 const runs=treinos.filter(v=>v.esporte.includes('running')&&v.distancia_m!=null);
 if(all.treinos)metric('Atividades',String(treinos.length));
 if(runs.length)metric('Corrida no período',fmt(runs.reduce((n,v)=>n+v.distancia_m,0)/1000)+' km');
 for(const [arr,k,label,unit] of [[sono,'sono_s','Sono',''],[vfc,'noite_ms','VFC',' ms'],[recuperacao,'fc_repouso','FC repouso',' bpm'],[recuperacao,'body_battery','Body Battery',''],[vo2.filter(v=>v.esporte==='corrida'),'vo2_ml_kg_min','VO₂ máx. corrida','']]){
  const item=latest(arr,k);if(item)metric(label+' · '+dd(item.data),k==='sono_s'?duration(item[k]):fmt(item[k])+unit)
 }
 const names={running:'Corrida',street_running:'Corrida de rua',treadmill_running:'Esteira',trail_running:'Trilha',cycling:'Ciclismo',swimming:'Natação',strength_training:'Força',walking:'Caminhada',cardio_training:'Cardio',indoor_rowing:'Remo indoor'};
 if(treinos.length){
  const title=document.createElement('h2');title.textContent='Últimas atividades';$('history').append(title);
  for(const v of treinos.slice(-5).reverse()){
   const line=document.createElement('div');line.className='line';
   const nums=[v.distancia_m>0?fmt(v.distancia_m/1000)+' km':'',v.duracao_s?duration(v.duracao_s):'',v.ritmo_s_km?pace(v.ritmo_s_km):'',v.fc_media?fmt(v.fc_media)+' bpm':''].filter(Boolean);
   for(const s of [dd(v.data),names[v.esporte]||v.esporte.replaceAll('_',' '),nums.join(' · ')]){const cell=document.createElement('span');cell.textContent=s;line.append(cell)}
   $('history').append(line)
  }
 }
}
$('refresh').onclick=async()=>{
 const seq=revision;lock(true);msg('Consultando o Garmin Connect…');
 $('stats').replaceChildren();$('history').replaceChildren();$('note').textContent='';
 const iso=t=>new Date(t).toISOString().slice(0,10), end=Date.now()-10800000;
 const periodo={inicio:iso(end-(Number($('days').value)-1)*86400000),fim:iso(end)};
 const result={},missing=[],empty=[];
 try{
  for(const [label,tool] of [['treinos','treinos'],['sono','sono'],['VFC','vfc'],['recuperação','recuperacao'],['VO₂ máx.','vo2']]){
   if(seq!==revision)return;
   try{
    const r=await api('consultar',{tool:'garmin_'+tool,periodo});
    result[tool]=r.registros;
    if(!r.registros.length)empty.push(label);
    if(r.descartados)missing.push('registros incompletos de atividades ('+r.descartados+')');
   }catch(e){if(['entre','perfil','autorizacao_garmin','configurar_garmin','limite_garmin'].includes(e.message)||!Object.keys(result).length)throw e;missing.push(label)}
  }
  if(seq!==revision)return;
  render(result);msg(missing.length?'Consulta parcial.':'Garmin Connect respondeu. '+dd(periodo.inicio)+' a '+dd(periodo.fim)+'.',!!missing.length);
  $('note').textContent=[missing.length?'Indisponível — '+missing.join(', ')+'.':'',empty.length?'Sem registros — '+empty.join(', ')+'.':''].filter(Boolean).join(' ');
 }catch(e){fail(e)}finally{lock(false)}
};
$('days').onchange=()=>$('refresh').click();
$('issue').onclick=async()=>{
 if(!confirm('Autorizar o Claude a consultar seus dados Garmin de treino e recuperação por 90 dias? Uma chave anterior do Claude deixará de funcionar.'))return;
 const seq=revision;lock(true);clear();$('feedback').textContent='Verificando sua conexão Garmin…';
 try{
  const r=await api('gerar',{confirma:true});if(seq!==revision)return;
  state(r.vence);$('key').value=r.chave;$('secret').hidden=false;timer=setTimeout(clear,300000);
  msg('Garmin verificado. Conclua a autorização no Claude.');$('feedback').textContent='Copie esta chave para o campo API key do conector.';
 }catch(e){$('feedback').textContent=explain(e);fail(e)}finally{lock(false)}
};
$('stop').onclick=async()=>{
 if(!confirm('Encerrar o acesso do Claude ao Garmin? O painel do Ultra Hybrid continuará disponível.'))return;
 lock(true);
 try{await api('revogar',{confirma:true});clear();state(null);$('feedback').textContent='Acesso do Claude revogado.';msg('Acesso do Claude revogado.')}catch(e){fail(e)}finally{lock(false)}
};
$('show').onclick=()=>{const mask=$('key').type==='text';$('key').type=mask?'password':'text';$('show').textContent=mask?'Mostrar':'Ocultar'};
$('clear').onclick=()=>{clear();$('feedback').textContent=''};
for(const [id,source,name] of [['copy','key','Chave copiada.'],['copyurl','url','Endereço copiado.']]){
 $(id).onclick=async()=>{try{await navigator.clipboard.writeText($(source).value||$(source).textContent);$('feedback').textContent=name;$(id).textContent=name;setTimeout(()=>{$(id).textContent=id==='copy'?'Copiar chave':'Copiar endereço'},2200)}catch{$('feedback').textContent='Selecione e copie manualmente.'}}
}
$('again').onclick=$('recheck').onclick=load;
window.addEventListener('pagehide',reset);
window.addEventListener('pageshow',event=>{if(event.persisted)load()});
try{
 if(!window.supabase)throw Error('sdk');
 client=window.supabase.createClient(site,'sb_publishable_uTHQRoXzV0wiFyS_PwjzBA_2qgEpUgT',{auth:{detectSessionInUrl:false}});
 let active;
 client.auth.onAuthStateChange((event,session)=>{
  const id=session?.user?.id;
  if(event==='SIGNED_OUT'||(active&&active!==id)){reset();$('login').hidden=false;msg('A sessão mudou. Entre de novo para continuar.')}
  active=id;
 });
 load();
}catch{msg('Não foi possível iniciar o acesso. Abra a página no navegador com internet.',true);$('login').hidden=false}
})();
