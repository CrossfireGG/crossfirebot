// The admin inbox (ADMIN_CHANNEL_ID): every admin alert starts with one line saying what it is and
// whether it still needs someone, e.g. "🎫 **Ticket** · needs an admin" or
// "✅ **Schedule** · approved by @Crown", so admins can scan one busy channel. The line is edited as
// the card is handled (an edit never pings). Pure functions; index.js posts and edits the messages.

export const ADMIN_CARD_TYPES = {
  ticket: { emoji: '🎫', label: 'Ticket' },
  calladmin: { emoji: '🚨', label: 'Call admin' },
  roster: { emoji: '🔁', label: 'Roster change' },
  schedule: { emoji: '📅', label: 'Schedule' },
  check: { emoji: '📅', label: 'Schedule check' },
  veto: { emoji: '⏰', label: 'Veto' },
  stream: { emoji: '📺', label: 'Stream request' },
  application: { emoji: '🎙️', label: 'Streaming application' },
  form: { emoji: '📝', label: 'Post-cast form' }
};

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const TAG_LINE = new RegExp(`^\\S+ \\*\\*(?:${Object.values(ADMIN_CARD_TYPES).map((type) => escapeRegExp(type.label)).join('|')})\\*\\* · `, 'u');

// state: 'open' (needs an admin), 'claimed' (someone is on it), 'done' (handled; text says how,
// e.g. 'approved'), 'info' (nothing to do). by: the Discord user ID of whoever claimed or handled it.
export function adminCardTag(kind, { state = 'open', by = null, text = null } = {}) {
  const type = ADMIN_CARD_TYPES[kind];
  if (!type) throw new Error(`Unknown admin card type: ${kind}`);
  const byText = by ? ` by <@${by}>` : '';
  if (state === 'done') return `✅ **${type.label}** · ${text || 'handled'}${byText}`;
  if (state === 'claimed') return `${type.emoji} **${type.label}** · ${text || 'claimed'}${byText}`;
  if (state === 'info') return `${type.emoji} **${type.label}** · ${text || 'FYI'}`;
  return `${type.emoji} **${type.label}** · ${text || 'needs an admin'}`;
}

export function isAdminCardTag(line) {
  return TAG_LINE.test(String(line || ''));
}

// The message content with its tag line set: an existing tag line is replaced, otherwise the tag
// goes on top. Kept within Discord's 2000 characters.
export function withAdminCardTag(content, tag) {
  const lines = String(content || '').split('\n');
  if (isAdminCardTag(lines[0])) lines.shift();
  const rest = lines.join('\n').trim();
  return (rest ? `${tag}\n${rest}` : tag).slice(0, 2000);
}

// Notice cards have nothing to click in the inbox, so the bot deletes its own after
// NOTICE_CARD_LIFETIME_MS (index.js sweeps hourly): the FYI cards (state 'info': schedule checks,
// caster withdrawals, applications, post-cast forms) and the veto timeout (fixed on the veto message).
export const NOTICE_CARD_LIFETIME_MS = 24 * 60 * 60 * 1000;
export const VETO_TIMEOUT_TAG = adminCardTag('veto', { text: 'turn timed out' });
const NOTICE_TAGS = new Set([...Object.keys(ADMIN_CARD_TYPES).map((kind) => adminCardTag(kind, { state: 'info' })), VETO_TIMEOUT_TAG]);

export function isNoticeCard(content) {
  return NOTICE_TAGS.has(String(content || '').split('\n')[0].trim());
}

// The messages to delete: the bot's own notice cards at least lifetimeMs old. Anything else is kept.
export function expiredNoticeCards(messages, { botId, now = Date.now(), lifetimeMs = NOTICE_CARD_LIFETIME_MS } = {}) {
  return [...messages].filter((message) => message?.author?.id === botId
    && isNoticeCard(message.content)
    && now - Number(message.createdTimestamp || now) >= lifetimeMs);
}

// The content without its ping line (a line of only role or user mentions): once a card is claimed
// the ping has done its job, so the edited card drops it.
export function withoutPingLine(content) {
  return String(content || '').split('\n').filter((line) => !/^(?:\s*<@&?\d+>)+\s*$/.test(line)).join('\n');
}

