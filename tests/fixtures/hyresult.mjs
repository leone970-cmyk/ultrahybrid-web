// Reduced, anonymous fixture of the public serialized prop shapes observed on
// HYRESULT on 2026-12-04. This is not a copy of a full page or athlete profile.
export const directUrl = 'https://results.hyrox.com/season-8/?content=detail&event=HD_MEETING_TEST&idp=RESULT_TEST';

export function hyresultProps() {
  const runs = [199, 252, 291, 353, 373, 266, 385, 296];
  const stations = [238, 109, 240, 175, 253, 89, 226, 227];
  const card = (station, time, name = station) => ({ name, time, rank: 43, num_idps: 80, station });
  const element = children => ['$', 'div', null, { children }];
  return [
    { href: 'https://results.hyrox.com/season-8/?lang=EN_CAP&pid=hyrox_results_requests&event=HD&meeting=MEETING_TEST&id=RESULT_TEST&fpid=list', idp: 'RESULT_TEST', place: 'Example 2026', athletes: [{ name: 'Runner Example', slug: 'runner-example' }, { name: 'Partner Example', slug: 'partner-example' }] },
    { result: { idp: 'RESULT_TEST', name: 'Runner Example, Partner Example', event: '2026 Example', division: 'HYROX DOUBLES', gender: 'MIXED', date_start: '2026-04-25', t_total: 4247, t_ra: 2411, t_rx: 285,
      ...Object.fromEntries(stations.map((time, i) => [`t_w${i + 1}`, time])), team: [{ idp: 'RESULT_TEST', name: 'Runner Example' }, { idp: 'RESULT_TEST', name: 'Partner Example' }] }, embedded: true, season: 0 },
    { ...card('t_total', 4247, 'Total Time'), distris: { t_total: [{ t: 3600, c: 50, p: 0.2 }], t_r1: [{ t: 300, c: 20, p: 0.6 }] } },
    card('t_ra', 2411, 'Runs'), card('t_wa', 1557, 'Stations'), card('t_rx', 279, 'Roxzone'),
    ...runs.map((time, i) => card(`t_r${i + 1}`, time, `Run ${i + 1}`)),
    ...stations.map((time, i) => card(`t_w${i + 1}`, time, `Station ${i + 1}`)),
    { children: [element(['#', 16]), element('AG 30-34')] },
    { 'data-slot': 'badge', 'data-variant': 'destructive', children: ['Penalty: ', 'RUN 4 (60s), RUN 5 (60s), RUN 7 (60s)'] },
  ];
}

export function hyresultHtml(props = hyresultProps()) {
  const stream = props.map((prop, index) => `${index.toString(16)}:${JSON.stringify(['$', '$Lcomponent', null, prop])}\n`).join('');
  const middle = Math.floor(stream.length / 2);
  return '<!doctype html><html><body><script>self.__next_f.push([0])</script>'
    + [stream.slice(0, middle), stream.slice(middle)].map(chunk => `<script>self.__next_f.push(${JSON.stringify([1, chunk])})</script>`).join('')
    + '</body></html>';
}

export const publicProfile = { name: 'Runner Example', slug: 'runner-example', url: 'https://www.hyresult.com/athlete/runner-example' };

export function hyresultSearchHtml(query = 'Runner Example', profiles = [
  { name: 'Run Example', url: 'https://www.hyresult.com/athlete/run-example' }, publicProfile,
]) {
  const document = { '@context': 'https://schema.org', '@type': 'WebPage',
    url: `https://www.hyresult.com/search?q=${encodeURIComponent(query)}`,
    mainEntity: { '@type': 'ItemList', itemListElement: profiles.map((profile, index) => ({ '@type': 'ListItem', position: index + 1, name: profile.name, url: profile.url })) } };
  return '<!doctype html><html><script type="application/ld+json">' + JSON.stringify(document).replace(/</g, '\\u003c') + '</script></html>';
}

export function hyresultProfileProps(profile = publicProfile) {
  return [
    { type: 'athlete', name: profile.name, slug: profile.slug, races: 1, level: 'OPEN' },
    { slug: profile.slug, upcoming: [], refreshIntervalMs: 10000, races: [{
      idp: 'RESULT_TEST', athlete_name: profile.name, name: `${profile.name}, Partner Example`,
      division: 'HYROX DOUBLES', gender: 'MIXED', season: 8, date_start: '2026-04-25',
      location: 'Example', event_slug: 's8-2026-example', agegroup: '30-34', t_total: 4247, rank: 43, rank_ag: 16,
      t_rx: 285, // Auxiliary profile value; detail must still read the 279-second timing card.
      team: [{ idp: 'RESULT_TEST', name: profile.name, slug: profile.slug, nation: 'BRA' },
        { idp: 'RESULT_TEST', name: 'Partner Example', slug: 'partner-example', nation: 'BRA' }],
    }] },
  ];
}
