// Local admin inbox simulator: where the bot's admin alerts land in CROSSFIRE INTERNAL, the old way
// (five channels) and with ADMIN_CHANNEL_ID (one #admin-inbox). Click the cards as staff. No
// Discord and no bot.
//   node tools/admin-inbox-sim.js        then open http://localhost:3214
// Real code where it lives in a module: the inbox line on every card (src/adminInbox.js), the
// ticket alert (src/tickets.js), the roster change post (src/rosterChange.js), the streaming
// application card (src/casterApplications.js), the stream request status lines and the main
// stream form post (src/streamRequest.js). The call admin, schedule approval, schedule check and
// veto timeout posts, and how each card is edited once handled, are copied from src/index.js and
// src/veto.js. "Inbox lines on" shows the bot as it is now; off shows it as it was before
// ADMIN_CHANNEL_ID (no inbox line, schedule cards only get a reaction, roster changes ping twice).
// Nothing is saved and nothing is sent anywhere.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { adminCardTag, withAdminCardTag } from '../src/adminInbox.js';
import { ticketAlertText } from '../src/tickets.js';
import { buildRosterChangePost } from '../src/rosterChange.js';
import { buildApplicationCard } from '../src/casterApplications.js';
import { STREAM_STATUS_LABELS, buildMainStreamFormMessage } from '../src/streamRequest.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.ADMIN_INBOX_SIM_PORT || 3214);
const OPS = '1474118305169019163'; // Tournament Operations, CROSSFIRE INTERNAL

const PEOPLE = {
  crown: { id: '252433882991820810', name: 'Crown', staff: true },
  matt: { id: '206446410042834945', name: 'BignTallMatt', staff: true },
  zoro: { id: '900000000000000001', name: 'Zoro', staff: false },
  steel: { id: '900000000000000002', name: 'steel', staff: false },
  echo: { id: '900000000000000003', name: 'EchoCasts', staff: false }
};
const ROLES = { [OPS]: 'Tournament Operations' };

const CHANNELS = {
  'ticket-pings': { name: 'ticket-pings', purpose: 'TICKET_ALERT_CHANNEL_ID' },
  'call-admin': { name: 'call-admin', purpose: 'CALL_ADMIN_CHANNEL_ID' },
  'roster-change-requests': { name: 'roster-change-requests', purpose: 'ROSTER_CHANGE_CHANNEL_ID' },
  'scheduled-matches': { name: 'scheduled-matches', purpose: 'ADMIN_SCHEDULE_CHANNEL_ID (also veto staff alerts)' },
  'community-stream-request': { name: 'community-stream-request', purpose: 'STREAM_REQUEST_CHANNEL_ID (also streaming applications and main stream forms)' },
  'admin-inbox': { name: 'admin-inbox', purpose: 'ADMIN_CHANNEL_ID: every admin alert' }
};
const OTHER_CHANNEL_NAMES = {
  '800000000000000001': '🟡-zoro-vs-steel',
  '800000000000000002': '🔴-havoc-vs-nightfall',
  '800000000000000003': '🟡-apex-vs-volt'
};

const LAYOUTS = {
  today: {
    label: 'Before: 5 channels',
    channels: ['ticket-pings', 'call-admin', 'roster-change-requests', 'scheduled-matches', 'community-stream-request'],
    route: { ticket: 'ticket-pings', calladmin: 'call-admin', roster: 'roster-change-requests', schedule: 'scheduled-matches', check: 'scheduled-matches', veto: 'scheduled-matches', stream: 'community-stream-request', application: 'community-stream-request', mainform: 'community-stream-request' }
  },
  one: {
    label: 'Now: one #admin-inbox (ADMIN_CHANNEL_ID)',
    channels: ['admin-inbox'],
    route: { ticket: 'admin-inbox', calladmin: 'admin-inbox', roster: 'admin-inbox', schedule: 'admin-inbox', check: 'admin-inbox', veto: 'admin-inbox', stream: 'admin-inbox', application: 'admin-inbox', mainform: 'admin-inbox' }
  }
};