// ---- The short cards: one summary line, a line or two of what matters, the ping on its own line.
// The details stay behind the card's links (match room, ticket, FACEIT).

const joinParts = (...parts) => parts.filter(Boolean).join(' · ');
const pingLine = (roleIds = [], userIds = []) => [...userIds.map((id) => `<@${id}>`), ...roleIds.map((id) => `<@&${id}>`)].join(' ') || null;
const clip = (text, max) => {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
};

// !calladmin: "**A vs B** · Group Stage · Round 2 · Group A · #room", who asked and why, the ping.
export function callAdminCardText({ teamA, teamB, stage = null, round = null, group = null, matchChannelId = null, requestedBy, reason, pingRoleIds = [] }) {
  return [
    joinParts(`**${teamA} vs ${teamB}**`, stage, round, group, matchChannelId ? `<#${matchChannelId}>` : null),
    `<@${requestedBy}>: ${clip(reason || 'No reason given', 300)}`,
    pingLine(pingRoleIds)
  ].filter(Boolean).join('\n');
}

// A roster change: team, the change, who asked, the ticket; the new player's FACEIT so the admin can
// add them there. The full player card stays in the ticket.
export function rosterCardText({ teamName, group = null, summary, requesterId, ticketChannelId = null, player = null, sheetChange = true, warning = null, pingUserIds = [], pingRoleIds = [] }) {
  return [
    joinParts(`**${teamName}**${group ? ` (${group})` : ''}`, summary, `by <@${requesterId}>`, ticketChannelId ? `<#${ticketChannelId}>` : null),
    player?.faceit ? `New: **${player.alias}** · ${player.faceit}` : null,
    sheetChange ? null : `⚠️ ${warning || 'The sheet was not changed (admin to decide).'}`,
    pingLine(pingRoleIds, pingUserIds)
  ].filter(Boolean).join('\n');
}

// A schedule to approve: the match, the time, where it is; the old time on a reschedule; warnings;
// who proposed and accepted (or which Tournament Ops member set it).
export function scheduleCardText({ teamA, teamB, timeText, stage = null, round = null, group = null, matchChannelId = null, previousTimeText = null, warnings = [], proposedBy = null, acceptedBy = null, setBy = null, pingRoleIds = [] }) {
  return [
    joinParts(`**${teamA} vs ${teamB}**`, timeText, stage, round, group, matchChannelId ? `<#${matchChannelId}>` : null),
    previousTimeText ? `Was: ${previousTimeText}` : null,
    ...warnings.filter(Boolean).map((warning) => `⚠️ ${clip(warning, 300)}`),
    setBy ? `Set by Tournament Ops <@${setBy}>` : joinParts(proposedBy ? `Proposed by <@${proposedBy}>` : null, acceptedBy ? `accepted by <@${acceptedBy}>` : null),
    pingLine(pingRoleIds)
  ].filter(Boolean).join('\n');
}

// A community stream request: the match and time, the caster and platform, then only what needs a
// look (an unverified FACEIT link, earlier requests, a missing post-cast form, a failed publish).
export function streamCardText(request, { timeText = null } = {}) {
  return [
    joinParts(`**${request.matchup}**`, timeText, `<@${request.requesterId}>${request.streamPlatform ? ` on ${request.streamPlatform}` : ''}`),
    request.faceitLinkValid === false ? `⚠️ FACEIT link not verified: ${clip(request.faceitValidationError || 'unknown error', 200)}` : null,
    request.repeatSubmission ? `↻ ${request.priorSubmissionCount} earlier request(s) from them for this match were closed.` : null,
    request.postCastFormNote ? `📝 ${clip(request.postCastFormNote, 200)}` : null,
    request.status === 'publish_failed' ? `⚠️ Website: ${clip(request.lastPublishError || 'unknown error', 200)} (${request.publishAttempts || 0} tries). The caster has not been told yet.` : null
  ].filter(Boolean).join('\n');
}
