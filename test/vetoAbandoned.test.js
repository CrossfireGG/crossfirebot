import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crossfire-veto-abandoned-'));
process.env.BOT_DATA_PATH = path.join(tempDir, 'bot-data.json');

const { getVeto, saveVeto } = await import('../src/store.js');
const { createVetoBot } = await import('../src/veto.js');
const { vetoAbandoned } = await import('../src/vetoEngine.js');

const HOUR = 60 * 60 * 1000;
// Two days ahead: the store stamps updatedAt with the real clock.
const now = Date.now() + 2 * 24 * 60 * 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();

test('a veto is abandoned 12 hours after both its last change and its match time', () => {
  const running = { status: 'choosing_first_action', startedAt: iso(now - 13 * HOUR), updatedAt: iso(now - 13 * HOUR) };
  assert.equal(vetoAbandoned(running, now), true);
  assert.equal(vetoAbandoned({ ...running, updatedAt: iso(now - 11 * HOUR) }, now), false, 'something happened 11 hours ago');
  assert.equal(vetoAbandoned(running, now, now + 2 * HOUR), false, 'its match is still to come');
  assert.equal(vetoAbandoned({ ...running, status: 'active', pausedAt: iso(now - 13 * HOUR) }, now), true);
  assert.equal(vetoAbandoned({ ...running, status: 'complete' }, now), false, 'finished vetoes stay');
  assert.equal(vetoAbandoned({ ...running, status: 'canceled' }, now), false);
  assert.equal(vetoAbandoned({ status: 'active' }, now), false, 'no times at all: leave it alone');
});

test('the veto tick cancels abandoned vetoes and sends them to the website as canceled', async () => {
  await saveVeto({ matchId: '1-old', teamA: 'Elusive', teamB: 'CLUB 333', status: 'choosing_first_action', startedAt: iso(now - 14 * 24 * HOUR), turnDeadlineAt: iso(now - 14 * 24 * HOUR), turnTimedOutAt: iso(now - 14 * 24 * HOUR) });
  await saveVeto({ matchId: '1-live', teamA: 'Alpha', teamB: 'Bravo', status: 'active', startedAt: iso(now - HOUR), turnDeadlineAt: iso(now + HOUR) });
  await saveVeto({ matchId: '1-done', teamA: 'Charlie', teamB: 'Delta', status: 'complete', startedAt: iso(now - 14 * 24 * HOUR) });
  const before = await getVeto('1-old');

  const sent = [];
  const bot = createVetoBot({
    client: { channels: { fetch: async () => null } },
    config: { vetoNoticeMinutes: 60, vetoStartMinutes: 20, vetoSoonMinutes: 5 },
    faceit: null,
    deps: {},
    vetoPublisher: { publish: (veto) => sent.push(veto), retryFailed() {} }
  });
  const log = console.log;
  console.log = () => {};
  try {
    await bot.tick(now);
  } finally {
    console.log = log;
  }

  const old = await getVeto('1-old');
  assert.equal(old.status, 'canceled');
  assert.equal(old.cancelReason, 'abandoned');
  assert.ok(old.version > before.version, 'a higher version, so the website takes it');
  assert.deepEqual(sent.map((veto) => `${veto.matchId} ${veto.status}`), ['1-old canceled']);
  assert.equal((await getVeto('1-live')).status, 'active');
  assert.equal((await getVeto('1-done')).status, 'complete');

  // Already canceled: the next tick leaves it.
  await bot.tick(now + HOUR);
  assert.equal(sent.length, 1);
});