const COLORS = { warning: 0xe67e22, proposed: 0xf1c40f, accepted: 0x2ecc71, grey: 0x7f8c8d, blurple: 0x5865f2, purple: 0x9146ff };

const MATCHES = [
  { teamA: 'Team Zoro', teamB: 'Team Steel', round: 'Group Stage - Round 2', group: 'Group A', channelId: '800000000000000001', faceitUrl: 'https://www.faceit.com/en/cs2/room/1-aaaa-zoro-steel' },
  { teamA: 'Havoc', teamB: 'Nightfall', round: 'Group Stage - Round 2', group: 'Group B', channelId: '800000000000000002', faceitUrl: 'https://www.faceit.com/en/cs2/room/1-bbbb-havoc-nightfall' },
  { teamA: 'Apex', teamB: 'Volt', round: 'Group Stage - Round 3', group: 'Group C', channelId: '800000000000000003', faceitUrl: 'https://www.faceit.com/en/cs2/room/1-cccc-apex-volt' }
];

const START = Date.parse('2026-12-10T00:30:00Z'); // 7:30 PM Eastern on a match night
let items = [];
let nextId = 1;
let nextTicket = 42;
let nextRequest = 7101;
let layout = 'one';
let inboxLines = true;
let clock = START;

const tick = (minutes = 4) => { clock += minutes * 60 * 1000; };
const pick = (list, n) => list[n % list.length];

// ---- what happens -------------------------------------------------------------------------------

const EVENTS = {
  ticketSupport: { label: '🎫 Player opens a General Support ticket', run() {
    return addItem('ticket', { ticket: makeTicket('support', 'normal', PEOPLE.steel) });
  } },
  ticketMatchLive: { label: '🎫 Match / FACEIT ticket: match is live', run() {
    const ticket = makeTicket('match', 'urgent', PEOPLE.zoro);
    ticket.adminPingUserIds = [PEOPLE.matt.id]; // the on-duty admin from the crew schedule
    return addItem('ticket', { ticket });
  } },
  ticketRoster: { label: '🔁 Captain opens a Roster Change ticket', run() {
    return addItem('ticket', { ticket: makeTicket('roster', 'priority', PEOPLE.zoro) });
  } },
  rosterSubmit: { label: '🔁 Captain submits the roster change (newest roster ticket)', run() {
    const rosterTicket = [...items].reverse().find((item) => item.kind === 'ticket' && item.ticket.topic === 'roster' && item.ticket.status === 'open' && !item.rosterSubmitted);
    if (!rosterTicket) throw new Error('Open a Roster Change ticket first: the change is made inside one.');
    rosterTicket.rosterSubmitted = true;
    return addItem('roster', {
      handlerAtSubmit: rosterTicket.ticket.claimedBy || null,
      teamName: 'Team Zoro', group: 'Group A', requesterId: PEOPLE.zoro.id,
      ticketChannelId: rosterTicket.ticket.channelId,
      summary: 'Added **kairo** as **Sub 1**.',
      player: { alias: 'kairo', fullName: 'Kai Romero', nationality: 'United States', faceit: 'https://www.faceit.com/en/players/kairo', steamId: '76561198000000001', discord: 'kairo', discordId: null },
      newSlotLabel: 'Sub 1'
    });
  } },
  callAdmin: { label: '🚨 !calladmin in a match room', run() {
    return addItem('calladmin', { match: pick(MATCHES, nextId + 1), requestedBy: PEOPLE.steel.id, reason: 'Server is lagging, both teams want a new one' });
  } },
  schedule: { label: '📅 Both teams accept a match time', run() {
    return addItem('schedule', { match: pick(MATCHES, nextId), timeIso: new Date(clock + 2 * 86400000).toISOString(), proposedBy: PEOPLE.zoro.id, acceptedBy: PEOPLE.steel.id });
  } },
  check: { label: '📅 Schedule check: FACEIT time does not match', run() {
    return addItem('check', { match: pick(MATCHES, nextId), approvedIso: new Date(clock + 86400000).toISOString(), faceitIso: new Date(clock + 86400000 + 3600000).toISOString() });
  } },
  veto: { label: '⏰ Playoff veto turn timed out', run() {
    return addItem('veto', { match: MATCHES[1] });
  } },
  stream: { label: '📺 Caster requests to stream a match', run() {
    const match = pick(MATCHES, nextId);
    return addItem('stream', { request: { id: `SR-${nextRequest++}`, status: 'pending', requesterId: PEOPLE.echo.id, requesterTag: 'echocasts', matchup: `${match.teamA} vs ${match.teamB}`, faceitUrl: match.faceitUrl, streamUrl: 'https://twitch.tv/echocasts', streamPlatform: 'twitch', socialUrl: 'https://x.com/echocasts' } });
  } },
  application: { label: '🎙️ A streaming application comes in', run() {
    return addItem('application', { app: { submittedMs: clock, discord: 'newcaster', type: 'Caster / Streamer', channel: 'https://twitch.tv/newcaster', otherStream: 'No', sponsors: 'None' } });
  } },
  mainform: { label: '📝 Main stream post-cast form is due', run() {
    return addItem('mainform', { requests: [{ id: 'main-1210', matchup: 'Havoc vs Nightfall', startIso: new Date(clock - 3 * 3600000).toISOString() }] });
  } }
};

