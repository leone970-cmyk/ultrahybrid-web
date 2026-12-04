import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHyresultPage, fetchHyresult, HyresultError } from '../supabase/functions/hyrox-results/hyresult.mjs';
import { directUrl, hyresultProps, hyresultHtml } from './fixtures/hyresult.mjs';

const htmlResponse = (html = hyresultHtml(), status = 200, headers = {}) => new Response(html, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } });

test('normalizes public JSON cards and verified identity, preserving official and analytic totals separately', () => {
  const result = parseHyresultPage(hyresultHtml(), directUrl);
  assert.equal(result.provider, 'hyresult');
  assert.equal(result.sourceUrl, directUrl);
  assert.equal(result.dataSourceUrl, 'https://www.hyresult.com/result/RESULT_TEST');
  assert.equal(result.sourceId, 'hyrox:8:HD_MEETING_TEST:RESULT_TEST');
  assert.equal(result.athlete, 'Runner Example, Partner Example');
  assert.equal(result.category, 'Duplas Open');
  assert.equal(result.date, '2026-04-25');
  assert.equal(result.total, '1:10:47');
  assert.equal(result.officialTotalSeconds, 4247);
  assert.equal(result.penaltySeconds, 180);
  assert.equal(result.analysisTotalSeconds, 4067);
  assert.equal(result.legs.run_4, '05:53');
  assert.equal(result.legs.run_5, '06:13');
  assert.equal(result.legs.run_7, '06:25');
  assert.equal(result.legs.roxzone, '04:39', 'imports the displayed card, not an auxiliary simulator value');
  assert.equal(result.legs.sled_push, '01:49');
  assert.equal(result.found, 18);
  assert.equal(result.canSaveFinal, true);
  assert.equal(result.rank, 43);
  assert.equal(result.agRank, 16);
  assert.equal(result.ageGroup, '30-34');
  assert.equal(result.field, 80);
  assert.match(result.notes.join(' '), /soma das etapas difere/);
});

test('no JavaScript in the page is evaluated', () => {
  globalThis.hyresultExecuted = false;
  const script = '<script>self.__next_f.push([1,(globalThis.hyresultExecuted=true,"data")])</script><script>globalThis.hyresultExecuted=true</script>';
  assert.equal(parseHyresultPage(script + hyresultHtml(), directUrl).officialTotalSeconds, 4247);
  assert.equal(globalThis.hyresultExecuted, false);
  delete globalThis.hyresultExecuted;
});

test('refuses ambiguous or malformed public data instead of guessing result identity', () => {
  for (const html of ['', '<html>404</html>', '<script>self.__next_f.push([1,"0:{invalid}"])</script>', hyresultHtml(hyresultProps().filter(prop => !prop.result))]) {
    assert.throws(() => parseHyresultPage(html, directUrl), HyresultError);
  }
  for (const alter of [
    props => { props.find(prop => prop.result).result.idp = 'OTHER_RESULT'; },
    props => { props[0].idp = 'OTHER_RESULT'; },
    props => { props[0].href = props[0].href.replace('season-8', 'season-7'); },
    props => { props[0].href = props[0].href.replace('event=HD', 'event=HDP'); },
    props => { props[0].href = props[0].href.replace('meeting=MEETING_TEST', 'meeting=OTHER'); },
    props => { props[0].href += '&id=OTHER'; },
  ]) {
    const props = hyresultProps(); alter(props);
    assert.throws(() => parseHyresultPage(hyresultHtml(props), directUrl), HyresultError);
  }
});

test('conflicting recognized timing cards are rejected and histogram values ignored', () => {
  const props = hyresultProps();
  props.push({ ...props.find(prop => prop.station === 't_r4'), time: 999 });
  assert.throws(() => parseHyresultPage(hyresultHtml(props), directUrl), HyresultError);
  const total = hyresultProps(); total.find(prop => prop.result).result.t_total++;
  assert.throws(() => parseHyresultPage(hyresultHtml(total), directUrl), HyresultError);
  const duplicate = hyresultProps(); duplicate.push({ ...duplicate.find(prop => prop.station === 't_r4') });
  assert.equal(parseHyresultPage(hyresultHtml(duplicate), directUrl).legs.run_4, '05:53');
});

