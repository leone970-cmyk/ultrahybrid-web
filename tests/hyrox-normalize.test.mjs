import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HYROX_LEGS, normalizeApifyResult, apifySummary, parseOfficialResultUrl, matchesName,
} from '../supabase/functions/hyrox-results/normalize.mjs';

const sourceUrl = 'https://results.hyrox.com/season-7/?content=detail&idp=ATHLETE_1&event=HPRO_RACE_1&lang=EN_CAP&event_main_group=2025+Valencia';
test('accepts the exact official index.php URL shared by the athlete and canonicalizes only its path', () => {
  const url = 'https://results.hyrox.com/season-8/index.php?content=detail&fpid=list&pid=list&idp=LR3MS4JI4F4DAB&lang=EN_CAP&event=HD_LR3MS4JI156B&family=&pidp=ranking_nav&ranking=time_finish_netto&search%5Bsex%5D=X&search%5Bage_class%5D=%25&search%5Bnation%5D=%25&search_event=HD_LR3MS4JI156B';
  const result = parseOfficialResultUrl(url);
  assert.equal(result.sourceId, 'hyrox:8:HD_LR3MS4JI156B:LR3MS4JI4F4DAB');
  assert.equal(result.url, url.replace('/index.php?', '/?'));
  assert.equal(parseOfficialResultUrl(result.url).sourceId, result.sourceId);
  for (const path of ['other.php', 'index.php/extra', 'INDEX.php', 'index.php.evil']) assert.throws(() => parseOfficialResultUrl(url.replace('index.php', path)));
});
const makeRow = (overrides = {}) => ({
  season: '24/25', eventName: '2025 Valencia', raceDate: '2025-04-12',
  division: 'HYROX PRO - Saturday', entryName: 'Araújo, João (BRA)',
  resultStatus: 'finished', raceCode: 'HPRO_RACE_1', resultId: 'ATHLETE_1',
  sourceResultUrl: sourceUrl, finishTime: '01:16:43', transitionTime: '00:05:07',
  overallRank: 46, ageGroupRank: 3, ageGroup: '30-34',
  stationSplits: Array.from({ length: 8 }, (_, index) => ({
    stationNumber: index + 1, splitTime: `00:0${index + 1}:10`,
  })),
  runningLegSplits: Array.from({ length: 8 }, (_, index) => ({
    legNumber: index + 1, splitTime: `00:04:0${index + 1}`,
  })),
  ...overrides,
});

test('maps eight running legs, eight stations, and the published Roxzone to actual app keys', () => {
  const result = normalizeApifyResult(makeRow());
  assert.equal(result.legs.run_1, '04:01');
  assert.equal(result.legs.run_8, '04:08');
  assert.equal(result.legs.ski, '01:10');
  assert.equal(result.legs.sled_push, '02:10');
  assert.equal(result.legs.sled_pull, '03:10');
  assert.equal(result.legs.burpee, '04:10');
  assert.equal(result.legs.row, '05:10');
  assert.equal(result.legs.farmers, '06:10');
  assert.equal(result.legs.lunge, '07:10');
  assert.equal(result.legs.wallball, '08:10');
  assert.equal(result.legs.roxzone, '05:07');
  assert.deepEqual(Object.keys(result.legs), [...HYROX_LEGS, 'roxzone']);
  assert.equal(result.total, '1:16:43');
  assert.equal(result.found, 18);
  assert.equal(result.canSaveFinal, true);
  assert.equal(result.field, '');
  assert.equal(result.rank, 46);
  assert.equal(result.agRank, 3);
});

test('maps published categories without silently treating adaptive/youngstars as Open', () => {
  for (const [division, expected] of [
    ['HYROX - Sunday', 'Individual Open'], ['HYROX PRO', 'Individual Pro'],
    ['HYROX DOUBLES - Saturday', 'Duplas Open'], ['HYROX PRO DOUBLES - Wednesday', 'Duplas Pro'],
    ['HYROX TEAM RELAY - Friday', 'Revezamento'], ['HYROX ADAPTIVE', ''],
    ['HYROX YOUNGSTARS 8-9 YRS', ''], ['', ''],
  ]) assert.equal(normalizeApifyResult(makeRow({ division })).category, expected);
});