// A typical match night, in order.
const EVENING = ['schedule', 'ticketSupport', 'stream', 'callAdmin', 'ticketRoster', 'schedule', 'check', 'ticketMatchLive', 'rosterSubmit', 'stream', 'veto', 'application', 'callAdmin', 'mainform'];

function makeTicket(topic, priority, opener) {
  const number = nextTicket++;
  return {
    id: `t${number}`, number, topic, priority, status: 'open', guildId: '1128905368018354277',
    channelId: `70000000000000${number}`, openerId: opener.id, claimedBy: null, closedBy: null,
    adminPingUserIds: [], adminPingRoleIds: []
  };
}

function addItem(kind, data) {
  tick();
  const item = { id: nextId++, kind, at: clock, reactions: [], ...data };
  items.push(item);
  return item;
}

// ---- staff clicks -------------------------------------------------------------------------------

const ACTIONS = {
  ticket_claim(item, person) {
    item.ticket.claimedBy = person.id;
    return `You claimed ticket #${String(item.ticket.number).padStart(4, '0')}.`;
  },
  ticket_close(item, person) {
    item.ticket.status = 'closed';
    item.ticket.closedBy = person.id;
    return 'Closed the ticket (from inside the ticket). The alert was edited.';
  },
  calladmin_claim(item, person) {
    item.claimedBy = person.id;
    item.reactions.push('✅');
    return 'Claimed. I posted in the match chat that you are looking into it.';
  },
  roster_done(item, person) {
    item.doneBy = person.id;
    item.doneAt = clock;
    return 'Marked done. The captain was told.';
  },
  roster_undo() {
    return 'Undo is not simulated (it rewrites the roster sheet).';
  },
  schedule_approve(item, person) {
    if (item.decision) return `This schedule request was already ${item.decision}.`;
    item.decision = 'approved';
    item.decidedBy = person.id;
    item.reactions.push('✅');
    return 'Approved and reacted with a checkmark. FACEIT was updated.';
  },
  schedule_deny(item, person) {
    if (item.decision) return `This schedule request was already ${item.decision}.`;
    item.decision = 'denied';
    item.decidedBy = person.id;
    item.reactions.push('❌');
    return 'Denied and reacted with an X.';
  },
  stream_approve(item, person) {
    item.request.status = 'approved';
    item.request.reviewedBy = person.id;
    return 'Approved. The caster was DMed and the website lists the stream.';
  },
  stream_deny(item, person) {
    item.request.status = 'denied';
    item.request.reviewedBy = person.id;
    item.request.denialReason = 'This match already has official coverage.';
    return 'Denied. The caster was DMed the reason.';
  }
};

