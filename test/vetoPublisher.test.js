import test from 'node:test';
import assert from 'node:assert/strict';

import { applyServerBan, applyVetoAction, chooseFirstAction, chooseSide, createVeto, markTurnTimedOut, pauseVeto } from '../src/vetoEngine.js';
import { buildVetoPayload, createVetoPublisher } from '../src/vetoPublisher.js';

const match = { id: '1-abc', teamA: 'Alpha', teamB: 'Bravo' };
const mapPool = ['Ancient', 'Anubis', 'Dust2', 'Inferno', 'Mirage', 'Nuke', 'Train'];
const stored = { match: { ...match, round: 'Upper Bracket Semifinal', faceitUrl: 'https://www.faceit.com/en/cs2/room/1-abc', raw: { scheduled_at: 1795000000 } } };
const quietLog = { info() {}, warn() {}, error() {} };
const t0 = Date.parse('2026-12-05T19:40:00Z');

// The veto as the store hands it back: with a version and when it was started.
let version = 0;
const saved = (veto) => ({ ...veto, version: (version += 1), startedAt: '2026-12-05T19:40:00.000Z' });

function startedVeto(serverPool = []) {
  return chooseFirstAction(createVeto({ match, mapPool, seeds: { teamA: 1, teamB: 4 }, format: 'bo3', serverPool, now: t0 }), 'teamA', 'self', t0);
}

function completedVeto() {
  let veto = startedVeto(['Dallas', 'Chicago', 'New York']);
  veto = applyVetoAction(veto, 'teamA', 'Ancient', t0); // ban
  veto = applyVetoAction(veto, 'teamB', 'Anubis', t0); // ban
  veto = applyVetoAction(veto, 'teamA', 'Mirage', t0); // pick
  veto = chooseSide(veto, 'teamB', 'CT', t0);
  veto = applyVetoAction(veto, 'teamB', 'Nuke', t0); // pick
  veto = chooseSide(veto, 'teamA', 'T', t0);
  veto = applyVetoAction(veto, 'teamA', 'Dust2', t0); // ban
  veto = applyVetoAction(veto, 'teamB', 'Train', t0); // ban: Inferno is the decider
  veto = applyServerBan(veto, 'teamA', 'Chicago', t0);
  return applyServerBan(veto, 'teamB', 'New York', t0);
}

function fakeSite(statuses = []) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    const status = statuses.length ? statuses.shift() : 200;
    return { status, text: async () => (status < 300 ? '{"ok":true}' : 'nope') };
  };
  return { calls, fetchImpl };
}

const httpConfig = { vetoWebsiteEndpoint: 'https://site.test/api/vetoes', vetoWebsiteApiKey: 'secret', websiteTimeoutSeconds: 1, websiteMaxAttempts: 1 };

test('a veto in progress: the steps so far and whose turn it is', () => {
  let veto = startedVeto();
  veto = applyVetoAction(veto, 'teamA', 'Ancient', t0);
  veto = applyVetoAction(veto, 'teamB', 'Anubis', t0);
  veto = applyVetoAction(veto, 'teamA', 'Mirage', t0); // pick: Bravo chooses the side
  const payload = buildVetoPayload(saved(veto), stored, new Date(t0));

  assert.equal(payload.type, 'veto');
  assert.equal(payload.match_id, '1-abc');
  assert.equal(payload.status, 'in_progress');
  assert.equal(payload.paused, false);
  assert.deepEqual(payload.match, {
    faceit_match_id: '1-abc',
    faceit_url: 'https://www.faceit.com/en/cs2/room/1-abc',
    round: 'Upper Bracket Semifinal',
    team_a: 'Alpha',
    team_b: 'Bravo',
    scheduled_at: new Date(1795000000 * 1000).toISOString()
  });
  assert.equal(payload.best_of, 3);
  assert.deepEqual(payload.seeds, { team_a: 1, team_b: 4 });
  assert.equal(payload.higher_seed, 'team_a');
  assert.equal(payload.first_action_team, 'team_a');
  assert.deepEqual(payload.steps.map((step) => `${step.team_name} ${step.action} ${step.map}`), ['Alpha ban Ancient', 'Bravo ban Anubis', 'Alpha pick Mirage']);
  assert.deepEqual(payload.current_turn, { team: 'team_b', team_name: 'Bravo', action: 'side', map: 'Mirage', deadline_at: veto.turnDeadlineAt, timed_out: false });
  assert.equal(payload.result, null);
  assert.equal(payload.completed_at, null);

  const paused = buildVetoPayload(saved(markTurnTimedOut(pauseVeto(veto, t0), t0)), stored);
  assert.equal(paused.paused, true);
  assert.equal(paused.current_turn.deadline_at, null);
});

