import test from 'node:test';
import assert from 'node:assert/strict';
import {parseHyresultSearchPage,parseHyresultProfilePage,searchHyresultName,fetchHyresultSelection,HyresultError} from '../supabase/functions/hyrox-results/hyresult.mjs';
import {publicProfile,hyresultSearchHtml,hyresultProfileProps,hyresultProps,hyresultHtml} from './fixtures/hyresult.mjs';
const html = (body,status=200,headers={}) => new Response(body,{status,headers:{'content-type':'text/html',...headers}});
const copy = value => structuredClone(value);
const selection = () => parseHyresultProfilePage(hyresultHtml(hyresultProfileProps()),publicProfile).entries[0].selection;

test('public name search reads JSON-LD candidates and does not select a similar first name',()=>{
  const found=parseHyresultSearchPage(hyresultSearchHtml(),'Runner Example');
  assert.equal(found.listPublished,true);assert.equal(found.scanned,2);
  assert.deepEqual(found.profiles,[publicProfile]);
});

test('accented names and published slugs are preserved; no slug is guessed from a name',()=>{
  const observed={name:'Renata Ávila',url:'https://www.hyresult.com/athlete/renata-avila-2'};
  const found=parseHyresultSearchPage(hyresultSearchHtml('Renata Ávila',[observed]),'renata avila');
  assert.equal(found.profiles[0].slug,'renata-avila-2');
  assert.equal(found.profiles[0].name,'Renata Ávila');
  const plus=hyresultSearchHtml('Runner Example').replace('Runner%20Example','Runner+Example');
  assert.equal(parseHyresultSearchPage(plus,'Runner Example').profiles.length,1);
});

test('only fixed-origin public profile URLs from the matching search query are eligible',()=>{
  const urls=['https://evil.example/athlete/runner-example','https://www.hyresult.com.evil.example/athlete/runner-example',
    'https://www.hyresult.com:443/athlete/runner-example','https://user@www.hyresult.com/athlete/runner-example',
    'https://www.hyresult.com/athlete/runner%2Fexample','https://www.hyresult.com/athlete/runner-example?secret=1',
    'https://www.hyresult.com/athlete/../result/RESULT_TEST','/athlete/runner-example','javascript:alert(1)'];
  const page=hyresultSearchHtml('Runner Example',urls.map(url=>({name:'Runner Example',url})));
  assert.equal(parseHyresultSearchPage(page,'Runner Example').profiles.length,0);
  assert.equal(parseHyresultSearchPage(hyresultSearchHtml('Someone Else'),'Runner Example').listPublished,false);
  assert.throws(()=>parseHyresultSearchPage(page,'...'),{status:400});
});

test('missing ItemList is uncertain coverage rather than fabricated athlete absence or a guessed URL',async()=>{
  const page='<html><script type="application/ld+json">{"@type":"WebSite"}</script>No results found.</html>';
  const parsed=parseHyresultSearchPage(page,'Runner Example');
  assert.equal(parsed.listPublished,false);assert.deepEqual(parsed.profiles,[]);
  let calls=0;
  const found=await searchHyresultName('Runner Example',{fetch:async()=>{calls++;return html(page);}});
  assert.equal(calls,1);assert.equal(found.partial,true);assert.equal(found.entries.length,0);
  assert.match(found.message,/não publicou uma lista/);assert.match(found.message,/não confirma ausência/);
});

test('search and profile scripts are never executed',()=>{
  globalThis.hyresultNameExecuted=false;
  const hostile='<script>globalThis.hyresultNameExecuted=true</script><script type="application/ld+json">(globalThis.hyresultNameExecuted=true,{})</script>';
  assert.equal(parseHyresultSearchPage(hostile+hyresultSearchHtml(),'Runner Example').profiles.length,1);
  assert.equal(parseHyresultProfilePage(hostile+hyresultHtml(hyresultProfileProps()),publicProfile).entries.length,1);
  assert.equal(globalThis.hyresultNameExecuted,false);delete globalThis.hyresultNameExecuted;
});

test('a profile must confirm its own name/slug and each listed race must link that athlete as a participant',()=>{
  const valid=parseHyresultProfilePage(hyresultHtml(hyresultProfileProps()),publicProfile);
  assert.equal(valid.entries[0].item.total,'1:10:47');
  assert.equal(valid.entries[0].item.sourceUrl,'');
  assert.equal(valid.entries[0].item.sourceId,'');
  assert.equal(valid.entries[0].item.category,'Duplas Open');
  assert.equal(valid.entries[0].item.profileUrl,publicProfile.url);
  const wrong=hyresultProfileProps();wrong[0].slug='different-athlete';
  assert.throws(()=>parseHyresultProfilePage(hyresultHtml(wrong),publicProfile),{status:409});
  for(const mutate of [r=>{r.athlete_name='Other Athlete';},r=>{r.team[0].slug='other';},r=>{r.team[0].idp='other';},r=>{r.season='8';}]){
    const props=hyresultProfileProps();mutate(props[1].races[0]);
    const result=parseHyresultProfilePage(hyresultHtml(props),publicProfile);
    assert.equal(result.entries.length,0);assert.equal(result.skipped,1);
  }
});

test('ambiguous duplicate profiles and result summaries are rejected',()=>{
  assert.throws(()=>parseHyresultSearchPage(hyresultSearchHtml('Runner',[
    publicProfile,{name:'Runner Other',url:publicProfile.url}]),'Runner'),HyresultError);
  const props=hyresultProfileProps();props[1].races.push({...props[1].races[0],t_total:9999});
  assert.throws(()=>parseHyresultProfilePage(hyresultHtml(props),publicProfile),HyresultError);
});