// ---- the messages, as the bot posts them ----------------------------------------------------------

const mention = (id) => `<@${id}>`;
const opsMention = `<@&${OPS}>`;
const time = (iso) => `<t:${Math.floor(Date.parse(iso) / 1000)}:F>`;

// Whether the card still waits on an admin.
function isOpen(item) {
  switch (item.kind) {
    case 'ticket': return item.ticket.status === 'open';
    case 'calladmin': return !item.claimedBy;
    case 'roster': return !item.doneBy;
    case 'schedule': return !item.decision;
    case 'stream': return item.request.status === 'pending';
    default: return false;
  }
}

// The inbox line, as src/index.js and src/veto.js write it.
function inboxLine(item) {
  switch (item.kind) {
    case 'ticket': {
      const { ticket } = item;
      if (ticket.status === 'closed') return adminCardTag('ticket', { state: 'done', text: 'closed', by: ticket.closedBy });
      return ticket.claimedBy ? adminCardTag('ticket', { state: 'claimed', by: ticket.claimedBy }) : adminCardTag('ticket');
    }
    case 'calladmin': return item.claimedBy ? adminCardTag('calladmin', { state: 'done', text: 'claimed', by: item.claimedBy }) : adminCardTag('calladmin');
    case 'roster':
      if (item.doneBy) return adminCardTag('roster', { state: 'done', text: 'done on FACEIT', by: item.doneBy });
      return item.handlerAtSubmit ? adminCardTag('roster', { state: 'claimed', text: 'ticket claimed', by: item.handlerAtSubmit }) : adminCardTag('roster');
    case 'schedule': return item.decision ? adminCardTag('schedule', { state: 'done', text: item.decision, by: item.decidedBy }) : adminCardTag('schedule');
    case 'check': return adminCardTag('check', { state: 'info' });
    case 'veto': return adminCardTag('veto', { text: 'turn timed out' });
    case 'stream': {
      const { request } = item;
      return request.status === 'pending' ? adminCardTag('stream') : adminCardTag('stream', { state: 'done', text: request.status, by: request.reviewedBy });
    }
    case 'application': return adminCardTag('application', { state: 'info' });
    case 'mainform': return adminCardTag('form', { state: 'info' });
    default: return null;
  }
}

// Who a message pinged when it was posted (edits never ping).
function pingsFor(item) {
  switch (item.kind) {
    case 'ticket': return { roles: [OPS], users: item.ticket.adminPingUserIds };
    case 'calladmin':
    case 'schedule':
    case 'check':
    case 'veto': return { roles: [OPS], users: [] };
    case 'roster':
      // A claimed ticket pings the admin handling it. Before: otherwise Tournament Ops again. Now:
      // the ticket's alert already pinged Tournament Ops, so nobody is pinged twice.
      if (item.handlerAtSubmit) return { roles: [], users: [item.handlerAtSubmit] };
      return inboxLines ? { roles: [], users: [] } : { roles: [OPS], users: [] };
    case 'application': return { roles: [], users: [PEOPLE.matt.id] };
    case 'mainform': return { roles: [], users: [PEOPLE.crown.id, PEOPLE.matt.id] };
    default: return { roles: [], users: [] };
  }
}

function render(item) {
  const message = renderBase(item);
  if (inboxLines) message.content = withAdminCardTag(message.content, inboxLine(item));
  message.itemId = item.id;
  message.kind = item.kind;
  message.at = item.at;
  message.reactions = item.reactions;
  message.pings = pingsFor(item);
  message.open = isOpen(item);
  message.looksOpen = message.buttons.some((button) => !button.disabled && !button.url && !button.sim);
  return message;
}

