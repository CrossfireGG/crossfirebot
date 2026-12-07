import fs from 'node:fs/promises';
import path from 'node:path';

import { arenaLinkConflict } from './arenaLogic.js';
import { STREAM_ACTIVE_STATUSES } from './streamRequest.js';

const dbPath = path.resolve(process.env.BOT_DATA_PATH || 'bot-data.json');
let mutationQueue = Promise.resolve();

async function readDb() {
  try {
    return JSON.parse(await fs.readFile(dbPath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') {
      return { matches: {}, schedules: {}, scheduleProposals: {} };
    }
    throw error;
  }
}

function normalizeDb(db) {
  return {
    ...db,
    schemaVersion: 2,
    matches: db.matches || {},
    schedules: db.schedules || {},
    scheduleProposals: db.scheduleProposals || {},
    sheetTeamRoles: db.sheetTeamRoles || {},
    teamMappings: db.teamMappings || {},
    vetoes: db.vetoes || {},
    streamRequests: db.streamRequests || {},
    adminTickets: db.adminTickets || {},
    auditLog: Array.isArray(db.auditLog) ? db.auditLog : [],
    sclDemos: db.sclDemos || {},
    sclMessages: db.sclMessages || {},
    mainStreamCoverage: db.mainStreamCoverage || {},
    matchConnections: db.matchConnections || {},
    mainStreamConnections: db.mainStreamConnections || legacyMainStreamConnections(db),
    seasons: Array.isArray(db.seasons) ? db.seasons : [],
    sheetSync: db.sheetSync || {},
    crewAvailability: db.crewAvailability || {},
    crewHistory: db.crewHistory || {},
    matchStats: db.matchStats || {},
    matchVetoes: db.matchVetoes || {},
    teamInfoCache: db.teamInfoCache || {},
    counters: db.counters || {},
    mainStreamForms: db.mainStreamForms || {},
    tickets: db.tickets || {},
    rosterChanges: db.rosterChanges || {},
    arenaLinks: db.arenaLinks || {},
    arenaMatches: db.arenaMatches || {},
    voiceRooms: { setup: db.voiceRooms?.setup || null, rooms: db.voiceRooms?.rooms || {} },
    reactionRoleMessages: db.reactionRoleMessages || {},
    picks: db.picks || {},
    vetoSettings: db.vetoSettings || {},
    arenaHub: db.arenaHub || {},
    registrationSettings: db.registrationSettings || {},
    registrationDrafts: db.registrationDrafts || {},
    registrations: db.registrations || {}
  };
}

async function writeDb(db) {
  await fs.writeFile(dbPath, JSON.stringify(normalizeDb(db), null, 2));
}

function mutateDb(mutator) {
  const operation = mutationQueue.then(async () => {
    const db = normalizeDb(await readDb());
    const result = await mutator(db);
    await writeDb(db);
    return result;
  });
  mutationQueue = operation.catch(() => null);
  return operation;
}

async function snapshot() {
  await mutationQueue;
  return normalizeDb(await readDb());
}

export async function saveMatch(match, discordIds) {
  return mutateDb((db) => {
    const existing = db.matches[match.id] || {};
    db.matches[match.id] = {
      match,
      discord: {
        ...(existing.discord || {}),
        ...discordIds
      },
      updatedAt: new Date().toISOString()
    };
  });
}

// Replaces every stale match record for one Discord channel with the new FACEIT
// match while preserving schedules, proposals, veto state, tickets, and streams.
export async function relinkMatchChannel(match, discordIds) {
  return mutateDb((db) => {
    const staleEntries = Object.entries(db.matches)
      .filter(([matchId, entry]) => matchId !== match.id && entry.discord?.channelId === discordIds.channelId)
      .sort(([, a], [, b]) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    const staleIds = staleEntries.map(([matchId]) => matchId);
    const staleIdSet = new Set(staleIds);
    const previous = staleEntries[0]?.[1] || null;

    const previousSchedule = staleIds
      .map((matchId) => db.schedules[matchId])
      .filter(Boolean)
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))[0] || null;
    if (previousSchedule && !db.schedules[match.id]) db.schedules[match.id] = previousSchedule;

    for (const proposal of Object.values(db.scheduleProposals)) {
      if (staleIdSet.has(proposal.matchId)) proposal.matchId = match.id;
    }
    for (const request of Object.values(db.streamRequests)) {
      if (!staleIdSet.has(request.matchId)) continue;
      request.matchId = match.id;
      request.faceitUrl = match.faceitUrl || request.faceitUrl;
      request.matchup = `${match.teamA} vs ${match.teamB}`;
    }
    for (const ticket of Object.values(db.adminTickets)) {
      if (staleIdSet.has(ticket.matchId)) ticket.matchId = match.id;
    }

    const previousVetoId = staleIds.find((matchId) => db.vetoes[matchId]);
    if (previousVetoId && !db.vetoes[match.id]) {
      db.vetoes[match.id] = { ...db.vetoes[previousVetoId], matchId: match.id };
    }

    for (const matchId of staleIds) {
      delete db.matches[matchId];
      delete db.schedules[matchId];
      delete db.vetoes[matchId];
    }

    db.matches[match.id] = {
      match,
      discord: {
        ...(previous?.discord || {}),
        ...discordIds
      },
      updatedAt: new Date().toISOString()
    };
    return { staleIds, discord: db.matches[match.id].discord };
  });
}