test('missing splits remain empty; nonfinishers and unranked results are not inferred as finished', () => {
  const partial = hyresultProps().filter(prop => prop.station !== 't_r8');
  const result = parseHyresultPage(hyresultHtml(partial), directUrl);
  assert.equal(result.legs.run_8, '');
  assert.equal(result.canSaveFinal, false);
  assert.equal(result.total, '1:10:47');
  for (const label of ['DNF', 'DNS', 'DSQ', 'Out of Competition']) {
    const props = hyresultProps(); props.push({ 'data-slot': 'badge', children: label });
    assert.throws(() => parseHyresultPage(hyresultHtml(props), directUrl), { status: 422 });
  }
  const unranked = hyresultProps(); unranked.find(prop => prop.station === 't_total').rank = null;
  assert.throws(() => parseHyresultPage(hyresultHtml(unranked), directUrl), HyresultError);
});

test('unknown or absent penalty duration never becomes an invented numeric adjustment', () => {
  const unknown = hyresultProps(); unknown.at(-1).children = ['Penalty: ', 'Check timing desk'];
  const result = parseHyresultPage(hyresultHtml(unknown), directUrl);
  assert.equal(result.penalties, 'Check timing desk');
  assert.equal(result.penaltySeconds, null);
  assert.equal(result.analysisTotalSeconds, null);
  const absent = parseHyresultPage(hyresultHtml(hyresultProps().filter(prop => prop['data-slot'] !== 'badge')), directUrl);
  assert.equal(absent.penaltySeconds, null);
  assert.equal(absent.analysisTotalSeconds, null);
  assert.equal(absent.total, '1:10:47');
});

test('fetch target is fixed, read-only and receives no account credentials', async () => {
  const calls = [];
  const result = await fetchHyresult(directUrl, { fetch: async (url, init) => { calls.push({ url, init }); return htmlResponse(); } });
  assert.equal(result.sourceId, 'hyrox:8:HD_MEETING_TEST:RESULT_TEST');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://www.hyresult.com/result/RESULT_TEST');
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.redirect, 'error');
  assert.deepEqual(calls[0].init.headers, { Accept: 'text/html', 'User-Agent': 'UltraHybrid/1.0 (+https://ultrahybrid.com.br)' });
  assert.ok(calls[0].init.signal instanceof AbortSignal);
  await assert.rejects(fetchHyresult('https://127.0.0.1/secret', { fetch: async () => { throw new Error('must not fetch'); } }), { status: 400 });
});

test('redirects, upstream failures and invalid content types fail with sanitized errors', async () => {
  for (const response of [htmlResponse('', 302, { Location: 'https://evil.example/' }), htmlResponse('private upstream response', 403), new Response('{}', { headers: { 'content-type': 'application/json' } })]) {
    await assert.rejects(fetchHyresult(directUrl, { fetch: async () => response }), error => error instanceof HyresultError && !error.message.includes('private upstream response'));
  }
  const redirected = htmlResponse(); Object.defineProperty(redirected, 'redirected', { value: true });
  await assert.rejects(fetchHyresult(directUrl, { fetch: async () => redirected }), HyresultError);
  await assert.rejects(fetchHyresult(directUrl, { fetch: async () => { throw new Error('private stack secret'); } }), error => error instanceof HyresultError && !error.message.includes('secret'));
  await assert.rejects(fetchHyresult(directUrl, { fetch: async () => htmlResponse('', 404) }), { status: 404 });
  await assert.rejects(fetchHyresult(directUrl, { fetch: async () => htmlResponse('', 429) }), { status: 429 });
});

test('enforces declared and streamed byte limits and sanitizes interrupted bodies', async () => {
  await assert.rejects(fetchHyresult(directUrl, { fetch: async () => htmlResponse('', 200, { 'content-length': '2000001' }) }), { status: 413 });
  await assert.rejects(fetchHyresult(directUrl, { fetch: async () => htmlResponse('a'.repeat(2_000_001)) }), { status: 413 });
  const response = new Response(new ReadableStream({ start(controller) { controller.error(new Error('private body failure')); } }), { headers: { 'content-type': 'text/html' } });
  await assert.rejects(fetchHyresult(directUrl, { fetch: async () => response }), error => error instanceof HyresultError && !error.message.includes('private'));
});