function renderBase(item) {
  if (item.kind === 'ticket') {
    const ticket = item.ticket;
    const buttons = [];
    if (ticket.status === 'open') {
      buttons.push({ label: ticket.claimedBy ? 'Take over' : 'Claim', style: ticket.claimedBy ? 'secondary' : 'primary', action: 'ticket_claim' });
      buttons.push({ label: 'Open ticket', style: 'link', url: '#' });
      buttons.push({ label: 'Close (in the ticket)', style: 'danger', action: 'ticket_close', sim: true });
    }
    return { content: ticketAlertText(ticket, { roleIds: [OPS] }), embed: null, buttons };
  }

  if (item.kind === 'calladmin') {
    const { match } = item;
    const claimed = Boolean(item.claimedBy);
    const marked = claimed && inboxLines;
    return {
      content: opsMention,
      embed: {
        color: marked ? COLORS.accepted : COLORS.warning,
        title: 'Admin Help Requested',
        description: `**${match.teamA} vs ${match.teamB}**`,
        fields: [
          { name: 'Round', value: match.round, inline: true },
          { name: 'Group', value: match.group, inline: true },
          { name: 'Discord Channel', value: `<#${match.channelId}>` },
          { name: 'Requested By', value: mention(item.requestedBy), inline: true },
          { name: 'Reason', value: item.reason },
          { name: 'FACEIT Match Room', value: match.faceitUrl },
          marked ? { name: 'Claimed by', value: mention(item.claimedBy), inline: true } : null
        ].filter(Boolean),
        footer: 'Press Claim this ticket to tell the match room you are handling it.'
      },
      buttons: [{ label: claimed ? 'Ticket claimed' : 'Claim this ticket', style: claimed ? 'secondary' : 'primary', action: 'calladmin_claim', disabled: claimed }]
    };
  }

  if (item.kind === 'roster') {
    const post = buildRosterChangePost({
      teamName: item.teamName, group: item.group, requesterId: item.requesterId,
      plan: { summary: item.summary, sheetChange: true, newSlotLabel: item.newSlotLabel },
      player: item.player, ticketChannelId: item.ticketChannelId,
      teamUrl: 'https://www.faceit.com/en/teams/team-zoro', nowMs: item.at
    });
    const done = Boolean(item.doneBy);
    const fields = [...post.fields];
    if (done) fields.push({ name: 'Done on FACEIT', value: `${mention(item.doneBy)} · <t:${Math.floor(item.doneAt / 1000)}:f>` });
    const pings = pingsFor(item);
    return {
      content: [...pings.users.map(mention), ...pings.roles.map((id) => `<@&${id}>`)].join(' '),
      embed: { color: done ? COLORS.accepted : COLORS.blurple, title: post.title, description: post.description, fields },
      buttons: [
        { label: 'Done on FACEIT', style: 'success', action: 'roster_done', disabled: done },
        { label: 'Undo', style: 'danger', action: 'roster_undo', disabled: done },
        { label: 'Open team on FACEIT', style: 'link', url: '#' }
      ]
    };
  }

  if (item.kind === 'schedule') {
    const { match } = item;
    // Before: the card never changed after a decision; only a reaction was added and the buttons
    // stayed live. Now: the card says who decided and the buttons go.
    const marked = item.decision && inboxLines;
    const approved = item.decision === 'approved';
    return {
      content: opsMention,
      embed: {
        color: marked ? (approved ? COLORS.accepted : COLORS.grey) : COLORS.warning,
        title: marked ? `${approved ? '✅ Approved' : '❌ Denied'}: Schedule On FACEIT` : 'Action Needed: Schedule On FACEIT',
        description: null,
        fields: [
          { name: 'Accepted Time', value: time(item.timeIso) },
          { name: 'Round', value: match.round, inline: true },
          { name: 'Group', value: match.group, inline: true },
          { name: 'Accepted By', value: mention(item.acceptedBy), inline: true },
          { name: 'Discord Match Chat', value: `<#${match.channelId}>`, inline: true },
          { name: 'FACEIT Match Room', value: match.faceitUrl },
          { name: 'Proposed By', value: mention(item.proposedBy), inline: true },
          marked ? { name: approved ? 'Approved by' : 'Denied by', value: mention(item.decidedBy), inline: true } : null
        ].filter(Boolean),
        footer: 'Admins still need to schedule this on FACEIT.'
      },
      buttons: marked ? [] : [
        { label: 'Admin approve', style: 'success', action: 'schedule_approve' },
        { label: 'Admin deny', style: 'danger', action: 'schedule_deny' }
      ]
    };
  }

  if (item.kind === 'check') {
    const { match } = item;
    return {
      content: [opsMention, `⏰ **Time mismatch: ${match.teamA} vs ${match.teamB}**`, `Approved in Discord: ${time(item.approvedIso)}`, `FACEIT says: ${time(item.faceitIso)} <#${match.channelId}>`].join('\n'),
      embed: null,
      buttons: []
    };
  }

  if (item.kind === 'veto') {
    const { match } = item;
    return {
      content: `${opsMention} ⏰ **Veto turn timed out** in <#${match.channelId}>: **${match.teamA} vs ${match.teamB}**. ${match.teamB} must ban a map. Use the staff buttons on the veto message (or \`/cf veto\`) to pause, resume or reset.`,
      embed: null,
      buttons: []
    };
  }

  if (item.kind === 'stream') {
    const { request } = item;
    const color = { pending: COLORS.proposed, approved: COLORS.accepted, denied: COLORS.grey }[request.status];
    return {
      content: '',
      embed: {
        color,
        title: `Stream Request ${request.id} - ${request.matchup}`,
        description: [STREAM_STATUS_LABELS[request.status], 'FACEIT matchroom verified. Schedule monitoring and grouped delivery are enabled.'].join('\n'),
        fields: [
          { name: 'Caster', value: `${mention(request.requesterId)} (${request.requesterTag})`, inline: true },
          { name: 'Match', value: request.matchup, inline: true },
          { name: 'FACEIT Matchroom', value: request.faceitUrl },
          { name: `Stream (${request.streamPlatform})`, value: request.streamUrl },
          { name: 'X / Twitter', value: request.socialUrl },
          request.reviewedBy ? { name: 'Decided By', value: mention(request.reviewedBy), inline: true } : null,
          request.denialReason ? { name: 'Reason', value: request.denialReason } : null
        ].filter(Boolean),
        footer: `Request ${request.id} • A request is not permission until staff approves it.`
      },
      buttons: request.status === 'pending' ? [
        { label: 'Approve', style: 'success', action: 'stream_approve' },
        { label: 'Deny', style: 'danger', action: 'stream_deny' }
      ] : []
    };
  }

  if (item.kind === 'application') {
    const card = buildApplicationCard(item.app, { sheetUrl: 'https://docs.google.com/spreadsheets/d/example', rowNumber: 48 });
    return { content: mention(PEOPLE.matt.id), embed: { color: COLORS.purple, title: card.title, description: card.description, fields: [] }, buttons: [] };
  }

  if (item.kind === 'mainform') {
    return {
      content: buildMainStreamFormMessage(item.requests, { formLink: () => 'https://forms.gle/example', userIds: [PEOPLE.crown.id, PEOPLE.matt.id] }),
      embed: null,
      buttons: []
    };
  }
  return { content: '?', embed: null, buttons: [] };
}