test('missing time, date, Roxzone and field remain empty; total is never a sum', () => {
  const result = normalizeApifyResult(makeRow({ finishTime: undefined, raceDate: undefined, transitionTime: undefined }));
  assert.equal(result.total, '');
  assert.equal(result.date, '');
  assert.equal(result.legs.roxzone, '');
  assert.equal(result.field, '');
  assert.equal(result.canSaveFinal, false);
  assert.match(result.notes.join(' '), /não foi calculado pela soma/);
});

test('summary-only or partially published data remains editable and explicitly incomplete', () => {
  const result = normalizeApifyResult(makeRow({ stationSplits: undefined, runningLegSplits: [{ legNumber: 1, splitTime: '04:15' }] }));
  assert.equal(result.legs.run_1, '04:15');
  assert.equal(result.legs.ski, '');
  assert.equal(result.legs.run_2, '');
  assert.equal(result.canSaveFinal, false);
  assert.match(result.notes.join(' '), /1 das 16/);
});

test('published finish times, penalties and bonuses are preserved independently', () => {
  const result = normalizeApifyResult(makeRow({ penalties: 'Wall Balls: +00:30', bonuses: 'Running: -00:10', transitionTime: '00:00:00' }));
  assert.equal(result.total, '1:16:43');
  assert.equal(result.penalties, 'Wall Balls: +00:30');
  assert.equal(result.bonuses, 'Running: -00:10');
  assert.equal(result.legs.roxzone, '00:00');
});

test('a non-finisher cannot become a finished result even when splits and finishTime exist', () => {
  for (const resultStatus of ['didNotFinish', 'disqualified', 'noResult', undefined, 'other']) {
    const row = makeRow({ resultStatus });
    assert.throws(() => normalizeApifyResult(row), /não pode ser salva como resultado final/);
    const summary = apifySummary(row, 5);
    assert.equal(summary.eligible, false);
    assert.equal(summary.index, 5);
    assert.ok(summary.statusLabel);
  }
});

test('invalid calendar dates and malformed or out-of-range times are not accepted', () => {
  for (const date of ['2025-02-29', '2025-13-01', '2025-04-31', '2025-04-12T12:00:00Z']) {
    assert.equal(normalizeApifyResult(makeRow({ raceDate: date })).date, '');
  }
  assert.equal(normalizeApifyResult(makeRow({ raceDate: '2024-02-29' })).date, '2024-02-29');
  for (const value of ['DNF', '-01:00', '00:99:00', '00:04:60', 'NaN', 123, null]) {
    assert.equal(normalizeApifyResult(makeRow({ finishTime: value })).total, '');
  }
});

test('duplicate leg numbers are marked missing instead of choosing one time', () => {
  const result = normalizeApifyResult(makeRow({ runningLegSplits: [
    { legNumber: 1, splitTime: '04:01' }, { legNumber: 1, splitTime: '04:40' },
    { legNumber: 1, splitTime: '04:50' },
  ] }));
  assert.equal(result.legs.run_1, '');
  assert.match(result.notes.join(' '), /repetida/);
});

test('stable identity includes source season, race code and result ID', () => {
  const first = normalizeApifyResult(makeRow());
  const second = normalizeApifyResult(makeRow({ sourceResultUrl: undefined, raceCode: 'H_OTHER_RACE' }));
  const third = normalizeApifyResult(makeRow({ sourceResultUrl: undefined, season: '25/26' }));
  assert.equal(first.sourceId, 'hyrox:7:HPRO_RACE_1:ATHLETE_1');
  assert.notEqual(first.sourceId, second.sourceId);
  assert.notEqual(first.sourceId, third.sourceId);
  assert.equal(normalizeApifyResult(makeRow({ raceCode: undefined, resultId: undefined })).sourceId, first.sourceId);
  assert.equal(normalizeApifyResult(makeRow({ raceCode: undefined, resultId: undefined, sourceResultUrl: undefined })).sourceId, '');
});

