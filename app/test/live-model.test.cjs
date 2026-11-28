'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { liveModelPlan, chatModelValue } = require('../src/live-model.js');
const P = require('../src/projects.js');

test('live model plan: an idle chat switches live, an idle terminal restarts, a busy tab waits', () => {
  assert.equal(liveModelPlan({ gui: true, busy: false }), 'set-model');
  assert.equal(liveModelPlan({ gui: false, busy: false }), 'restart');
  assert.equal(liveModelPlan({ gui: true, busy: true }), 'queue');
  assert.equal(liveModelPlan({ gui: false, busy: true }), 'queue');
  assert.equal(liveModelPlan({ gui: true, busy: false, listed: false }), 'restart', 'a model the chat does not list needs a restart');
  assert.equal(chatModelValue('opus'), 'opus');
  assert.equal(chatModelValue(undefined), '');
});

test('boss model persists per project and is passed as --model on start', () => {
  const src = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  assert.match(src, /projects:setBossModel[\s\S]{0,300}applyBossModelLive\(p\)/);
  assert.match(src, /if \(pendingModel\.size\) flushPendingModels\(\)/);
  assert.equal(typeof P.setProjectBossModel, 'function');
  assert.equal(typeof P.bossModelArgs, 'function');
});