export async function saveMatchIntroMessageId(matchId, introMessageId) {
  return mutateDb((db) => {
    if (!db.matches[matchId]) return;
    db.matches[matchId].discord = {
      ...(db.matches[matchId].discord || {}),
      introMessageId
    };
    db.matches[matchId].updatedAt = new Date().toISOString();
  });
}

export async function listStoredMatches() {
  const db = await snapshot();
  return Object.values(db.matches);
}

export async function getStoredMatch(matchId) {
  const db = await snapshot();
  return db.matches[matchId] || null;
}

export async function getStoredMatchByChannel(channelId) {
  const db = await snapshot();
  return Object.values(db.matches).find((entry) => entry.discord?.channelId === channelId) || null;
}

export async function getSheetTeamRoleIds(guildId) {
  const db = await snapshot();
  return db.sheetTeamRoles[guildId] || {};
}

export async function saveSheetTeamRoleIds(guildId, roleIdsByTeamName) {
  return mutateDb((db) => {
    db.sheetTeamRoles[guildId] = {
      ...(db.sheetTeamRoles[guildId] || {}),
      ...roleIdsByTeamName,
      updatedAt: new Date().toISOString()
    };
  });
}

export async function saveSchedule(matchId, schedule) {
  return mutateDb((db) => {
    db.schedules[matchId] = {
      ...(db.schedules[matchId] || {}),
      ...schedule,
      updatedAt: new Date().toISOString()
    };
  });
}

export async function getSchedule(matchId) {
  const db = await snapshot();
  return db.schedules[matchId] || null;
}

export async function saveScheduleProposal(proposal) {
  return mutateDb((db) => {
    const existing = db.scheduleProposals[proposal.id] || {};
    db.scheduleProposals[proposal.id] = {
      ...existing,
      ...proposal,
      createdAt: existing.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
  });
}

export async function getScheduleProposal(proposalId) {
  const db = await snapshot();
  return db.scheduleProposals[proposalId] || null;
}

export async function getLatestOpenScheduleProposalForMatch(matchId) {
  const db = await snapshot();
  return Object.values(db.scheduleProposals)
    .filter((proposal) => proposal.matchId === matchId && !proposal.accepted && !proposal.declined && !proposal.canceled)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0] || null;
}

export async function acceptScheduleProposal(proposalId, acceptedBy) {
  return mutateDb((db) => {
    const proposal = db.scheduleProposals[proposalId];
    if (!proposal || proposal.declined || proposal.canceled || proposal.accepted) return null;
    db.scheduleProposals[proposalId] = {
      ...proposal,
      accepted: true,
      acceptedBy,
      updatedAt: new Date().toISOString()
    };
    db.schedules[proposal.matchId] = {
      ...(db.schedules[proposal.matchId] || {}),
      scheduledAt: proposal.scheduledAt,
      scheduledAtIso: proposal.scheduledAtIso || null,
      timezone: proposal.timezone,
      proposedBy: proposal.proposedBy,
      acceptedBy,
      proposalId,
      kind: proposal.kind || 'schedule',
      updatedAt: new Date().toISOString()
    };
    return db.scheduleProposals[proposalId];
  });
}

export async function approveScheduleProposal(proposalId, approvedBy) {
  return mutateDb((db) => {
    const proposal = db.scheduleProposals[proposalId];
    if (!proposal || proposal.canceled || proposal.adminDenied || proposal.adminApproved) return null;
    db.scheduleProposals[proposalId] = {
      ...proposal,
      adminApproved: true,
      approvedBy,
      updatedAt: new Date().toISOString()
    };
    db.schedules[proposal.matchId] = {
      ...(db.schedules[proposal.matchId] || {}),
      scheduledAt: proposal.scheduledAt,
      scheduledAtIso: proposal.scheduledAtIso || db.schedules[proposal.matchId]?.scheduledAtIso || null,
      timezone: proposal.timezone,
      adminApproved: true,
      approvedBy,
      overrideReason: proposal.overrideReason || null,
      updatedAt: new Date().toISOString()
    };
    return db.scheduleProposals[proposalId];
  });
}

export async function denyScheduleProposal(proposalId, deniedBy, reason = '') {
  return mutateDb((db) => {
    const proposal = db.scheduleProposals[proposalId];
    if (!proposal || proposal.canceled || proposal.adminApproved || proposal.adminDenied) return null;
    db.scheduleProposals[proposalId] = {
      ...proposal,
      adminDenied: true,
      deniedBy,
      denialReason: reason || null,
      updatedAt: new Date().toISOString()
    };
    return db.scheduleProposals[proposalId];
  });
}

export async function declineScheduleProposal(proposalId, declinedBy) {
  return mutateDb((db) => {
    const proposal = db.scheduleProposals[proposalId];
    if (!proposal || proposal.accepted || proposal.declined || proposal.canceled) return null;
    db.scheduleProposals[proposalId] = {
      ...proposal,
      declined: true,
      declinedBy,
      updatedAt: new Date().toISOString()
    };
    return db.scheduleProposals[proposalId];
  });
}

export async function cancelScheduleProposal(proposalId, canceledBy) {
  return mutateDb((db) => {
    const proposal = db.scheduleProposals[proposalId];
    if (!proposal || proposal.accepted || proposal.declined || proposal.canceled || proposal.adminApproved) return null;
    db.scheduleProposals[proposalId] = {
      ...proposal,
      canceled: true,
      canceledBy,
      updatedAt: new Date().toISOString()
    };
    return db.scheduleProposals[proposalId];
  });
}

