// session-fixes-v1 (Martin's Nov 30 walkthrough): End asks first; lens highlights only fire
// when she names ONE category, overview lines keep all cards equal, delays are measured from
// when she started speaking, and a record_track_switch call no longer wipes her line's highlight.
// Local file reads only. No network, no Worker, no voice sessions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(process.env.APP_INDEX || join(root, 'index.html'), 'utf8');
const block = src.slice(src.indexOf('// ── session-visuals-v2 BEGIN'), src.indexOf('// ── session-visuals-v2 END'));
const pure = block.replace(/\(function initVisuals\(\) \{[\s\S]*?\}\)\(\);/, '');
const ctx = vm.createContext({ convoState: null, document: {}, console, URLSearchParams, location: { search: '' }, sessionStorage: null });
vm.runInContext(pure + ';Object.assign(globalThis,{visualCuePlan,visualSchedule,visualApplyCue,visualForStage,VISUAL_MIN_HOLD_MS});', ctx);
const V = ctx;
const L = V.visualForStage('lens_options');
const sched = (line, elapsed = 0) => [...V.visualSchedule(V.visualCuePlan('lens_options', line), elapsed)].map(s => ({ ...s }));

// Martin's live overview line (Nov 30, 8:42 PM CT session), unchanged
const OVERVIEW = "There are three main categories. Basic lenses give one focal point, usually distance, with glasses for the other ranges. Toric lenses are similar but also correct astigmatism. And advanced technology lenses are designed to give more than one focal point — some extend vision from distance into arm's length, and others are designed to cover the full range including reading.";

test('overview line names several categories: one "overview" cue, nothing bounces (toric included)', () => {
  assert.ok(new Set(V.visualCuePlan('lens_options', OVERVIEW.toLowerCase()).map(c => c.cue)).size >= 3);
  assert.deepEqual(sched(OVERVIEW.toLowerCase()), [{ cue: 'overview', delayMs: 0 }]);
  const lit = V.visualApplyCue({ ...L, category: 'edof' }, 'overview', 'A');
  assert.equal(lit.category, null); assert.equal(lit.slide, null);
});

test('a comparison line (two categories) keeps all cards equal', () => {
  assert.deepEqual(sched('extended-range lenses usually have milder halos, and full-range lenses cover reading too'), [{ cue: 'overview', delayMs: 0 }]);
});

test('direct question answer naming ONE category lights it at once (no speech-pace delay)', () => {
  const line = "great question. so far you've heard the overview, and here is more on how these work: edof stands for extended depth of focus.";
  assert.ok(V.visualCuePlan('lens_options', line)[0].delayMs > 3000); // old behaviour: ~6 s late
  assert.deepEqual(sched(line), [{ cue: 'edof', delayMs: 0 }]);
});

test('mixed line: delays measured from when she started speaking, passed cues collapse, later cues held apart', () => {
  const line = 'the ic-8 apthera, from bausch + lomb, is a small-aperture lens. ' + 'x'.repeat(60) + ' the light adjustable lens is different';
  const plan = V.visualCuePlan('lens_options', line);
  assert.deepEqual([...plan.map(c => c.cue)], ['ic8', 'lal']);
  const s0 = sched(line, 0);
  assert.ok(s0[0].delayMs < 500); assert.equal(s0[0].cue, 'ic8');
  assert.ok(s0[1].delayMs >= V.VISUAL_MIN_HOLD_MS);
  const late = sched(line, 60000); // text arrived long after she started: everything already said
  assert.deepEqual(late, [{ cue: 'lal', delayMs: 0 }]);
});

test('toric lesson keeps its layer on an overview cue', () => {
  const t = { ...L, slide: 'toric', category: null };
  assert.equal(V.visualApplyCue(t, 'overview', 'B').slide, 'toric');
});

test('overview cue never touches another stage', () => {
  const g = V.visualForStage('vision_goals');
  assert.deepEqual({ ...V.visualApplyCue(g, 'overview', 'A') }, { ...g });
});

test('runtime: cues timed from her audio start; record_track_switch replays her line', () => {
  assert.match(src, /if \(VISUALS_ENABLED\) ciqVisualOnMode\(mode\); \/\/ session-fixes-v1/);
  assert.match(block, /visualSchedule\(visualCuePlan\(stage, lower\), now - spokenAt\)/);
  assert.match(block, /if \(fromTool && last && Date\.now\(\) - last\.at < VISUAL_MAX_SPOKEN_MS\)/);
});

test('End conversation asks first: End session? / Yes, end / Keep going', () => {
  assert.match(src, /<div id="end-confirm" role="dialog" aria-modal="true"[^>]*hidden>/);
  assert.match(src, /<h2 id="end-confirm-title">End session\?<\/h2>/);
  assert.match(src, /<button id="end-confirm-keep" type="button">Keep going<\/button>/);
  assert.match(src, /<button id="end-confirm-yes" type="button">Yes, end<\/button>/);
  assert.doesNotMatch(src, /getElementById\('end-btn'\)\.addEventListener\('click', endConversation\)/);
  assert.match(src, /if \(summaryReady\) \{ endConversation\(\); return; \}\n  openEndConfirm\(\);/);
  assert.match(src, /#app:has\(#roadmap:not\(:empty\)\) #action-bar\{ margin-top:14px; \}/);
});