test('a source URL cannot silently identify another race, season or athlete', () => {
  for (const extra of [{ raceCode: 'OTHER' }, { resultId: 'OTHER' }, { season: '25/26' }]) {
    const row = makeRow(extra);
    assert.throws(() => normalizeApifyResult(row), /não correspondem/);
    assert.equal(apifySummary(row).eligible, false);
  }
});

test('valid official URLs preserve useful query fields and expose canonical identity', () => {
  const result = parseOfficialResultUrl(sourceUrl + '#details');
  assert.equal(result.sourceId, 'hyrox:7:HPRO_RACE_1:ATHLETE_1');
  assert.equal(result.seasonLabel, '24/25');
  assert.equal(new URL(result.url).searchParams.get('event_main_group'), '2025 Valencia');
  assert.equal(new URL(result.url).hash, '');
  const searchOnly = parseOfficialResultUrl('https://results.hyrox.com/season-9?content=detail&idp=A_AMS&search_event=H_AMS26_OVERALL');
  assert.equal(searchOnly.season, '9');
  assert.equal(searchOnly.seasonLabel, '26/27');
  assert.equal(new URL(searchOnly.url).searchParams.get('event'), 'H_AMS26_OVERALL');
});

test('rejects unsafe or ambiguous URLs before any fetch', () => {
  for (const url of [
    'http://results.hyrox.com/season-7/?content=detail&idp=A&event=R',
    'https://results.hyrox.com.attacker.test/season-7/?content=detail&idp=A&event=R',
    'https://attacker.test/season-7/?content=detail&idp=A&event=R',
    'https://results.hyrox.com@attacker.test/season-7/?content=detail&idp=A&event=R',
    'https://user:pass@results.hyrox.com/season-7/?content=detail&idp=A&event=R',
    'https://results.hyrox.com:443/season-7/?content=detail&idp=A&event=R',
    'https://results.hyrox.com:8080/season-7/?content=detail&idp=A&event=R',
    'https://results.hyrox.com./season-7/?content=detail&idp=A&event=R',
    'https://results.hyrox.com/season-7/anything?content=detail&idp=A&event=R',
    'https://results.hyrox.com/season-7/?content=list&idp=A&event=R',
    'https://results.hyrox.com/season-7/?content=detail&event=R',
    'https://results.hyrox.com/season-7/?content=detail&idp=A',
    'https://results.hyrox.com/season-7/?content=detail&idp=A&event=R&event=S',
    'https://results.hyrox.com/season-7/?content=detail&idp=A&event=R&search_event=S',
    'https://results.hyrox.com/season-7/?content=detail&idp=A%00&event=R',
    'https://resu\nlts.hyrox.com/season-7/?content=detail&idp=A&event=R',
  ]) assert.throws(() => parseOfficialResultUrl(url), undefined, url);
});

test('name matching handles accents, reversed names, prefixes, and doubles', () => {
  assert.equal(matchesName('Araújo, João (BRA)', 'Joao Araujo'), true);
  assert.equal(matchesName('William, Leone (BRA)', 'Leone William'), true);
  assert.equal(matchesName('William, Leone (BRA) / Amantéa, Camila (BRA)', 'camila amantea'), true);
  assert.equal(matchesName('William, Leone', 'leo will'), true);
  assert.equal(matchesName('William, Leone', 'leone silva'), false);
  assert.equal(matchesName('Daniel, Martin', 'dan'), true);
  assert.equal(matchesName('Daniel, Martin', 'ani'), false);
  assert.equal(matchesName('William, Leone', ''), true);
});

test('partner identity is not guessed from duplicate names in team results', () => {
  const name = 'William, Leone / William, Leone / Amantéa, Camila / Amantéa, Camila';
  const result = normalizeApifyResult(makeRow({ division: 'HYROX DOUBLES', entryName: name }));
  assert.equal(result.athlete, name);
  assert.equal(result.partner, '');
  assert.match(result.notes.join(' '), /parceiro/);
});
