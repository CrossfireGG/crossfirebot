// Sends each playoff map veto to the website as it happens, so the site can show the bans, picks,
// sides and server live and the final maps once it is done. See README "Veto website contract".
//
// createVetoPublisher(config, { getStoredMatch }) returns { mode, publish(veto), idle() }.
// publish(veto) is called after every save of a veto (src/veto.js) and never throws: the veto in
// Discord carries on whether the site is up or not. One veto's updates are sent one after another,
// so the site never gets an older step after a newer one, and a save that changes nothing the site
// shows is not sent again.

import { postJsonWithRetries } from './websitePublisher.js';
import { expectedVetoAction } from './vetoEngine.js';

export const VETO_PAYLOAD_VERSION = 1;

// Only vetoes that have started are sent. Before that a veto record can be 'scheduled' (the
// reminder went out), 'configured' (seeds set early) or 'blocked' (waiting for staff), and the site
// would show a veto page with nothing on it.
const SENT_STATUSES = new Set(['choosing_first_action', 'active', 'complete', 'reset', 'canceled']);
// The site was down or busy: worth sending again later.
const RETRY_LATER = new Set([408, 425, 429, 500, 502, 503, 504]);

const side = (team) => (team === 'teamA' ? 'team_a' : team === 'teamB' ? 'team_b' : null);

export function vetoPayloadStatus(veto) {
  const status = String(veto?.status || '');
  if (status === 'choosing_first_action' || status === 'active') return 'in_progress';
  return status; // complete, canceled, reset
}

// The JSON the site gets for one veto. stored is the bot's record of the match (for the round,
// FACEIT link and start time); it may be null.
export function buildVetoPayload(veto, stored = null, now = new Date()) {
  const match = stored?.match || {};
  const name = (team) => (team === 'teamA' ? veto.teamA : team === 'teamB' ? veto.teamB : null);
  const status = vetoPayloadStatus(veto);
  const inProgress = status === 'in_progress';
  const action = veto.status === 'choosing_first_action' ? 'first' : expectedVetoAction(veto);
  const turnTeam = action === 'side' ? veto.pendingSide?.team : veto.currentTeam;
  const final = veto.status === 'complete' ? veto.final : null;
  const finalMaps = final ? (final.maps || (final.playableMaps || []).map((map) => ({ map, knife: map === final.decider }))) : [];
  return {
    version: VETO_PAYLOAD_VERSION,
    source: 'crossfirebot',
    type: 'veto',
    match_id: veto.matchId,
    // Goes up by one every time the bot saves the veto: keep the highest one.
    veto_version: Number(veto.version) || 0,
    status,
    paused: inProgress && Boolean(veto.pausedAt),
    match: {
      faceit_match_id: veto.matchId,
      faceit_url: match.faceitUrl || null,
      round: match.round || match.categoryName || null,
      team_a: veto.teamA || match.teamA || null,
      team_b: veto.teamB || match.teamB || null,
      scheduled_at: scheduledAtIso(veto, match)
    },
    format: veto.format || null,
    best_of: veto.format === 'bo5_advantage' ? 5 : veto.format === 'bo3' ? 3 : null,
    seeds: { team_a: numberOrNull(veto.teamASeed), team_b: numberOrNull(veto.teamBSeed) },
    higher_seed: side(veto.higherSeedTeam),
    advantage_team: side(veto.advantageTeam),
    map_pool: [...(veto.mapPool || [])],
    first_action_team: side(veto.firstActionTeam),
    // Whose turn it is and what they have to do: first (choose who acts first), ban, pick, side
    // (choose a starting side on a picked map) or server (ban a server location).
    current_turn: inProgress && action && turnTeam ? {
      team: side(turnTeam),
      team_name: name(turnTeam),
      action,
      map: action === 'side' ? veto.pendingSide?.map || null : null,
      deadline_at: veto.pausedAt ? null : veto.turnDeadlineAt || null,
      // The time ran out. Nothing is chosen for the team: staff decide what happens.
      timed_out: Boolean(veto.turnTimedOutAt)
    } : null,
    // Map bans and picks in order. A pick gets its starting side once the other team chooses it.
    steps: (veto.actions || []).map((entry) => ({
      number: entry.index,
      team: side(entry.team),
      team_name: name(entry.team),
      action: entry.action,
      map: entry.map,
      side_chosen_by: side(entry.sideTeam),
      side_chosen: entry.side || null
    })),
    server_bans: (veto.serverActions || []).map((entry) => ({ number: entry.index, team: side(entry.team), team_name: name(entry.team), server: entry.server })),
    server: veto.server || null,
    // Only once the veto is complete: the maps to play, in order.
    result: final ? {
      maps: finalMaps.map((entry, index) => ({
        order: index + 1,
        map: entry.map,
        picked_by: side(entry.pickedBy),
        decider: Boolean(entry.knife),
        // Decider maps: knife round for sides, so no starting sides.
        starting_sides: entry.side && entry.sideTeam
          ? { [side(entry.sideTeam)]: entry.side, [side(entry.sideTeam === 'teamA' ? 'teamB' : 'teamA')]: entry.side === 'CT' ? 'T' : 'CT' }
          : null
      })),
      awarded_map: final.awardedMap || null,
      starting_score: final.startingScore || null
    } : null,
    started_at: veto.startedAt || null,
    completed_at: final ? veto.completedAt || null : null,
    sent_at: now.toISOString()
  };
}