export async function listSchedules() {
  return Object.entries((await snapshot()).schedules)
    .map(([matchId, schedule]) => ({ matchId, ...schedule }));
}

export async function listScheduleProposals() {
  return Object.values((await snapshot()).scheduleProposals);
}

export async function saveTeamMapping(scopeKey, mapping) {
  return mutateDb((db) => {
    db.teamMappings[scopeKey] ||= {};
    const identity = String(mapping.identity || mapping.faceitTeamId || '').trim();
    if (!identity) throw new Error('Team mapping identity is required');
    const existing = db.teamMappings[scopeKey][identity] || {};
    db.teamMappings[scopeKey][identity] = {
      ...existing,
      ...mapping,
      identity,
      aliases: [...new Set([...(existing.aliases || []), ...(mapping.aliases || []), mapping.teamName].filter(Boolean))],
      createdAt: existing.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    return db.teamMappings[scopeKey][identity];
  });
}

export async function listTeamMappings(scopeKey) {
  return Object.values((await snapshot()).teamMappings[scopeKey] || {});
}

export async function saveVeto(veto, expectedVersion = null) {
  return mutateDb((db) => {
    const existing = db.vetoes[veto.matchId] || null;
    if (expectedVersion !== null && Number(existing?.version || 0) !== Number(expectedVersion)) {
      const error = new Error('This veto changed before your action was processed. Refresh and try again.');
      error.code = 'STALE_VETO';
      throw error;
    }
    db.vetoes[veto.matchId] = {
      ...(existing || {}),
      ...veto,
      version: Number(existing?.version || 0) + 1,
      createdAt: existing?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    return db.vetoes[veto.matchId];
  });
}

// Veto settings staff change from Discord: { mapPool: [7 maps], mapPoolSetBy, mapPoolSetAt }.
export async function getVetoSettings() {
  return (await snapshot()).vetoSettings || {};
}

export async function saveVetoSettings(patch) {
  return mutateDb((db) => {
    db.vetoSettings = { ...(db.vetoSettings || {}), ...patch };
    return { ...db.vetoSettings };
  });
}

export async function getVeto(matchId) {
  return (await snapshot()).vetoes[matchId] || null;
}

export async function listVetoes() {
  return Object.values((await snapshot()).vetoes);
}

export async function createStreamRequest(request) {
  return mutateDb((db) => {
    if (db.streamRequests[request.id]) throw new Error('Stream request ID already exists');
    db.streamRequests[request.id] = {
      ...request,
      status: request.status || 'pending',
      version: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    return db.streamRequests[request.id];
  });
}

export async function createStreamRequestUnlessActive(request) {
  return mutateDb((db) => {
    const activeStatuses = new Set(STREAM_ACTIVE_STATUSES);
    const existing = Object.values(db.streamRequests).find((entry) => {
      if (entry.requesterId !== request.requesterId || !activeStatuses.has(entry.status)) return false;
      if (request.matchId) return entry.matchId === request.matchId;
      return !entry.matchId && entry.faceitUrl === request.faceitUrl;
    });
    if (existing) return { created: false, request: existing };

    db.streamRequests[request.id] = {
      ...request,
      status: request.status || 'pending',
      version: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    return { created: true, request: db.streamRequests[request.id] };
  });
}

export async function getStreamRequest(id) {
  return (await snapshot()).streamRequests[id] || null;
}

export async function listStreamRequests(filters = {}) {
  return Object.values((await snapshot()).streamRequests).filter((request) =>
    (!filters.status || request.status === filters.status) &&
    (!filters.matchId || request.matchId === filters.matchId) &&
    (!filters.requesterId || request.requesterId === filters.requesterId)
  );
}

export async function updateStreamRequest(id, patch, allowedStatuses = null) {
  return mutateDb((db) => {
    const existing = db.streamRequests[id];
    if (!existing) return null;
    if (allowedStatuses && !allowedStatuses.includes(existing.status)) return null;
    db.streamRequests[id] = {
      ...existing,
      ...patch,
      version: Number(existing.version || 0) + 1,
      updatedAt: new Date().toISOString()
    };
    return db.streamRequests[id];
  });
}

// Approval is a two-step claim so that two staff members racing on the same
// card cannot both approve, and so a website publish that fails or is
// interrupted by a restart is visible and retryable instead of silently lost.
export async function claimStreamApproval(id, actorId) {
  return transitionStreamRequest(id, ['pending'], 'approving', {
    reviewedBy: actorId,
    reviewedAt: new Date().toISOString(),
    denialReason: null,
    lastPublishError: null
  });
}

export async function claimStreamRepublish(id, actorId = null) {
  return transitionStreamRequest(id, ['publish_failed'], 'approving', {
    ...(actorId ? { republishRequestedBy: actorId } : {}),
    lastPublishError: null
  });
}

export async function recordStreamPublishResult(id, { ok, websiteId = null, error = null }) {
  return mutateDb((db) => {
    const existing = db.streamRequests[id];
    if (!existing || existing.status !== 'approving') return null;
    const now = new Date().toISOString();
    db.streamRequests[id] = {
      ...existing,
      status: ok ? 'approved' : 'publish_failed',
      publishAttempts: Number(existing.publishAttempts || 0) + 1,
      websiteId: ok ? (websiteId || existing.websiteId || null) : existing.websiteId || null,
      websitePublishedAt: ok ? now : existing.websitePublishedAt || null,
      websiteSyncError: ok ? null : existing.websiteSyncError || null,
      lastPublishError: ok ? null : String(error || 'unknown error'),
      version: Number(existing.version || 0) + 1,
      updatedAt: now
    };
    return db.streamRequests[id];
  });
}

// Called on startup: anything still `approving` was interrupted mid-publish.
export async function recoverInterruptedStreamPublishes() {
  return mutateDb((db) => {
    const recovered = [];
    const now = new Date().toISOString();
    for (const request of Object.values(db.streamRequests)) {
      if (request.status !== 'approving') continue;
      db.streamRequests[request.id] = {
        ...request,
        status: 'publish_failed',
        lastPublishError: 'Bot restarted while publishing to the website; retry needed.',
        version: Number(request.version || 0) + 1,
        updatedAt: now
      };
      recovered.push(db.streamRequests[request.id]);
    }
    return recovered;
  });
}

// Requests saved while the staff channel was unreachable, so they can be re-posted.
export async function listStreamRequestsAwaitingStaffPost() {
  return Object.values((await snapshot()).streamRequests).filter((request) =>
    ['pending', 'submission_failed'].includes(request.status) && !request.staffMessageId
  );
}

function transitionStreamRequest(id, fromStatuses, toStatus, patch = {}) {
  return mutateDb((db) => {
    const existing = db.streamRequests[id];
    if (!existing || !fromStatuses.includes(existing.status)) return null;
    db.streamRequests[id] = {
      ...existing,
      ...patch,
      status: toStatus,
      version: Number(existing.version || 0) + 1,
      updatedAt: new Date().toISOString()
    };
    return db.streamRequests[id];
  });
}

export async function claimStreamDeliveryPrompt(matchId, force = false) {
  return mutateDb((db) => {
    const requests = Object.values(db.streamRequests).filter((request) =>
      request.matchId === matchId && request.status === 'approved'
    );
    if (!requests.length || (!force && requests.every((request) => request.deliveryPromptSentAt))) return null;
    const claimedAt = new Date().toISOString();
    for (const request of requests) {
      db.streamRequests[request.id] = {
        ...request,
        deliveryPromptSentAt: claimedAt,
        deliveryPromptMessageId: null,
        version: Number(request.version || 0) + 1,
        updatedAt: claimedAt
      };
    }
    return requests.map((request) => db.streamRequests[request.id]);
  });
}

export async function claimPostCastReminder(id) {
  return mutateDb((db) => {
    const existing = db.streamRequests[id];
    const claimedAt = Date.parse(existing?.postCastReminderClaimedAt || '');
    const claimIsFresh = Number.isFinite(claimedAt) && Date.now() - claimedAt < 10 * 60 * 1000;
    if (!existing || existing.status !== 'approved' || existing.postCastReminderSentAt || claimIsFresh) {
      return null;
    }
    db.streamRequests[id] = {
      ...existing,
      postCastReminderClaimedAt: new Date().toISOString(),
      version: Number(existing.version || 0) + 1,
      updatedAt: new Date().toISOString()
    };
    return db.streamRequests[id];
  });
}

export async function saveAdminTicket(ticket) {
  return mutateDb((db) => {
    const existing = db.adminTickets[ticket.id] || {};
    db.adminTickets[ticket.id] = {
      ...existing,
      ...ticket,
      createdAt: existing.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    return db.adminTickets[ticket.id];
  });
}

export async function listAdminTickets(filters = {}) {
  return Object.values((await snapshot()).adminTickets).filter((ticket) =>
    (!filters.status || ticket.status === filters.status) &&
    (!filters.matchId || ticket.matchId === filters.matchId)
  );
}

export async function appendAuditLog(event) {
  return mutateDb((db) => {
    const entry = {
      id: event.id || `audit-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      ...event,
      timestamp: event.timestamp || new Date().toISOString()
    };
    db.auditLog.push(entry);
    if (db.auditLog.length > 5000) db.auditLog.splice(0, db.auditLog.length - 5000);
    return entry;
  });
}

export async function listAuditLog(filters = {}) {
  return (await snapshot()).auditLog.filter((entry) =>
    (!filters.matchId || entry.matchId === filters.matchId) &&
    (!filters.type || entry.type === filters.type)
  );
}

export async function savePostedSclDemo(matchId, map) {
  const db = normalizeDb(await readDb());
  const key = sclDemoKey(matchId, map.map_number, map.viewer_url);
  db.sclDemos[key] = {
    matchId,
    mapNumber: map.map_number,
    mapName: map.map_name,
    viewerUrl: map.viewer_url,
    postedAt: new Date().toISOString()
  };
  await writeDb(db);
}

export async function getSclDiscordMessage(matchId) {
  const db = normalizeDb(await readDb());
  return db.sclMessages[matchId] || null;
}

export async function saveSclDiscordMessage(matchId, channelId, messageId) {
  const db = normalizeDb(await readDb());
  db.sclMessages[matchId] = {
    matchId,
    channelId,
    messageId,
    updatedAt: new Date().toISOString()
  };
  await writeDb(db);
  return db.sclMessages[matchId];
}

function sclDemoKey(matchId, mapNumber, viewerUrl) {
  return `${matchId}:${mapNumber}:${viewerUrl}`;
}

// Matches the official CROSSFIRE broadcast is covering (`/cf mainstream`).
export async function saveMainStreamCoverage(matchId, patch) {
  return mutateDb((db) => {
    db.mainStreamCoverage[matchId] = {
      ...(db.mainStreamCoverage[matchId] || {}),
      ...patch,
      matchId,
      updatedAt: new Date().toISOString()
    };
    return db.mainStreamCoverage[matchId];
  });
}

// Takes a match off the main stream (the whole record goes; putting it back starts fresh).
export async function deleteMainStreamCoverage(matchId) {
  return mutateDb((db) => {
    const existing = db.mainStreamCoverage[matchId] || null;
    delete db.mainStreamCoverage[matchId];
    return existing;
  });
}

export async function getMainStreamCoverage(matchId) {
  return (await snapshot()).mainStreamCoverage[matchId] || null;
}

export async function listMainStreamCoverage() {
  return Object.values((await snapshot()).mainStreamCoverage || {});
}

// Main stream post-cast forms: one per stream day and channel (Twitch only has numbers for the
// whole stream), keyed by their request ID ("MS-2026-11-10"). Same form field names as a stream
// request. Created once, so a day's form is only posted once.
export async function listMainStreamForms() {
  return Object.values((await snapshot()).mainStreamForms || {});
}

export async function createMainStreamForm(form) {
  return mutateDb((db) => {
    db.mainStreamForms = db.mainStreamForms || {};
    if (!form?.id || db.mainStreamForms[form.id]) return null;
    db.mainStreamForms[form.id] = { ...form, createdAt: new Date().toISOString() };
    return { ...db.mainStreamForms[form.id] };
  });
}

export async function updateMainStreamForm(id, patch) {
  return mutateDb((db) => {
    const form = db.mainStreamForms?.[id];
    if (!form) return null;
    db.mainStreamForms[id] = { ...form, ...patch };
    return { ...db.mainStreamForms[id] };
  });
}

// Claims the match-time "Main Stream Connection Needed" prompt once per match. `force` claims it
// again (`!sendip <link> main` reposts the prompt).
export async function claimMainStreamDeliveryPrompt(matchId, force = false) {
  return mutateDb((db) => {
    const coverage = db.mainStreamCoverage[matchId];
    if (!coverage || (!force && coverage.deliveryPromptSentAt)) return null;
    coverage.deliveryPromptSentAt = new Date().toISOString();
    return { ...coverage };
  });
}

export async function listMainStreamCoverageMatchIds() {
  return Object.keys((await snapshot()).mainStreamCoverage || {});
}

// The daily open matches post: claimed once per Eastern date, so restarts or overlapping ticks
// never post twice.
export async function getOpenMatchesDigest() {
  return (await snapshot()).openMatchesDigest || null;
}

export async function claimOpenMatchesDigest(dateKey) {
  return mutateDb((db) => {
    if (db.openMatchesDigest?.dateKey === dateKey) return false;
    db.openMatchesDigest = { dateKey, claimedAt: new Date().toISOString() };
    return true;
  });
}

export async function saveOpenMatchesDigest(patch) {
  return mutateDb((db) => {
    db.openMatchesDigest = { ...(db.openMatchesDigest || {}), ...patch };
    return db.openMatchesDigest;
  });
}

// Last connection details staff entered for a match's community casters (CSTV connect / server IP),
// so a caster approved later gets them without asking staff again. Never used for the main stream.
export async function saveMatchConnection(matchId, connection) {
  return mutateDb((db) => {
    db.matchConnections[matchId] = { ...connection, matchId };
    return db.matchConnections[matchId];
  });
}

export async function getMatchConnection(matchId) {
  return (await snapshot()).matchConnections[matchId] || null;
}

// The main stream's own connection details for a match, posted for the crew in #request-ip and
// never DMed to community casters. Kept when the match comes off the main stream, so putting it
// back posts them again.
export async function saveMainStreamConnection(matchId, connection) {
  return mutateDb((db) => {
    db.mainStreamConnections[matchId] = { ...connection, matchId };
    return db.mainStreamConnections[matchId];
  });
}

export async function getMainStreamConnection(matchId) {
  return (await snapshot()).mainStreamConnections[matchId] || null;
}

// Before the main stream had its own IP, one IP per match went to the casters and the crew alike.
// Main stream matches whose IP was already posted for the crew keep it as their main stream IP.
function legacyMainStreamConnections(db) {
  const connections = {};
  for (const [matchId, connection] of Object.entries(db.matchConnections || {})) {
    if (db.mainStreamCoverage?.[matchId]?.ipMessageId) connections[matchId] = { ...connection };
  }
  return connections;
}

// Seasons and their round windows (`/cf season`). See src/season.js for the rules.
export async function listSeasons() {
  return (await snapshot()).seasons;
}

// `plan` gets a copy of the seasons and returns { seasons, ... } to save, or { error } to save nothing.
export async function updateSeasons(plan) {
  return mutateDb((db) => {
    const result = plan(db.seasons.map((season) => ({ ...season })));
    if (result && !result.error && Array.isArray(result.seasons)) db.seasons = result.seasons;
    return result;
  });
}

// Runs once per data file: copies the old hard-coded season in when no season was ever saved.
export async function seedSeasonsOnce(seed) {
  return mutateDb((db) => {
    if (db.seasons.length || db.seasonsSeededAt) return null;
    const now = new Date().toISOString();
    const season = { ...seed, rounds: seed.rounds.map((round) => ({ ...round })), createdBy: null, createdAt: now, updatedAt: now };
    db.seasons = [season];
    db.seasonsSeededAt = now;
    return season;
  });
}

// What the bot has already written to the Google Sheet per match (results, stats ticks), so each
// is written once. Keys look like "result:<matchId>" and "stats:<matchId>".
export async function getSheetSync() {
  return (await snapshot()).sheetSync || {};
}

export async function updateSheetSync(key, patch) {
  return mutateDb((db) => {
    db.sheetSync[key] = { ...(db.sheetSync[key] || {}), ...patch, updatedAt: new Date().toISOString() };
    return db.sheetSync[key];
  });
}

// Crew availability: the last sheet read, Discord links for sheet names, reminder state.
export async function getCrewAvailability() {
  return (await snapshot()).crewAvailability || {};
}

// `mutator` changes the crewAvailability object in place; its return value is passed back.
export async function updateCrewAvailability(mutator) {
  return mutateDb((db) => {
    db.crewAvailability = db.crewAvailability || {};
    return mutator(db.crewAvailability);
  });
}

// Every main stream match with its schedule record, from one read of the data file.
export async function listMainStreamCoverageWithSchedules() {
  const db = await snapshot();
  return Object.values(db.mainStreamCoverage || {}).map((coverage) => ({
    coverage,
    schedule: db.schedules[coverage.matchId] || null
  }));
}

// Main stream crews imported from Schedule channel posts (for season stats only).
export async function listCrewHistory() {
  return Object.values((await snapshot()).crewHistory || {});
}

export async function saveCrewHistory(records) {
  return mutateDb((db) => {
    db.crewHistory = db.crewHistory || {};
    for (const record of records) {
      if (record?.matchId) db.crewHistory[record.matchId] = { ...record, savedAt: new Date().toISOString() };
    }
    return Object.keys(db.crewHistory).length;
  });
}

// FACEIT per-map stats of finished matches (compact; they never change once a match is over).
export async function getMatchStatsCache() {
  return (await snapshot()).matchStats || {};
}

export async function saveMatchStats(entries) {
  return mutateDb((db) => {
    db.matchStats = db.matchStats || {};
    for (const [matchId, stats] of Object.entries(entries || {})) db.matchStats[matchId] = stats;
    return Object.keys(db.matchStats).length;
  });
}

// FACEIT map vetoes of finished matches (compact; final once a match is over). A match FACEIT has
// no veto for is stored as { actions: [] } so it is not asked for again.
export async function getMatchVetoCache() {
  return (await snapshot()).matchVetoes || {};
}

export async function saveMatchVetoes(entries) {
  return mutateDb((db) => {
    db.matchVetoes = db.matchVetoes || {};
    for (const [matchId, veto] of Object.entries(entries || {})) db.matchVetoes[matchId] = veto;
    return Object.keys(db.matchVetoes).length;
  });
}

// Support tickets, keyed by ticket number ("0042"). The number comes from a counter, so each one is
// unique even across restarts.
export async function createTicket(fields) {
  return mutateDb((db) => {
    db.counters = db.counters || {};
    db.tickets = db.tickets || {};
    db.counters.ticketNumber = Number(db.counters.ticketNumber || 0) + 1;
    const number = db.counters.ticketNumber;
    const id = String(number).padStart(4, '0');
    db.tickets[id] = { ...fields, id, number, status: 'open', createdAt: new Date().toISOString() };
    return { ...db.tickets[id] };
  });
}

export async function saveTicket(id, patch) {
  return mutateDb((db) => {
    const ticket = db.tickets?.[id];
    if (!ticket) return null;
    db.tickets[id] = { ...ticket, ...patch, updatedAt: new Date().toISOString() };
    return { ...db.tickets[id] };
  });
}

export async function getTicket(id) {
  return (await snapshot()).tickets?.[id] || null;
}

export async function listTickets({ status = null } = {}) {
  return Object.values((await snapshot()).tickets || {}).filter((ticket) => !status || ticket.status === status);
}

// Confirmed roster changes (one per admin post in Roster Change Requests): what to undo, what
// FACEIT should show, and the Done / Undo / reminder state. Keyed "rc12".
export async function createRosterChange(fields) {
  return mutateDb((db) => {
    db.counters = db.counters || {};
    db.rosterChanges = db.rosterChanges || {};
    db.counters.rosterChange = Number(db.counters.rosterChange || 0) + 1;
    const id = `rc${db.counters.rosterChange}`;
    db.rosterChanges[id] = { ...fields, id, createdAt: new Date().toISOString() };
    return { ...db.rosterChanges[id] };
  });
}

export async function saveRosterChange(id, patch) {
  return mutateDb((db) => {
    const record = db.rosterChanges?.[id];
    if (!record) return null;
    db.rosterChanges[id] = { ...record, ...patch, updatedAt: new Date().toISOString() };
    return { ...db.rosterChanges[id] };
  });
}

export async function getRosterChange(id) {
  return (await snapshot()).rosterChanges?.[id] || null;
}

// Crossfire Arena: which Discord account each FACEIT player is ({ [faceitPlayerId]: link }), and
// the games that have team voice channels right now ({ [faceitMatchId]: record }).
export async function listArenaLinks() {
  return (await snapshot()).arenaLinks || {};
}

// Links a FACEIT account to a Discord account. One FACEIT account per Discord account and the other
// way round; replace: true (staff) moves the link instead of refusing.
// { ok: true, link, replaced: [links removed] } | { ok: false, reason: 'taken' | 'other', existing }
export async function linkArenaPlayer({ playerId, nickname, discordId, source, linkedBy = null }, { replace = false } = {}) {
  return mutateDb((db) => {
    db.arenaLinks = db.arenaLinks || {};
    const check = arenaLinkConflict(db.arenaLinks, { playerId, discordId });
    if (!check.ok && !replace) return check;
    const replaced = [];
    for (const [id, link] of Object.entries(db.arenaLinks)) {
      if (id === playerId ? link.discordId !== discordId : link.discordId === discordId) {
        replaced.push(link);
        delete db.arenaLinks[id];
      }
    }
    const link = { playerId, nickname, discordId, source, linkedBy, linkedAt: new Date().toISOString() };
    db.arenaLinks[playerId] = link;
    return { ok: true, link, replaced };
  });
}

// Removes the links of a Discord account and/or a FACEIT account. Returns the removed links.
export async function unlinkArenaPlayer({ discordId = null, playerId = null }) {
  return mutateDb((db) => {
    const removed = [];
    for (const [id, link] of Object.entries(db.arenaLinks || {})) {
      if ((discordId && link.discordId === discordId) || (playerId && id === playerId)) {
        removed.push(link);
        delete db.arenaLinks[id];
      }
    }
    return removed;
  });
}

export async function listArenaMatches() {
  return Object.values((await snapshot()).arenaMatches || {});
}

export async function saveArenaMatch(id, patch) {
  return mutateDb((db) => {
    db.arenaMatches = db.arenaMatches || {};
    db.arenaMatches[id] = { ...(db.arenaMatches[id] || {}), ...patch, id };
    return { ...db.arenaMatches[id] };
  });
}

export async function deleteArenaMatch(id) {
  return mutateDb((db) => {
    if (db.arenaMatches) delete db.arenaMatches[id];
    return true;
  });
}

// Arena match data in Discord (src/arenaHub.js): the card message of each live match, the pinned
// board, queue and leaderboard messages, the rank roles and who holds which, the last decay day
// and weekly recap, how far the load of older matches has got, and finished matches still
// waiting for their stats.
//   { cards: { [matchId]: messageId }, pending: { [matchId]: { since, number, voice } }, backfill: { offset, done },
//     boardMessageId, boardChannelId, queueMessageId, queueChannelId, leaderboardMessageId, leaderboardChannelId,
//     rankRoles: { spark: roleId, ... }, rankRoleByDiscord: { [discordId]: rankKey }, lastDecayDay, lastRecapWeek }
export async function getArenaHubState() {
  const state = (await snapshot()).arenaHub || {};
  return { ...state, cards: { ...(state.cards || {}) }, pending: { ...(state.pending || {}) } };
}

// cards and pending are merged by key; a null value removes that key.
export async function saveArenaHubState(patch) {
  return mutateDb((db) => {
    const current = db.arenaHub || {};
    const merge = (key) => {
      const merged = { ...(current[key] || {}), ...(patch[key] || {}) };
      for (const [id, value] of Object.entries(merged)) if (value === null || value === undefined) delete merged[id];
      return merged;
    };
    db.arenaHub = { ...current, ...patch, cards: merge('cards'), pending: merge('pending'), drafts: merge('drafts') };
    return { ...db.arenaHub };
  });
}

// Join To Create voice: { setup: { categoryId, channelId } | null, rooms: { [channelId]: room } }.
export async function getVoiceRooms() {
  return (await snapshot()).voiceRooms;
}

export async function saveVoiceRoomSetup(setup) {
  return mutateDb((db) => {
    db.voiceRooms.setup = { ...(db.voiceRooms.setup || {}), ...setup };
    return { ...db.voiceRooms.setup };
  });
}

export async function saveVoiceRoom(channelId, patch) {
  return mutateDb((db) => {
    db.voiceRooms.rooms[channelId] = { ...(db.voiceRooms.rooms[channelId] || {}), ...patch, channelId };
    return { ...db.voiceRooms.rooms[channelId] };
  });
}

export async function deleteVoiceRoom(channelId) {
  return mutateDb((db) => {
    delete db.voiceRooms.rooms[channelId];
    return true;
  });
}

// Reaction-role messages: { [messageId]: { guildId, channelId, roles: [{ emoji, roleId }] } }.
export async function getReactionRoleMessages() {
  return (await snapshot()).reactionRoleMessages || {};
}

export async function saveReactionRoleMessage(messageId, record) {
  return mutateDb((db) => {
    db.reactionRoleMessages[messageId] = { ...(db.reactionRoleMessages[messageId] || {}), ...record };
    return { ...db.reactionRoleMessages[messageId] };
  });
}

// Named running totals (e.g. how many times !FireCrown was used). Returns the new total.
export async function incrementCounter(name) {
  return mutateDb((db) => {
    db.counters = db.counters || {};
    db.counters[name] = Number(db.counters[name] || 0) + 1;
    return db.counters[name];
  });
}

export async function getCounter(name) {
  return Number((await snapshot()).counters?.[name] || 0);
}

// Team registration (src/registrationBot.js): the season's settings, each captain's saved form
// (keyed by Discord user ID) and the submitted registrations (keyed "reg12").
export async function getRegistrationSettings() {
  return (await snapshot()).registrationSettings || {};
}

export async function saveRegistrationSettings(patch) {
  return mutateDb((db) => {
    db.registrationSettings = { ...(db.registrationSettings || {}), ...patch };
    return { ...db.registrationSettings };
  });
}

export async function getRegistrationDraft(userId) {
  return (await snapshot()).registrationDrafts?.[userId] || null;
}

// change(draft or null) returns the new draft, or null to delete it.
export async function updateRegistrationDraft(userId, change) {
  return mutateDb((db) => {
    const current = db.registrationDrafts[userId] ? structuredClone(db.registrationDrafts[userId]) : null;
    const next = change(current);
    if (!next) {
      delete db.registrationDrafts[userId];
      return null;
    }
    db.registrationDrafts[userId] = { ...next, updatedAt: new Date().toISOString() };
    return structuredClone(db.registrationDrafts[userId]);
  });
}

// Adds a registration unless conflict(every registration) returns a reason not to. Numbers count up
// per season (#1, #2, ...); IDs never repeat.
export async function createRegistrationRecord(fields, conflict = () => null) {
  return mutateDb((db) => {
    const reason = conflict(Object.values(db.registrations));
    if (reason) return { ok: false, error: reason };
    db.counters = db.counters || {};
    db.counters.registration = Number(db.counters.registration || 0) + 1;
    const seasonKey = `registration:${fields.season}`;
    db.counters[seasonKey] = Number(db.counters[seasonKey] || 0) + 1;
    const id = `reg${db.counters.registration}`;
    db.registrations[id] = { ...fields, id, number: db.counters[seasonKey], createdAt: new Date().toISOString() };
    return { ok: true, registration: structuredClone(db.registrations[id]) };
  });
}

export async function getRegistration(id) {
  return (await snapshot()).registrations?.[id] || null;
}

// change(registration) returns the new registration, or null to leave it as it is.
export async function updateRegistration(id, change) {
  return mutateDb((db) => {
    const current = db.registrations[id];
    if (!current) return { registration: null, changed: false };
    const next = change(structuredClone(current));
    if (!next) return { registration: structuredClone(current), changed: false };
    db.registrations[id] = { ...next, id, updatedAt: new Date().toISOString() };
    return { registration: structuredClone(db.registrations[id]), changed: true };
  });
}

// Deletes a season's sign-ups, the captains' unfinished forms for it and its #1, #2, ... count.
// -> the deleted registrations.
export async function deleteRegistrationSeason(season) {
  return mutateDb((db) => {
    const removed = Object.values(db.registrations || {}).filter((entry) => entry.season === season);
    for (const entry of removed) delete db.registrations[entry.id];
    for (const [userId, draft] of Object.entries(db.registrationDrafts || {})) {
      if (draft?.season === season) delete db.registrationDrafts[userId];
    }
    if (db.counters) delete db.counters[`registration:${season}`];
    return structuredClone(removed);
  });
}

export async function listRegistrations({ season = null } = {}) {
  return Object.values((await snapshot()).registrations || {}).filter((entry) => !season || entry.season === season);
}

// The Team Info tab as last read: { syncedAt, teams, error }.
export async function getTeamInfoCache() {
  return (await snapshot()).teamInfoCache || {};
}

export async function saveTeamInfoCache(patch) {
  return mutateDb((db) => {
    db.teamInfoCache = { ...(db.teamInfoCache || {}), ...patch };
    return db.teamInfoCache;
  });
}

// Bracket picks posts already made, per website event:
// { [eventId]: { reminders: { '24h': iso, ... }, lockedPostedAt, decidedTotal, finalPostedAt } }.
export async function getPicksState(eventId) {
  const state = (await snapshot()).picks?.[eventId] || {};
  return { ...state, reminders: { ...(state.reminders || {}) } };
}

export async function savePicksState(eventId, patch) {
  return mutateDb((db) => {
    const current = db.picks[eventId] || {};
    db.picks[eventId] = {
      ...current,
      ...patch,
      reminders: { ...(current.reminders || {}), ...(patch.reminders || {}) }
    };
    return { ...db.picks[eventId] };
  });
}

// ---------- Arena votes (src/arenaPolls.js) ----------
// db.arenaPolls: { next, polls: { [id]: { id, question, options, createdBy, createdAt, endsAt, closedAt,
//   channelId, messageId, eligible: [discordId], votes: { [discordId]: optionIndex }, status } } }
export async function listArenaPolls() {
  return Object.values((await snapshot()).arenaPolls?.polls || {});
}

export async function getArenaPoll(id) {
  return (await snapshot()).arenaPolls?.polls?.[id] || null;
}

// Saves a new vote under the next number and returns it.
export async function saveArenaPoll(poll) {
  return mutateDb((db) => {
    db.arenaPolls = db.arenaPolls || { next: 1, polls: {} };
    const id = db.arenaPolls.next;
    db.arenaPolls.next = id + 1;
    db.arenaPolls.polls[id] = { ...poll, id };
    return { ...db.arenaPolls.polls[id] };
  });
}

// Changes one vote in a single step (so two people voting at once both count): change(poll)
// returns the new record, or null to delete it. Returns what was saved.
export async function updateArenaPoll(id, change) {
  return mutateDb((db) => {
    db.arenaPolls = db.arenaPolls || { next: 1, polls: {} };
    const next = change(db.arenaPolls.polls[id] || null);
    if (!next) {
      delete db.arenaPolls.polls[id];
      return null;
    }
    db.arenaPolls.polls[id] = next;
    return { ...next };
  });
}
