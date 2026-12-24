// paid-switch-v1 (Dec 23, 2026): the app only opens with an access code, asks a
// paid buyer the before-session questions after payment (skippable), handles a
// refused code at voice start, and sells only the Session.
// Local file reads only. No network, no Worker, no voice sessions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const src = readFileSync(process.env.APP_INDEX || join(dirname(fileURLToPath(import.meta.url)), '../index.html'), 'utf8');
function extractFn(name) {
  let start = src.indexOf('function ' + name + '(');
  assert.ok(start >= 0, name + ' not found');
  if (src.slice(start - 6, start) === 'async ') start -= 6;
  let depth = 0;
  for (let i = src.indexOf('{', src.indexOf(')', start)); i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error('could not extract ' + name);
}
const block = (id) => src.slice(src.indexOf('id="' + id + '"'), src.indexOf('</div>\n    </div>', src.indexOf('id="' + id + '"')));
const values = (id) => [...block(id).split('</div>')[0].matchAll(/data-value="([^"]+)"/g)].map((m) => m[1]);
const LINK = 'mabc1234.0123456789abcdef.' + 'A'.repeat(32);

test('questions and values match what the Worker accepts', () => {
  assert.deepEqual(values('pre-stage-choices'), ['just_learning', 'surgery_planned', 'date_set', 'helping_someone', 'one_eye_done', 'already_had_surgery']);
  assert.match(src, /data-value="one_eye_done">One eye done, second eye ahead</);
  assert.deepEqual(values('pre-matters-choices'), ['distance', 'reading', 'cost', 'night_driving', 'not_sure']);
  assert.deepEqual(values('pre-heard-choices'), ['eye_doctor', 'friend_family', 'search', 'social', 'forum', 'other']);
  assert.deepEqual(values('pre-age-band-choices'), ['under_55', '55_64', '65_74', '75_plus']);
  assert.deepEqual(values('pre-leaning-choices'), ['standard', 'upgraded', 'glasses_free', 'not_sure']);
  assert.deepEqual(values('pre-pay-extra-choices'), ['yes', 'maybe', 'no']);
});

test('only the paid survey blocks start hidden, and there is a way past them', () => {
  const tags = [...src.matchAll(/<[^>]*\sdata-paid-survey[^>]*>/g)].map((m) => m[0]);
  assert.equal(tags.length, 6);
  for (const t of tags) assert.match(t, / hidden>$/);
  assert.equal(tags.filter((t) => t.includes('pre-skip')).length, 2);
});

function surveyCtx(purchaseInfo, answers = {}) {
  const els = {};
  const calls = [];
  const store = {};
  const ctx = vm.createContext({
    document: { getElementById: (id) => (els[id] ||= { value: '', disabled: null }) },
    localStorage: { setItem: (k, v) => { store[k] = v; }, getItem: (k) => store[k] ?? null, removeItem: (k) => { delete store[k]; } },
    fetch: async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return ctx.reply; },
    reply: { ok: true, json: async () => ({ survey_id: LINK, stored: true }) },
    console: { error() {} }, PROXY_URL: 'https://worker.test', CLIENT_KEY: 'k', CIQ_SV_KEY: 'ciq_sv', CIQ_SRC: { utm_source: 'print' },
    purchaseInfo, skipPopulationQ: true, populationFilter: null,
    preStage: 'one_eye_done', preMatters: 'reading', preHeard: null, ageBand: '65_74', preLeaning: 'not_sure', prePayExtra: 'maybe', preConfidence: 3,
    ...answers,
  });
  vm.runInContext(['isPaidPurchase', 'saveSurveyLink', 'checkPreSurveyComplete', 'sendPaidSurvey'].map(extractFn).join('\n'), ctx);
  return { ctx, els, calls, store };
}

test('paid survey is sent with the access code; the returned link is saved', async () => {
  const info = { access_code: 'PAIDTEST', free: false, practice: false };
  const h = surveyCtx(info);
  await h.ctx.sendPaidSurvey();
  assert.equal(h.calls[0].url, 'https://worker.test/survey/after-payment');
  assert.deepEqual(h.calls[0].body, { access_code: 'PAIDTEST', stage: 'one_eye_done', matters: 'reading', age_band: '65_74', pre_leaning: 'not_sure', pay_extra_before: 'maybe', confidence_before: 3, consent: true, src: { utm_source: 'print' } });
  assert.equal(h.store.ciq_sv, LINK);
  assert.equal(info.survey_done, true);
});

test('a failed or refused send never throws and is asked again next time', async () => {
  const info = { access_code: 'PAIDTEST' };
  const h = surveyCtx(info);
  h.ctx.reply = { ok: false, json: async () => ({}) };
  await h.ctx.sendPaidSurvey();
  h.ctx.fetch = async () => { throw new Error('offline'); };
  await h.ctx.sendPaidSurvey();
  assert.equal(info.survey_done, undefined);
  assert.equal(h.store.ciq_sv, undefined);
});

test('Continue needs stage and goal on a paid session, not on a free pass', () => {
  for (const [info, answers, disabled] of [
    [{ free: false }, {}, false], [{ free: false }, { preStage: null }, true], [{ free: false }, { preMatters: null }, true],
    [{ free: true }, { preStage: null, preMatters: null }, false],
  ]) {
    const h = surveyCtx(info, answers);
    h.ctx.checkPreSurveyComplete();
    assert.equal(h.els['pre-survey-submit'].disabled, disabled);
  }
});

test('no fixed password opens the app', () => {
  assert.equal(/GATE_HASHES|sha256Hex/.test(src), false);
  assert.equal((src.match(/unlockApp\(\);/g) || []).length >= 3, true);
  assert.match(extractFn('checkGateCode'), /tryApplyAccessCode\(value\)/);
});

test('voice start: refused code returns to the code screen; a dropped call keeps its summary path', () => {
  const fn = extractFn('startConversation');
  assert.match(fn, /voiceRes\.status === 401 \|\| voiceRes\.status === 403/);
  assert.match(fn, /returnToGate\(message\)/);
  assert.match(fn, /showReconnectNoRestart\(message\)/);
  // A resumed call's new session code is adopted only after the Worker accepts it.
  assert.ok(fn.indexOf('sessionCode = voiceSessionCode') > fn.indexOf('voiceData.signed_url'));
});

test('nothing on screen sells the Starter or an upgrade', () => {
  assert.equal(/upgrade-link|Complete (your )?upgrade|\$200/.test(src), false);
  assert.match(src, /present_upgrade_link: async \(\) => \(\{ ok: false/);
});