// ---- the page's view -----------------------------------------------------------------------------

function view() {
  const plan = LAYOUTS[layout];
  const messages = items.map(render);
  const channels = plan.channels.map((key) => {
    const list = messages.filter((message) => plan.route[message.kind] === key);
    return {
      key,
      ...CHANNELS[key],
      messages: list,
      open: list.filter((message) => message.open).length,
      opsPings: list.filter((message) => message.pings.roles.includes(OPS)).length
    };
  });
  return {
    layout,
    inboxLines,
    layouts: Object.fromEntries(Object.entries(LAYOUTS).map(([key, entry]) => [key, entry.label])),
    events: Object.fromEntries(Object.entries(EVENTS).map(([key, entry]) => [key, entry.label])),
    channels,
    stats: {
      channels: channels.length,
      opsPings: messages.filter((message) => message.pings.roles.includes(OPS)).length,
      open: messages.filter((message) => message.open).length,
      looksOpen: messages.filter((message) => message.looksOpen).length
    },
    env: layout === 'today'
      ? [
        'TICKET_ALERT_CHANNEL_ID=<#ticket-pings>',
        'CALL_ADMIN_CHANNEL_ID=<#call-admin>',
        'ROSTER_CHANGE_CHANNEL_ID=<#roster-change-requests>',
        'ADMIN_SCHEDULE_CHANNEL_ID=<#scheduled-matches>',
        'STREAM_REQUEST_CHANNEL_ID=<#community-stream-request>',
        'CASTER_APPLICATION_CHANNEL_ID=<#community-stream-request>',
        'MAINSTREAM_FORM_CHANNEL_ID=<#community-stream-request>'
      ]
      : [
        'ADMIN_CHANNEL_ID=<#admin-inbox>',
        `ADMIN_ALERT_ROLE_IDS=${OPS}`,
        '',
        'While ADMIN_CHANNEL_ID is set, these are ignored:',
        'TICKET_ALERT_, CALL_ADMIN_, ROSTER_CHANGE_,',
        'ADMIN_SCHEDULE_, VETO_STAFF_, STREAM_REQUEST_,',
        'CASTER_APPLICATION_, MAINSTREAM_FORM_CHANNEL_ID',
        '',
        'Unchanged: ARENA_TICKET_ALERT_CHANNEL_ID,',
        'REQUEST_IP_CHANNEL_ID, CREW_ALERTS_CHANNEL_ID'
      ],
    people: Object.values(PEOPLE),
    roles: ROLES,
    channelNames: {
      ...OTHER_CHANNEL_NAMES,
      ...Object.fromEntries(items.filter((item) => item.kind === 'ticket').map((item) => [item.ticket.channelId, `${item.ticket.topic}-${String(item.ticket.number).padStart(4, '0')}`]))
    }
  };
}

