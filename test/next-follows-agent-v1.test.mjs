// next-follows-agent-v1: a Next tap or spoken "next" only requests the next
// stage. Checkmarks, the roadmap and the progress bar move when the agent
// actually opens that stage (exact opening sentence, with a tight fallback).
// Local file reads and a mock conversation object only. No network, no Worker,
// no ElevenLabs, no live ClarityIQ hits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(process.env.APP_INDEX || join(root, 'index.html'), 'utf8');

class FakeEl {
  constructor(id) {
    this.id = id;
    this.style = { display: 'none' };
    this._class = new Set();
    this.classList = {
      add: (...cs) => cs.forEach(c => this._class.add(c)),
      remove: (...cs) => cs.forEach(c => this._class.delete(c)),
      toggle: (c, on) => {
        if (on === false) this._class.delete(c);
        else if (on === true) this._class.add(c);
        else if (this._class.has(c)) this._class.delete(c);
        else this._class.add(c);
      },
      contains: c => this._class.has(c),
    };
    this.textContent = '';
    this._html = '';
    this.children = [];
    this.listeners = {};
    this.scrollTop = 0;
    this.scrollHeight = 0;
    this.title = '';
    this.disabled = false;
    this.attributes = {};
  }
  set innerHTML(v) { this._html = String(v); if (v === '') this.children = []; }
  get innerHTML() { return this._html; }
  appendChild(c) { this.children.push(c); return c; }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return this.attributes[k] ?? null; }
  addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
  click() { (this.listeners.click || []).forEach(fn => fn()); }
}

function extract(src, startNeedle, endNeedle) {
  const a = src.indexOf(startNeedle);
  const b = src.indexOf(endNeedle, a);
  if (a < 0 || b < 0) throw new Error('extract failed: ' + startNeedle);
  return src.slice(a, b);
}

function loadHarness(tier = 'session') {
  const els = {};
  for (const id of [
    'next-bar', 'next-btn', 'next-btn-label', 'next-btn-hint',
    'upgrade-link-banner', 'roadmap', 'progress-stage-label',
    'progress-stage-count', 'end-btn', 'transcript-wrap',
  ]) els[id] = new FakeEl(id);

  const conversation = {
    updates: [],
    messages: [],
    sendContextualUpdate(text) { this.updates.push(text); },
    sendUserMessage(text) { this.messages.push(text); },
  };

  let now = 1_000_000;
  const ctx = vm.createContext({
    document: {
      getElementById: id => els[id] || null,
      createElement: () => new FakeEl(''),
    },
    console,
    Date: new Proxy(Date, {
      apply: (t, a, args) => (args.length ? new Date(...args) : now),
      get: (t, p) => (p === 'now' ? () => now : t[p]),
      construct: (t, args) => new t(...args),
    }),
    CURRENT_TIER: tier,
    conversation,
    transcriptLog: [],
    summaryReady: false,
    VISUALS_ENABLED: false,
    STAGE_CHANGE_NEXT_ONLY: true, // visuals-on default; anchors must still run
    sessionCode: 'CIQ-TEST1',
    PROXY_URL: 'http://127.0.0.1:9',
    CLIENT_KEY: 'test',
    fetch: async () => ({ ok: true, json: async () => ({}) }),
    setInterval: () => 0,
    clearInterval: () => {},
  });

  const anchorBlock = extract(src, '// ── Anchor-phrase state machine', '// ── hard-mute-v1 BEGIN')
    .replace(/setInterval\([\s\S]*?,\s*60000\);/, '');
  const roadmapBlock = extract(src, '// ── Progress tracker (§7)', '\nlet conversation');
  const progressBlock = extract(src, '// ── Progress bar (percentage strip', '// ── Status / Orb');
  const transcriptBlock = extract(src, 'function stripMarkdown(text)', '// ── AI Summary via proxy');

  vm.runInContext(
    [
      anchorBlock,
      'function sendTelemetry() {}',
      'function ciqVisualSync() {}',
      'function ciqVisualOnAgentLine() {}',
      'function ciqVisualOnTrack() {}',
      roadmapBlock,
      progressBlock,
      transcriptBlock,
    ].join('\n'),
    ctx
  );
  const run = code => vm.runInContext(code, ctx);
  run('initConvoState(); convoState.current_stage = "vision_goals"; renderRoadmap(); updateProgressBar(); updateNextButton();');
  return {
    ctx, els, conversation, run,
    state() {
      return run('({ stage: convoState && convoState.current_stage, pending: pendingAdvanceTo, track: convoState && convoState.current_track, tier: convoState && convoState.tier, outcome: convoState && convoState.tier_gate_outcome, invited: nextInvited })');
    },
    say(role, text) {
      return run('addTranscriptLine(' + JSON.stringify(role) + ', ' + JSON.stringify(text) + ')');
    },
    next(source = 'tap') {
      return run('advanceByUser(' + JSON.stringify(source) + ')');
    },
    activeLabel() {
      const labels = [];
      for (const child of els.roadmap.children) {
        for (const inner of (child.children || [])) {
          if ((inner.className || '').includes('roadmap-label')) labels.push(inner);
        }
      }
      const active = labels.find(c => (c.className || '').includes('active'));
      return active ? active.textContent : null;
    },
    tick(ms) { now += ms; },
  };
}