test('an unranked or unfinished profile summary cannot be imported as a completed final',async()=>{
  const props=hyresultProfileProps();props[1].races[0].rank=null;
  const found=parseHyresultProfilePage(hyresultHtml(props),publicProfile).entries[0];
  assert.equal(found.item.eligible,false);assert.equal(found.item.resultStatus,'unknown');
  let calls=0;
  await assert.rejects(fetchHyresultSelection(found.selection,{fetch:async()=>{calls++;return html(hyresultHtml());}}),{status:400});
  assert.equal(calls,0);
});

test('detail derives official identity from the selected result and reads timing cards rather than profile splits',async()=>{
  const calls=[];
  const result=await fetchHyresultSelection(selection(),{fetch:async(url,init)=>{calls.push({url,init});return html(hyresultHtml());}});
  assert.equal(result.sourceId,'hyrox:8:HD_MEETING_TEST:RESULT_TEST');
  assert.equal(result.sourceUrl,'https://results.hyrox.com/season-8/?content=detail&event=HD_MEETING_TEST&idp=RESULT_TEST');
  assert.equal(result.legs.roxzone,'04:39');
  assert.equal(result.penaltySeconds,180);assert.equal(result.analysisTotalSeconds,4067);
  assert.equal(result.provenance.discovery,'public-name-search');
  assert.equal(calls.length,1);assert.equal(calls[0].url,'https://www.hyresult.com/result/RESULT_TEST');
  assert.equal(calls[0].init.method,'GET');assert.equal(calls[0].init.redirect,'error');
  assert.deepEqual(calls[0].init.headers,{Accept:'text/html','User-Agent':'UltraHybrid/1.0 (+https://ultrahybrid.com.br)'});
});

test('detail rejects changed summaries and mismatched profile membership',async()=>{
  for(const mutate of [s=>{s.season=7;},s=>{s.totalSeconds++;},s=>{s.rank++;},s=>{s.date='2025-11-29';},
    s=>{s.athlete='Other Athlete';},s=>{s.division='HYROX PRO MEN';},s=>{s.profile.name='Other Athlete';},
    s=>{s.profile={name:publicProfile.name,slug:'other-athlete',url:'https://www.hyresult.com/athlete/other-athlete'};}]) {
    const expected=selection();mutate(expected);
    await assert.rejects(fetchHyresultSelection(expected,{fetch:async()=>html(hyresultHtml())}),{status:409});
  }
  const changed=hyresultProps();changed[0].athletes[0].slug='other-athlete';
  await assert.rejects(fetchHyresultSelection(selection(),{fetch:async()=>html(hyresultHtml(changed))}),{status:409});
  const invalid=selection();invalid.idp='../secret';let calls=0;
  await assert.rejects(fetchHyresultSelection(invalid,{fetch:async()=>{calls++;return html('');}}),{status:400});
  assert.equal(calls,0);
});

test('name search caps profile fanout at five and result selections at thirty',async()=>{
  const profiles=Array.from({length:7},(_,i)=>({name:`Runner Example ${i}`,slug:`runner-example-${i}`,url:`https://www.hyresult.com/athlete/runner-example-${i}`}));
  const calls=[];
  const found=await searchHyresultName('Runner Example',{fetch:async(url,init)=>{
    calls.push({url,init});
    if(url.includes('/search?'))return html(hyresultSearchHtml('Runner Example',profiles));
    const profile=profiles.find(x=>x.url===url);assert.ok(profile);
    const props=hyresultProfileProps(profile),template=props[1].races[0];
    props[1].races=Array.from({length:8},(_,i)=>{const row=copy(template);row.idp=`RESULT_${profile.slug}_${i}`;row.team.forEach(member=>{member.idp=row.idp;});return row;});
    return html(hyresultHtml(props));
  }});
  assert.equal(calls.length,6);assert.equal(found.profiles,5);assert.equal(found.entries.length,30);
  assert.equal(found.partial,true);assert.equal(found.scanTruncated,true);
  assert.ok(calls.every(call=>call.init.method==='GET'&&call.init.redirect==='error'&&call.init.signal instanceof AbortSignal));
});

test('failed profile reads yield partial coverage; total failure is clear and sanitized',async()=>{
  const profiles=[publicProfile,{name:'Runner Example Two',slug:'runner-example-two',url:'https://www.hyresult.com/athlete/runner-example-two'}];
  const fetch=async url=>url.includes('/search?')?html(hyresultSearchHtml('Runner Example',profiles)):url===publicProfile.url?html(hyresultHtml(hyresultProfileProps())):html('PRIVATE UPSTREAM SECRET',503);
  const result=await searchHyresultName('Runner Example',{fetch});
  assert.equal(result.entries.length,1);assert.equal(result.scanTruncated,true);
  await assert.rejects(searchHyresultName('Runner Example',{fetch:async url=>url.includes('/search?')?html(hyresultSearchHtml()):html('PRIVATE UPSTREAM SECRET',403)}),error=>error.status===502&&!error.message.includes('PRIVATE'));
});

test('one global twenty-four-second budget prevents additional profile requests after the search deadline',async()=>{
  const realNow=Date.now;let time=100000,calls=0;
  Date.now=()=>time;
  try{
    await assert.rejects(searchHyresultName('Runner Example',{fetch:async()=>{calls++;time+=24001;return html(hyresultSearchHtml());}}),{status:504});
    assert.equal(calls,1);
  }finally{Date.now=realNow;}
});
