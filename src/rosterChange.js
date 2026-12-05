// Roster changes (Roster Change tickets): a captain changes their team on the "Roster Tracking"
// tab of the Crossfire Player Tracking sheet, removing a player or moving one to a sub slot, and the
// admins are told to update FACEIT. Pure functions; index.js runs the Discord flow and the sheet calls.

// The slots a roster change can use.
export const ROSTER_SLOT_LABELS = ['Starter 1', 'Starter 2', 'Starter 3', 'Starter 4', 'Starter 5', 'Sub 1', 'Sub 2', 'Coach'];

export const isStarterSlot = (label) => /^starter/i.test(String(label || ''));
export const isSubSlot = (label) => /^sub/i.test(String(label || ''));
export const isCoachSlot = (label) => /^coach/i.test(String(label || ''));

const PLACEHOLDER = /^(n\/?a|none|-|tbd|\.)$/i;

function clean(value) {
  const text = String(value ?? '').trim();
  return PLACEHOLDER.test(text) ? '' : text;
}

// A slot from the sheet has someone in it when it has a name or an alias.
export function slotTaken(slot) {
  return Boolean(clean(slot?.alias) || clean(slot?.fullName));
}

// "Starter 3 · zoro- (Sam Smith)" / "Sub 2 · empty".
export function slotText(slot) {
  if (!slotTaken(slot)) return `${slot.label} · empty`;
  const alias = clean(slot.alias);
  const name = clean(slot.fullName);
  return `${slot.label} · ${alias || name}${alias && name ? ` (${name})` : ''}`;
}

// The roster slots of a team read from the sheet, in order: starters, subs, coach.
export function rosterSlots(team) {
  return (team?.slots || []).filter((slot) => ROSTER_SLOT_LABELS.some((label) => label.toLowerCase() === String(slot.label || '').toLowerCase()));
}

// A Discord ID typed by the captain: <@123>, @123 or 123, 17-20 digits. null when it isn't one.
export function parseDiscordId(value) {
  const text = String(value || '').replace(/[<@!>\s]/g, '');
  return /^\d{17,20}$/.test(text) ? text : null;
}

function normalizeLink(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  return /^https?:\/\//i.test(text) ? text : `https://${text}`;
}