test('a finished veto: the maps in order with starting sides, the decider and the server', () => {
  const veto = completedVeto();
  assert.equal(veto.status, 'complete');
  const payload = buildVetoPayload(saved(veto), stored);

  assert.equal(payload.status, 'complete');
  assert.equal(payload.current_turn, null);
  assert.equal(payload.server, 'Dallas');
  assert.deepEqual(payload.server_bans.map((ban) => `${ban.team_name} ${ban.server}`), ['Alpha Chicago', 'Bravo New York']);
  assert.deepEqual(payload.steps[2], { number: 3, team: 'team_a', team_name: 'Alpha', action: 'pick', map: 'Mirage', side_chosen_by: 'team_b', side_chosen: 'CT' });
  assert.deepEqual(payload.result, {
    maps: [
      { order: 1, map: 'Mirage', picked_by: 'team_a', decider: false, starting_sides: { team_b: 'CT', team_a: 'T' } },
      { order: 2, map: 'Nuke', picked_by: 'team_b', decider: false, starting_sides: { team_a: 'T', team_b: 'CT' } },
      { order: 3, map: 'Inferno', picked_by: null, decider: true, starting_sides: null }
    ],
    awarded_map: null,
    starting_score: '0-0'
  });
  assert.equal(payload.completed_at, veto.completedAt);

  // Canceled and reset vetoes are sent too, so the site can take them down.
  assert.equal(buildVetoPayload({ ...saved(veto), status: 'reset' }).status, 'reset');
  assert.equal(buildVetoPayload({ ...saved(veto), status: 'canceled' }).result, null);
});

test('each change is sent in order with the key; saves the site would not see are skipped', async () => {
  const site = fakeSite();
  const publisher = createVetoPublisher(httpConfig, { getStoredMatch: async () => stored, fetchImpl: site.fetchImpl, log: quietLog });
  assert.equal(publisher.mode, 'http');

  // Not started yet: nothing is sent.
  await publisher.publish({ matchId: '1-abc', status: 'configured', version: 1 });
  await publisher.publish({ matchId: '1-abc', status: 'blocked', version: 2 });

  let veto = saved(startedVeto());
  publisher.publish(veto);
  publisher.publish({ ...veto, messageId: '123', version: veto.version + 1 }); // nothing the site shows
  veto = saved(applyVetoAction(veto, 'teamA', 'Ancient', t0));
  publisher.publish(veto);
  await publisher.idle();

  assert.equal(site.calls.length, 2);
  assert.equal(site.calls[0].url, 'https://site.test/api/vetoes');
  assert.equal(site.calls[0].headers.Authorization, 'Bearer secret');
  assert.equal(site.calls[0].headers['Content-Type'], 'application/json');
  assert.equal(site.calls[1].headers['Idempotency-Key'], `veto-1-abc-${veto.version}`);
  assert.deepEqual(site.calls.map((call) => call.body.steps.length), [0, 1]);
  assert.ok(site.calls[0].body.veto_version < site.calls[1].body.veto_version);

  // At startup everything is sent again; the site keeps the highest veto_version.
  const fresh = createVetoPublisher(httpConfig, { getStoredMatch: async () => stored, fetchImpl: site.fetchImpl, log: quietLog });
  await fresh.publishAll([veto, { matchId: '1-xyz', status: 'configured' }]);
  assert.equal(site.calls.length, 3);
});

