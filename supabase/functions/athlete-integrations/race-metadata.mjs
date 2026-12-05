export function approvedRaceURL(value,hosts){const u=new URL(value);if(u.protocol!=='https:'||u.username||u.password||(u.port&&u.port!=='443')||!hosts.includes(u.hostname.toLowerCase()))throw new Error('Este site ainda não está habilitado para leitura. Preencha os dados manualmente.');return u;}
export function extractRace(html,source){
 const scripts=[...html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)],nodes=[];
 function walk(x){if(Array.isArray(x)){x.forEach(walk);return;}if(!x||typeof x!=='object')return;nodes.push(x);if(x['@graph'])walk(x['@graph']);if(x.subEvent)walk(x.subEvent);if(x.mainEntity)walk(x.mainEntity);}
 for(const s of scripts){try{walk(JSON.parse(s[1]));}catch{}}
 const event=nodes.find(x=>[x['@type']].flat().some(t=>typeof t==='string'&&/(^|\/)\w*Event$/.test(t)));
 if(!event)throw new Error('A página não publicou dados de evento em formato compatível. Copie as informações manualmente.');
 const str=v=>typeof v==='string'?v.slice(0,300):'',location=event.location||{},address=location.address||{},date=str(event.startDate),image=Array.isArray(event.image)?event.image[0]:event.image;
 const race={name:str(event.name),date:/^\d{4}-\d{2}-\d{2}/.test(date)?date.slice(0,10):'',time:/T\d{2}:\d{2}/.test(date)?date.slice(11,16):'',city:str(address.addressLocality),venue:[str(location.name),str(address.streetAddress)].filter(Boolean).join(' · '),source};
 const cover=typeof image==='string'?image:image?.url;if(typeof cover==='string'){try{const u=new URL(cover,source);if(u.protocol==='https:'&&!u.username&&!u.password)race.cover=u.href;}catch{}}
 // Do not infer kit pickup information or replace user-supplied fields with guesses.
 return race;
}