// Twitter/X as a link: "@handle", "handle", "x.com/handle" or a full link -> https://x.com/handle.
export function twitterLink(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (/(^|\/\/|\.)(x|twitter)\.com\//i.test(text)) return normalizeLink(text);
  const handle = text.replace(/^@/, '').replace(/[^A-Za-z0-9_]/g, '');
  return handle ? `https://x.com/${handle}` : '';
}

// Checks the new player's details. Returns { ok, errors: [field messages], player }.
// player: { alias, fullName, discord, discordId, twitter, nationality, faceit, hltv, steamId }
// (twitter is optional; HLTV too for a coach: hltvOptional).
export function validateNewPlayer(input = {}, { hltvOptional = false } = {}) {
  const player = {
    twitter: twitterLink(input.twitter),
    alias: String(input.alias || '').trim(),
    fullName: String(input.fullName || '').trim(),
    discord: String(input.discord || '').trim(),
    discordId: input.discordId || null,
    nationality: String(input.nationality || '').trim(),
    faceit: normalizeLink(input.faceit),
    hltv: normalizeLink(input.hltv),
    steamId: String(input.steamId || '').replace(/\s/g, '')
  };
  const errors = [];
  if (!player.alias) errors.push('IGN is required.');
  if (!player.fullName) errors.push('Full Name is required.');
  if (!player.discord) errors.push('Discord is required: pick the player, or type their Discord ID.');
  if (!player.nationality) errors.push('Nationality is required.');
  if (!player.faceit) errors.push('FACEIT Profile is required.');
  else if (!/faceit\.com/i.test(player.faceit)) errors.push('FACEIT Profile must be a faceit.com link.');
  if (!player.hltv) {
    if (!hltvOptional) errors.push('HLTV Profile is required.');
  } else if (!/hltv\.org/i.test(player.hltv)) {
    errors.push('HLTV Profile must be an hltv.org link.');
  }
  if (!player.steamId) errors.push('SteamID64 is required.');
  else if (!/^7656119\d{10}$/.test(player.steamId)) errors.push('SteamID64 must be 17 digits and start with 7656119.');
  return { ok: errors.length === 0, errors, player };
}

// The new player's details, one per line, for the confirm view and the admin post.
export function playerLines(player) {
  return [
    `**IGN:** ${player.alias}`,
    `**Full name:** ${player.fullName}`,
    `**Nationality:** ${player.nationality}`,
    `**FACEIT:** ${player.faceit}`,
    player.hltv ? `**HLTV:** ${player.hltv}` : null,
    `**SteamID64:** ${player.steamId}`,
    player.twitter ? `**Twitter:** ${player.twitter}` : null,
    `**Discord:** ${player.discordId ? `<@${player.discordId}>` : player.discord}${player.discordId && player.discord && player.discord !== player.discordId ? ` (${player.discord})` : ''}`
  ].filter(Boolean);
}

// A roster change as sheet steps. change: { kind, slotLabel, swapLabel, player }
//   kind 'add'     -> player joins in the first empty slot of change.joinAs ('starter' | 'sub' | 'coach')
//   kind 'remove'  -> slotLabel's player leaves; player (optional) takes their slot
//   kind 'sub'     -> slotLabel's starter moves to the first empty sub slot; player (optional) takes
//                     their starter slot. Both subs full: still sent, sheet left for an admin.
//   kind 'promote' -> slotLabel's sub moves to the first empty starter slot (player optional takes
//                     the sub slot), or swaps with swapLabel's starter when no starter slot is free.
//   kind 'captain' -> slotLabel's player becomes the team captain (the Captain cell on the Team Info
//                     row gets their Discord, else their IGN).
// Returns { ok, error, needsSwap, ops, expect, summary, logLine, history, warning, sheetChange }.
// ops: { op: 'write', row, player } | { op: 'clear', row } | { op: 'copy', from, to } | { op: 'swap', a, b }
//      | { op: 'captain', value } (with expectCaptain: the Captain cell as it was read)
// expect: [{ row, alias }] — every row the change reads; the sheet refuses if any moved.
export function planRosterOps(team, change = {}) {
  const slots = rosterSlots(team);
  const find = (label) => slots.find((slot) => slot.label.toLowerCase() === String(label || '').toLowerCase()) || null;
  const ofKind = (kind) => (kind === 'starter' ? isStarterSlot : kind === 'coach' ? isCoachSlot : isSubSlot);
  const firstEmpty = (kind) => slots.find((slot) => ofKind(kind)(slot.label) && !slotTaken(slot)) || null;
  const who = (slot) => clean(slot.alias) || clean(slot.fullName);
  const expect = (...rows) => rows.filter(Boolean).map((slot) => ({ row: slot.row, alias: slot.alias || '' }));
  const player = change.player || null;
  const teamName = team?.teamName || 'Team';
  // Roster History rows: one per player affected. faceit is the new player's link; faceitRow is the
  // roster row to read an existing player's FACEIT link from (the sheet shows it as "…").
  // The Role/Spot on a history line is just Starter, Sub or Coach: the role the player ends up in
  // (for a removal, the role they had).
  const role = (label) => (/^sub/i.test(String(label)) ? 'Sub' : /^coach/i.test(String(label)) ? 'Coach' : 'Starter');
  const added = (label) => (player ? [{ action: 'Added', player: player.alias, spot: role(label), faceit: player.faceit || '' }] : []);
  const moved = (from, action, label) => ({ action, player: who(from), spot: role(label), faceitRow: from.row });

  if (change.kind === 'add') {
    const kind = ['sub', 'coach'].includes(change.joinAs) ? change.joinAs : 'starter';
    const target = firstEmpty(kind);
    if (!player) return { ok: false, error: 'Fill in the new player first.' };
    if (!target) {
      return { ok: false, error: kind === 'coach'
        ? 'The team already has a coach. Pick the coach and remove them (you can add the new coach in their place).'
        : `There's no open ${kind} slot. Pick a player to remove, move to sub or promote first.` };
    }
    return {
      ok: true,
      ops: [{ op: 'write', row: target.row, player }],
      expect: expect(target),
      summary: `Adding **${player.alias}** as ${target.label}.`,
      logLine: `${teamName}: +"${player.alias}"`,
      history: added(target.label),
      warning: null,
      sheetChange: true,
      newSlotLabel: target.label
    };
  }

  const slot = find(change.slotLabel);
  if (!slot || !slotTaken(slot)) return { ok: false, error: 'That player is not on the sheet any more. Pick again.' };
  const out = who(slot);
  const replacement = player ? `, adding **${player.alias}** as ${slot.label}` : '';
  const replacementLog = player ? ` +"${player.alias}"` : '';

  if (change.kind === 'remove') {
    return {
      ok: true,
      ops: [player ? { op: 'write', row: slot.row, player } : { op: 'clear', row: slot.row }],
      expect: expect(slot),
      summary: `Removing **${out}** (${slot.label})${replacement}.`,
      logLine: `${teamName}: -"${out}"${replacementLog}`,
      history: [moved(slot, 'Removed', slot.label), ...added(slot.label)],
      warning: null,
      sheetChange: true,
      newSlotLabel: player ? slot.label : null
    };
  }

  if (change.kind === 'captain') {
    const key = (value) => clean(value).replace(/^@/, '').toLowerCase();
    const names = (entry) => [entry.discord, entry.alias, entry.fullName].map(key).filter(Boolean);
    const current = key(team?.captain);
    if (current && names(slot).includes(current)) return { ok: false, error: `${out} is already the captain.` };
    const oldSlot = current ? slots.find((entry) => slotTaken(entry) && names(entry).includes(current)) || null : null;
    const oldName = oldSlot ? who(oldSlot) : clean(team?.captain);
    return {
      ok: true,
      ops: [{ op: 'captain', value: clean(slot.discord).replace(/^@/, '') || out }],
      expect: expect(slot),
      expectCaptain: String(team?.captain || ''),
      summary: `Making **${out}** the captain${oldName ? ` (was **${oldName}**)` : ''}.`,
      logLine: `${teamName}: captain${oldName ? ` "${oldName}"` : ''} → "${out}"`,
      history: [moved(slot, 'Made captain', slot.label), ...(oldSlot ? [moved(oldSlot, 'No longer captain', oldSlot.label)] : [])],
      warning: null,
      sheetChange: true,
      newSlotLabel: null,
      captain: { slot, oldSlot, oldValue: clean(team?.captain) || null }
    };
  }

  if (change.kind === 'sub') {
    if (isCoachSlot(slot.label)) return { ok: false, error: "The coach can't be moved to sub. Remove the coach instead." };
    if (!isStarterSlot(slot.label)) return { ok: false, error: `${out} is already a sub.` };
    const sub = firstEmpty('sub');
    if (!sub) {
      return {
        ok: true,
        ops: [],
        expect: [],
        summary: `Moving **${out}** to sub${replacement}.`,
        logLine: null,
        history: [moved(slot, 'Sent to admin: move to sub (subs full)', 'Sub'), ...(player ? [{ ...added(slot.label)[0], action: 'Sent to admin: add (subs full)' }] : [])],
        warning: `Both sub slots are full. It will still be sent, but the sheet won't be changed: an admin will decide where ${out}${player ? ` and ${player.alias}` : ''} go.`,
        sheetChange: false,
        newSlotLabel: null
      };
    }
    return {
      ok: true,
      ops: [{ op: 'copy', from: slot.row, to: sub.row }, player ? { op: 'write', row: slot.row, player } : { op: 'clear', row: slot.row }],
      expect: expect(slot, sub),
      summary: `Moving **${out}** to ${sub.label}${replacement}.`,
      logLine: `${teamName}: "${out}" to sub${replacementLog}`,
      history: [moved(slot, 'Moved to sub', sub.label), ...added(slot.label)],
      warning: null,
      sheetChange: true,
      newSlotLabel: player ? slot.label : null
    };
  }

  if (change.kind === 'promote') {
    if (isCoachSlot(slot.label)) return { ok: false, error: "The coach can't be promoted. Remove the coach and add them as a player instead." };
    if (!isSubSlot(slot.label)) return { ok: false, error: `${out} is already a starter.` };
    const starter = firstEmpty('starter');
    if (starter) {
      const subReplacement = player ? `, adding **${player.alias}** as ${slot.label}` : '';
      return {
        ok: true,
        ops: [{ op: 'copy', from: slot.row, to: starter.row }, player ? { op: 'write', row: slot.row, player } : { op: 'clear', row: slot.row }],
        expect: expect(slot, starter),
        summary: `Promoting **${out}** to ${starter.label}${subReplacement}.`,
        logLine: `${teamName}: "${out}" to starter${replacementLog}`,
        history: [moved(slot, 'Promoted', starter.label), ...added(slot.label)],
        warning: null,
        sheetChange: true,
        newSlotLabel: player ? slot.label : null
      };
    }
    const swap = find(change.swapLabel);
    if (!swap || !isStarterSlot(swap.label) || !slotTaken(swap)) {
      return { ok: false, needsSwap: true, error: 'All five starter slots are full. Pick the starter who moves to sub.' };
    }
    return {
      ok: true,
      ops: [{ op: 'swap', a: slot.row, b: swap.row }],
      expect: expect(slot, swap),
      summary: `Promoting **${out}** to ${swap.label}, moving **${who(swap)}** to ${slot.label}.`,
      logLine: `${teamName}: "${out}" to starter, "${who(swap)}" to sub`,
      history: [moved(slot, 'Promoted', swap.label), moved(swap, 'Moved to sub', slot.label)],
      warning: player ? `${player.alias} wasn't added: a swap doesn't free a slot. Add them as a separate change.` : null,
      sheetChange: true,
      newSlotLabel: null
    };
  }

  return { ok: false, error: 'Pick what happens to the player.' };
}

// The post in the roster change channel (and the ticket): team, group, who asked, the change, the
// new player, a link to the ticket. sheetChange=false when nothing could be written (subs full).
export function buildRosterChangePost({ teamName, group = null, requesterId, plan, player = null, ticketChannelId = null, roles = [], teamUrl = null, nowMs = Date.now() }) {
  const description = [
    plan.captain ? 'Please make them the team leader on FACEIT.' : 'Please update this roster on FACEIT.',
    plan.sheetChange ? null : `\n⚠️ ${plan.warning || 'The sheet was not changed.'}`
  ].filter(Boolean).join('\n');
  const fields = [
    { name: 'Team', value: teamName, inline: true },
    { name: 'Group', value: group || 'Unknown', inline: true },
    { name: 'Requested by', value: `<@${requesterId}>`, inline: true },
    { name: 'Change', value: plan.summary.slice(0, 1024) }
  ];
  if (teamUrl) fields.push({ name: 'FACEIT team page', value: teamUrl });
  if (player) {
    const coach = isCoachSlot(plan.newSlotLabel);
    fields.push({ name: coach ? 'Coach added' : `Player added${plan.newSlotLabel ? ` (${plan.newSlotLabel})` : ''}`, value: playerLines(player).join('\n').slice(0, 1024) });
  }
  if (roles.length) fields.push({ name: 'Discord roles', value: roles.join('\n').slice(0, 1024) });
  if (ticketChannelId) fields.push({ name: 'Ticket', value: `<#${ticketChannelId}>`, inline: true });
  fields.push({ name: 'Submitted', value: `<t:${Math.floor(nowMs / 1000)}:f>`, inline: true });
  fields.push({ name: 'Sheet', value: plan.sheetChange ? 'Updated' : 'Not changed (admin to decide)', inline: true });
  return { title: `🔁 Roster change · ${teamName}`.slice(0, 256), description, fields };
}

// The account nickname in a FACEIT profile link: faceit.com/en/players/<nickname>[/...].
export function faceitNicknameFromUrl(url) {
  const match = String(url || '').trim().match(/faceit\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?players(?:-modal)?\/([^/?#\s]+)/i);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

// "us" -> "United States".
export function countryName(code) {
  const text = String(code || '').trim();
  if (!text) return '';
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(text.toUpperCase()) || text.toUpperCase();
  } catch {
    return text.toUpperCase();
  }
}

// What FACEIT knows about a player, for the new-player form: { alias, steamId, nationality, faceit }.
// steamId is '' when their Steam account isn't linked on FACEIT.
export function playerFromFaceit(apiPlayer) {
  const nickname = String(apiPlayer?.nickname || '').trim();
  if (!nickname) return null;
  const steamId = [apiPlayer.steam_id_64, apiPlayer.games?.cs2?.game_player_id, apiPlayer.games?.csgo?.game_player_id]
    .map((value) => String(value || ''))
    .find((value) => /^7656119\d{10}$/.test(value)) || '';
  return {
    alias: nickname,
    steamId,
    nationality: countryName(apiPlayer.country),
    faceit: `https://www.faceit.com/en/players/${encodeURIComponent(nickname)}`
  };
}

// The date on a roster history line, in the league's time zone, no time: "Nov 11, 2026".
export function historyWhenText(date = new Date(), timeZone = 'America/New_York') {
  const options = { month: 'short', day: 'numeric', year: 'numeric' };
  try {
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' }).format(date);
  }
}

// The FACEIT team ID in a team link ("…/team-home/<id>/…" or "…/teams/<id>…").
export function faceitTeamIdFromUrl(url) {
  return String(url || '').match(/(?:team-home|teams)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i)?.[1]?.toLowerCase() || null;
}

// The team's FACEIT page from the sheet's Team FACEIT link, or null.
export function faceitTeamPageUrl(url) {
  const id = faceitTeamIdFromUrl(url);
  if (id) return `https://www.faceit.com/en/teams/${id}`;
  return /^https?:\/\/(www\.)?faceit\.com\//i.test(String(url || '').trim()) ? String(url).trim() : null;
}

// --- After a confirmed change: undo, the FACEIT check, reminders ---------------------------------

// The steps that put a change back, from the snapshot the sheet script returned with it. The rows
// must still hold what the change left (else someone changed them since, and undo stops).
export function rosterUndoPlan(record) {
  const snapshot = record?.snapshot;
  if (!snapshot || !Array.isArray(snapshot.rows) || !Array.isArray(snapshot.after)) {
    return { ok: false, error: "This change can't be undone by the bot (it was saved before undo existed, or nothing on the sheet changed)." };
  }
  const ops = snapshot.rows.map((row) => ({ op: 'restore', row: row.row, values: row.values, links: row.links }));
  const captainChanged = String(snapshot.captainBefore || '') !== String(snapshot.captainAfter || '');
  if (captainChanged) ops.push({ op: 'captain', value: snapshot.captainBefore || '' });
  if (!ops.length) return { ok: false, error: 'Nothing on the sheet changed, so there is nothing to undo.' };
  // Player links come from the saved rows (the rows now hold what the change put there).
  const linkAt = (row) => snapshot.rows.find((entry) => Number(entry.row) === Number(row))?.links?.[3] || '';
  const history = (record.history || []).map(({ faceitRow, ...entry }) => ({ ...entry, action: `Undone: ${entry.action}`, faceit: entry.faceit || linkAt(faceitRow) }));
  return {
    ok: true,
    ops,
    expect: snapshot.after.map((entry) => ({ row: entry.row, alias: entry.alias })),
    expectCaptain: captainChanged ? String(snapshot.captainAfter || '') : null,
    history,
    logLine: `${record.teamName}: undo (${String(record.summary || '').replace(/\*\*/g, '')})`
  };
}

const nicknameKey = (url) => String(faceitNicknameFromUrl(url) || '').toLowerCase();

// What FACEIT should show once the change is done there: who must be on the team, who must be off,
// and who leads it. Players without a FACEIT link on the sheet are left out.
export function rosterFaceitExpectations({ kind, player = null, removedSlot = null, captainSlot = null, snapshot = null }) {
  const on = [];
  const off = [];
  if (player?.faceit && nicknameKey(player.faceit)) on.push({ nickname: nicknameKey(player.faceit), alias: player.alias });
  if (kind === 'remove' && removedSlot) {
    const fromSnapshot = snapshot?.rows?.find((row) => Number(row.row) === Number(removedSlot.row))?.links?.[3];
    const link = removedSlot.faceitLink || fromSnapshot || removedSlot.faceit;
    const nickname = nicknameKey(link);
    if (nickname && !on.some((entry) => entry.nickname === nickname)) off.push({ nickname, alias: removedSlot.alias });
  }
  const leaderNickname = captainSlot ? nicknameKey(captainSlot.faceitLink || captainSlot.faceit) : '';
  return { on, off, leader: leaderNickname ? { nickname: leaderNickname, alias: captainSlot.alias } : null };
}

// Compares those expectations with the FACEIT team (Data API /teams/{id}). Returns the problems
// (empty when FACEIT matches) and whether there was anything to check.
export function checkFaceitRoster(expectations, faceitTeam) {
  const members = Array.isArray(faceitTeam?.members) ? faceitTeam.members : [];
  const byNickname = new Map(members.map((member) => [String(member.nickname || '').toLowerCase(), member]));
  const problems = [];
  for (const entry of expectations?.on || []) {
    if (!byNickname.has(entry.nickname)) problems.push(`**${entry.alias || entry.nickname}** isn't on the FACEIT team yet (have they accepted the invite?).`);
  }
  for (const entry of expectations?.off || []) {
    if (byNickname.has(entry.nickname)) problems.push(`**${entry.alias || entry.nickname}** is still on the FACEIT team.`);
  }
  const leader = expectations?.leader;
  if (leader) {
    const member = byNickname.get(leader.nickname);
    if (!member) problems.push(`**${leader.alias || leader.nickname}** (the new captain) isn't on the FACEIT team.`);
    else if (faceitTeam?.leader && String(faceitTeam.leader) !== String(member.user_id)) problems.push(`**${leader.alias || leader.nickname}** isn't the team leader on FACEIT yet.`);
  }
  const checked = Boolean((expectations?.on || []).length || (expectations?.off || []).length || leader);
  return { problems, checked };
}

// "Team X (Starter 2, same SteamID64 and FACEIT)" lines for a duplicate-player warning.
export function duplicatePlayerLines(matches = []) {
  return matches.map((match) => `• **${match.teamName}** · ${match.label}${match.alias ? ` (${match.alias})` : ''} · same ${(match.matchedOn || []).join(' and ')}`);
}


// When an unfinished roster change (no "Done on FACEIT" yet) needs a reminder: 'soon' once when the
// team's next match is within soonMinutes, else 'late' every everyHours (at most maxReminders).
export function rosterReminderDue(record, { now = Date.now(), nextMatchMs = null, everyHours = 3, maxReminders = 4, soonMinutes = 120 } = {}) {
  if (!record || record.doneAt || record.undoneAt || !record.adminMessageId) return null;
  if (nextMatchMs && nextMatchMs > now && nextMatchMs - now <= soonMinutes * 60 * 1000 && !record.soonRemindedAt) return 'soon';
  const count = Number(record.reminderCount || 0);
  if (count >= maxReminders) return null;
  const since = Date.parse(record.lastRemindedAt || record.createdAt || '') || now;
  return now - since >= everyHours * 60 * 60 * 1000 ? 'late' : null;
}