// ---- server ---------------------------------------------------------------------------------------

async function handleRequest(request, response) {
  const url = new URL(request.url, 'http://localhost');
  if (request.method === 'GET' && url.pathname === '/') {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(fs.readFileSync(path.join(HERE, 'admin-inbox-sim.html'), 'utf8'));
    return;
  }
  if (url.pathname !== '/api') {
    response.writeHead(404).end('Not found');
    return;
  }
  let raw = '';
  for await (const chunk of request) raw += chunk;
  let notice = null;
  let error = null;
  try {
    const body = raw ? JSON.parse(raw) : {};
    const person = PEOPLE[body.as] || PEOPLE.crown;
    if (body.layout && LAYOUTS[body.layout]) {
      layout = body.layout;
      inboxLines = layout !== 'today'; // each layout with the bot as it was / is
    }
    if (typeof body.inboxLines === 'boolean') inboxLines = body.inboxLines;
    if (body.event) {
      const event = EVENTS[body.event];
      if (!event) throw new Error('Unknown event.');
      event.run();
    }
    if (body.evening) {
      for (const key of EVENING) EVENTS[key].run();
      notice = `Played a match night: ${EVENING.length} things happened.`;
    }
    if (body.reset) {
      items = [];
      nextId = 1;
      nextTicket = 42;
      nextRequest = 7101;
      clock = START;
    }
    if (body.action) {
      const item = items.find((entry) => entry.id === Number(body.item));
      const action = ACTIONS[body.action];
      if (!item || !action) throw new Error('That card is gone.');
      if (!person.staff) throw new Error('Only staff can use these buttons.');
      tick(1);
      notice = action(item, person);
    }
  } catch (caught) {
    error = caught.message;
  }
  response.writeHead(200, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify({ error, notice, ...view() }));
}

// Windows answers "localhost" with ::1 before 127.0.0.1, so listen on both (this computer only).
http.createServer(handleRequest).listen(PORT, '127.0.0.1', () => {
  console.log(`Admin inbox simulator: http://localhost:${PORT}  (Ctrl+C to stop)`);
});
http.createServer(handleRequest).on('error', () => {}).listen(PORT, '::1');