export function createVetoPublisher(config, { getStoredMatch = async () => null, fetchImpl = globalThis.fetch, log = console, sleep } = {}) {
  const endpoint = config.vetoWebsiteEndpoint || null;
  const queues = new Map(); // matchId -> the promise of its last send
  const lastSent = new Map(); // matchId -> the last payload sent (without the fields that always change)
  const failed = new Map(); // matchId -> the veto whose send failed, for retryFailed()
  const mode = endpoint ? 'http' : 'off';
  if (endpoint && !fetchImpl) throw new Error('fetch is not available in this Node runtime');

  async function send(veto) {
    const stored = await getStoredMatch(veto.matchId).catch(() => null);
    const payload = buildVetoPayload(veto, stored);
    const { sent_at: _sentAt, veto_version: _version, ...shown } = payload;
    const key = JSON.stringify(shown);
    if (lastSent.get(veto.matchId) === key) return { ok: true, skipped: true };
    if (!endpoint) {
      lastSent.set(veto.matchId, key);
      return { ok: true, skipped: true };
    }
    const result = await postJsonWithRetries({
      endpoint,
      payload,
      headers: {
        Authorization: `Bearer ${config.vetoWebsiteApiKey}`,
        'Idempotency-Key': `veto-${veto.matchId}-${payload.veto_version}`,
        'User-Agent': 'crossfirebot-veto/1'
      },
      label: `veto ${veto.matchId} (v${payload.veto_version})`,
      timeoutMs: Math.max(1, Number(config.websiteTimeoutSeconds || 10)) * 1000,
      maxAttempts: Math.max(1, Number(config.websiteMaxAttempts || 3)),
      fetchImpl,
      log,
      ...(sleep ? { sleep } : {})
    });
    if (result.ok) {
      lastSent.set(veto.matchId, key);
      failed.delete(veto.matchId);
    } else {
      log.error?.(`[Veto] the website did not take veto ${veto.matchId} (v${payload.veto_version}): ${result.error}`);
      // The site was down or timed out: try again on the next tick. A 4xx means the site refused
      // this payload, and sending it again would not change that.
      if (result.status === null || RETRY_LATER.has(result.status)) failed.set(veto.matchId, veto);
    }
    return result;
  }

  function publish(veto) {
    if (!veto?.matchId || !SENT_STATUSES.has(String(veto.status || ''))) return Promise.resolve({ ok: true, skipped: true });
    const previous = queues.get(veto.matchId) || Promise.resolve();
    const next = previous.then(() => send(veto)).catch((error) => {
      log.error?.(`[Veto] sending veto ${veto.matchId} to the website failed: ${error?.message || error}`);
      return { ok: false, error: String(error?.message || error) };
    });
    queues.set(veto.matchId, next);
    next.finally(() => {
      if (queues.get(veto.matchId) === next) queues.delete(veto.matchId);
    });
    return next;
  }

  // Once a minute (the veto tick): send again what the site missed while it was down. A newer
  // save of the same veto replaces the failed one, so only the newest is sent.
  function retryFailed() {
    const vetoes = [...failed.values()];
    failed.clear();
    return Promise.all(vetoes.map((veto) => publish(veto)));
  }

  // At startup: every veto the bot has, so the site catches up on what happened while the bot
  // was down or before VETO_WEBSITE_ENDPOINT was set. The site keeps the highest veto_version, so
  // sending one it already has changes nothing.
  function publishAll(vetoes = []) {
    if (!endpoint) return Promise.resolve([]);
    return Promise.all(vetoes.map((veto) => publish(veto)));
  }

  // Resolves once everything queued so far has been sent (for tests and shutdown).
  async function idle() {
    while (queues.size) await Promise.all([...queues.values()]);
  }

  return { mode, endpoint, publish, publishAll, retryFailed, idle };
}

function scheduledAtIso(veto, match) {
  if (veto.scheduledAtIso) return veto.scheduledAtIso;
  const raw = Number(match.raw?.scheduled_at);
  return Number.isFinite(raw) && raw > 0 ? new Date(raw * 1000).toISOString() : null;
}

function numberOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) && value !== null && value !== undefined ? number : null;
}