test('a send the site missed is tried again on the next tick; a refused one is not', async () => {
  const site = fakeSite([503, 400]);
  const publisher = createVetoPublisher(httpConfig, { getStoredMatch: async () => stored, fetchImpl: site.fetchImpl, log: quietLog });
  const veto = saved(startedVeto());
  const down = await publisher.publish(veto);
  assert.equal(down.ok, false);
  const refused = await publisher.publish({ ...saved(startedVeto()), matchId: '1-other' });
  assert.equal(refused.ok, false);

  await publisher.retryFailed();
  assert.equal(site.calls.length, 3);
  assert.equal(site.calls[2].body.match_id, '1-abc');
  await publisher.retryFailed();
  assert.equal(site.calls.length, 3, 'nothing is left to retry');
});

test('with no VETO_WEBSITE_ENDPOINT nothing is sent and a broken site never stops the veto', async () => {
  let fetched = 0;
  const off = createVetoPublisher({}, { fetchImpl: async () => { fetched += 1; }, log: quietLog });
  assert.equal(off.mode, 'off');
  assert.equal((await off.publish(saved(startedVeto()))).ok, true);
  await off.publishAll([saved(startedVeto())]);
  assert.equal(fetched, 0);

  const broken = createVetoPublisher(httpConfig, { getStoredMatch: async () => stored, fetchImpl: async () => { throw new Error('ECONNRESET'); }, log: quietLog });
  const result = await broken.publish(saved(startedVeto()));
  assert.equal(result.ok, false);
  assert.match(result.error, /ECONNRESET/);
});

test('VETO_WEBSITE_ENDPOINT turns sending on and uses the CROSSFIREBOT_API_KEY unless it has its own key', async () => {
  const { getConfig } = await import('../src/config.js');
  const keys = ['DISCORD_TOKEN', 'DISCORD_CLIENT_ID', 'DISCORD_GUILD_ID', 'FACEIT_API_KEY', 'FACEIT_SOURCES', 'VETO_WEBSITE_ENDPOINT', 'VETO_WEBSITE_API_KEY', 'CROSSFIREBOT_API_KEY', 'WEBSITE_API_KEY', 'WEBSITE_ENDPOINT'];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    for (const key of keys) delete process.env[key];
    Object.assign(process.env, { DISCORD_TOKEN: 't', DISCORD_CLIENT_ID: '1', DISCORD_GUILD_ID: '2', FACEIT_API_KEY: 'k', FACEIT_SOURCES: 'championship:test-id:Test' });
    assert.equal(getConfig().vetoWebsiteEndpoint, null);

    process.env.VETO_WEBSITE_ENDPOINT = 'https://www.crossfire.to/api/vetoes';
    assert.throws(() => getConfig(), /VETO_WEBSITE_API_KEY/);
    process.env.CROSSFIREBOT_API_KEY = 'shared';
    assert.equal(getConfig().vetoWebsiteApiKey, 'shared');
    process.env.VETO_WEBSITE_API_KEY = 'own';
    assert.equal(getConfig().vetoWebsiteApiKey, 'own');
    process.env.VETO_WEBSITE_ENDPOINT = 'crossfire.to/api/vetoes';
    assert.throws(() => getConfig(), /http\(s\) URL/);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('a veto that has not started is not sent, even once its reminder went out', async () => {
  const site = fakeSite();
  const publisher = createVetoPublisher(httpConfig, { getStoredMatch: async () => stored, fetchImpl: site.fetchImpl, log: quietLog });
  for (const status of ['scheduled', 'configured', 'blocked', '', undefined]) await publisher.publish({ matchId: '1-abc', status, version: 1 });
  await publisher.publishAll([{ matchId: '1-abc', status: 'scheduled', version: 2 }]);
  assert.equal(site.calls.length, 0);
});