const STAGE4_OPEN = "Based on what you've shared, let's talk about your lens options.";
const GOALS_CONTINUE = "Let's stay with your goals for a moment — the near work you mentioned is an important point.";
const INVITE = "When you're ready, tap Next, or just say next, and we'll talk about your lens options.";

test('tap Next once while the agent stays on Your goals: checkmarks do not move', () => {
  const h = loadHarness('session');
  assert.equal(h.state().stage, 'vision_goals');
  assert.equal(h.activeLabel(), 'Your goals');
  assert.equal(h.els['progress-stage-label'].textContent, 'Your goals');

  assert.equal(h.next('tap'), true);
  assert.equal(h.state().stage, 'vision_goals');
  assert.equal(h.state().pending, 'lens_options');
  assert.equal(h.activeLabel(), 'Your goals');
  assert.equal(h.els['progress-stage-label'].textContent, 'Your goals');
  assert.ok(h.els['next-btn'].classList.contains('pending'));
  assert.equal(h.els['next-btn-hint'].textContent, 'asked — she will move on when ready');
  assert.equal(h.els['next-btn'].disabled, false);

  h.say('agent', GOALS_CONTINUE);
  assert.equal(h.state().stage, 'vision_goals');
  assert.equal(h.activeLabel(), 'Your goals');
  assert.equal(h.state().pending, 'lens_options');

  // An invitation that uses "we'll" must not move the bar.
  h.say('agent', INVITE);
  assert.equal(h.state().stage, 'vision_goals');
  assert.equal(h.activeLabel(), 'Your goals');

  assert.equal(h.conversation.updates.length, 1);
  assert.match(h.conversation.updates[0], /^USER_ASKED_NEXT:/);
  assert.match(h.conversation.updates[0], /Stage 4 Lens options/);
  assert.match(h.conversation.updates[0], /Follow EARLY NEXT/);
  assert.deepEqual(h.conversation.messages, ['Next']);
  assert.doesNotMatch(src, /USER_ADVANCED:/);
  assert.doesNotMatch(src, /applyStageTransition\(to\);\s*try \{/);
});

test('a second tap still aims at only the next stage; checkmarks move only after her sentence', () => {
  const h = loadHarness('session');
  assert.equal(h.next('tap'), true);
  assert.equal(h.next('tap'), false); // 2 s debounce
  h.tick(2000);
  assert.equal(h.next('tap'), true);
  assert.equal(h.state().stage, 'vision_goals');
  assert.equal(h.state().pending, 'lens_options');
  assert.equal(h.activeLabel(), 'Your goals');
  assert.equal(h.conversation.updates.length, 2);
  assert.deepEqual(h.conversation.messages, ['Next', 'Next']);
  // The second request still names Stage 4, never Stage 5.
  assert.ok(h.conversation.updates.every(u => u.includes('Stage 4 Lens options')));
  assert.ok(h.conversation.updates.every(u => !u.includes('Stage 5')));

  h.say('agent', STAGE4_OPEN);
  assert.equal(h.state().stage, 'lens_options');
  assert.equal(h.state().pending, null);
  assert.equal(h.activeLabel(), 'Lens options');
  assert.equal(h.els['progress-stage-label'].textContent, 'Lens options');
  assert.equal(h.els['next-btn'].classList.contains('pending'), false);
  assert.equal(h.els['next-btn-label'].textContent, 'Next: Getting ready ›');
});

test('exact Stage 4 opening sentence moves the checkmarks and clears the pending request', () => {
  const h = loadHarness('session');
  h.next('tap');
  h.say('agent', 'Sure — ' + STAGE4_OPEN + ' There are three main categories.');
  assert.equal(h.state().stage, 'lens_options');
  assert.equal(h.state().pending, null);
  assert.equal(h.activeLabel(), 'Lens options');
});

test('spoken next requests the same way as a tap, and does not move the checkmarks by itself', () => {
  const h = loadHarness('session');
  h.run('nextInvited = true; updateNextButton();');
  h.say('user', 'next');
  assert.equal(h.state().stage, 'vision_goals');
  assert.equal(h.state().pending, 'lens_options');
  assert.equal(h.activeLabel(), 'Your goals');
  assert.equal(h.conversation.updates.length, 1);
  assert.match(h.conversation.updates[0], /^USER_ASKED_NEXT:.*said next/);
  assert.deepEqual(h.conversation.messages, []); // spoken path does not send a second "Next" turn

  h.tick(2000);
  h.say('user', 'let’s move on'); // typographic apostrophe
  assert.equal(h.state().pending, 'lens_options');
  assert.equal(h.state().stage, 'vision_goals');
  assert.equal(h.conversation.updates.length, 2);

  h.say('agent', STAGE4_OPEN);
  assert.equal(h.state().stage, 'lens_options');
  assert.equal(h.activeLabel(), 'Lens options');
});

test('session path: vision_goals next is lens_options; starter path goes through the tier gate', () => {
  const session = loadHarness('session');
  assert.equal(session.run('nextStageFor(convoState)'), 'lens_options');
  session.next('tap');
  session.say('agent', STAGE4_OPEN);
  assert.equal(session.state().stage, 'lens_options');

  const starter = loadHarness('starter');
  assert.equal(starter.state().tier, 'starter');
  assert.equal(starter.run('nextStageFor(convoState)'), 'tier_gate');
  starter.next('tap');
  assert.equal(starter.state().pending, 'tier_gate');
  assert.equal(starter.activeLabel(), 'Your goals'); // tier gate has no dot of its own
  starter.say('agent', "Let's talk about what comes next.");
  assert.equal(starter.state().stage, 'tier_gate');
  assert.equal(starter.activeLabel(), 'Your goals');
  assert.equal(starter.state().pending, null);
  assert.equal(starter.run('nextStageFor(convoState)'), 'readiness');

  starter.tick(2000);
  starter.next('tap');
  starter.say('agent', "Let's get you ready for your appointment.");
  assert.equal(starter.state().stage, 'readiness');
  assert.equal(starter.activeLabel(), 'Getting ready');
});

test('fallback: a track-entry sentence can move into Lens options if the exact opening was paraphrased', () => {
  const h = loadHarness('session');
  h.next('tap');
  h.say('agent', "Let's talk about your advanced technology lens options.");
  assert.equal(h.state().stage, 'lens_options');
  assert.equal(h.state().pending, null);
  assert.equal(h.state().track, 'A');
  assert.equal(h.activeLabel(), 'Lens options');
});

test('fallback never fires without a waiting Next request, and never skips two stages', () => {
  const h = loadHarness('session');
  h.say('agent', "Let's talk about your advanced technology lens options.");
  // Track is recorded, but the bar stays on Your goals because no Next was asked.
  assert.equal(h.state().stage, 'vision_goals');
  assert.equal(h.state().track, 'A');
  assert.equal(h.activeLabel(), 'Your goals');

  h.next('tap');
  h.say('agent', "Let's get you ready for your appointment.");
  assert.equal(h.state().stage, 'vision_goals');
  assert.equal(h.state().pending, 'lens_options');
  assert.equal(h.activeLabel(), 'Your goals');
});

test('upgrade mid-gate still leaves the next step to her sentence', () => {
  const h = loadHarness('starter');
  h.next('tap');
  h.say('agent', "Let's talk about what comes next.");
  assert.equal(h.state().stage, 'tier_gate');
  h.run('convoState.tier = "session"; convoState.tier_gate_outcome = "upgraded"; renderRoadmap(); updateProgressBar(); updateNextButton();');
  assert.equal(h.run('nextStageFor(convoState)'), 'lens_options');
  assert.equal(h.activeLabel(), 'Your goals');
  h.tick(2000);
  h.next('tap');
  assert.equal(h.state().stage, 'tier_gate');
  h.say('agent', STAGE4_OPEN);
  assert.equal(h.state().stage, 'lens_options');
  assert.equal(h.activeLabel(), 'Lens options');
});
