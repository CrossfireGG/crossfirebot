// Local admin inbox simulator: the one admin channel (ADMIN_CHANNEL_ID) through a match night.
// Alerts come in, you click the cards as staff, and closed cards leave the inbox. No Discord and
// no bot.
//   node tools/admin-inbox-sim.js        then open http://localhost:3214
// The cards are built by the bot's own code: the inbox line and the short cards (src/adminInbox.js),
// the ticket alert (src/tickets.js) and the main stream form post (src/streamRequest.js). The
// buttons, pings and when a card is cleared are copied from src/index.js and src/veto.js.
// Nothing is saved and nothing is sent anywhere.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { adminCardTag, callAdminCardText, rosterCardText, scheduleCardText, streamCardText, withAdminCardTag, withoutPingLine } from '../src/adminInbox.js';
import { ticketAlertText } from '../src/tickets.js';
import { buildApplicationCard } from '../src/casterApplications.js';
import { buildMainStreamFormMessage } from '../src/streamRequest.js';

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
const MATCHES = [
  { teamA: 'Team Zoro', teamB: 'Team Steel', round: 'Round 2', group: 'Group A', channelId: '800000000000000001', faceitUrl: 'https://www.faceit.com/en/cs2/room/1-aaaa-zoro-steel' },
  { teamA: 'Havoc', teamB: 'Nightfall', round: 'Round 2', group: 'Group B', channelId: '800000000000000002', faceitUrl: 'https://www.faceit.com/en/cs2/room/1-bbbb-havoc-nightfall' },
  { teamA: 'Apex', teamB: 'Volt', round: 'Round 3', group: 'Group C', channelId: '800000000000000003', faceitUrl: 'https://www.faceit.com/en/cs2/room/1-cccc-apex-volt' }
];
const CHANNEL_NAMES = { '800000000000000001': '🟡-zoro-vs-steel', '800000000000000002': '🔴-havoc-vs-nightfall', '800000000000000003': '🟡-apex-vs-volt' };

const START = Date.parse('2026-12-10T00:30:00Z'); // 7:30 PM Eastern on a match night
let items = [];
let nextId = 1;
let nextTicket = 42;
let nextRequest = 7101;
let clock = START;

const tick = (minutes = 4) => { clock += minutes * 60 * 1000; };
const pick = (list, n) => list[n % list.length];
const ts = (ms) => `<t:${Math.floor(ms / 1000)}:f>`;

// ---- what happens -------------------------------------------------------------------------------

const EVENTS = {
  ticketSupport: { label: '🎫 Player opens a General Support ticket', run: () => addItem('ticket', { ticket: makeTicket('support', 'normal', PEOPLE.steel) }) },
  ticketMatchLive: { label: '🎫 Match / FACEIT ticket: match is live', run: () => addItem('ticket', { ticket: { ...makeTicket('match', 'urgent', PEOPLE.zoro), adminPingUserIds: [PEOPLE.matt.id] } }) },
  ticketRoster: { label: '🔁 Captain opens a Roster Change ticket', run: () => addItem('ticket', { ticket: makeTicket('roster', 'priority', PEOPLE.zoro) }) },
  rosterSubmit: { label: '🔁 Captain submits the roster change (newest roster ticket)', run() {
    const rosterTicket = [...items].reverse().find((item) => item.kind === 'ticket' && item.ticket.topic === 'roster' && !item.cleared && !item.rosterSubmitted);
    if (!rosterTicket) throw new Error('Open a Roster Change ticket first: the change is made inside one.');
    rosterTicket.rosterSubmitted = true;
    return addItem('roster', { handler: rosterTicket.ticket.claimedBy || null, ticketChannelId: rosterTicket.ticket.channelId });
  } },
  callAdmin: { label: '🚨 !calladmin in a match room', run: () => addItem('calladmin', { match: pick(MATCHES, nextId + 1) }) },
  schedule: { label: '📅 Both teams accept a match time', run: () => addItem('schedule', { match: pick(MATCHES, nextId), timeMs: clock + 2 * 86400000 }) },
  check: { label: '📅 Schedule check: FACEIT time does not match', run: () => addItem('check', { match: pick(MATCHES, nextId) }) },
  veto: { label: '⏰ Playoff veto turn timed out', run: () => addItem('veto', { match: MATCHES[1] }) },
  stream: { label: '📺 Caster requests to stream a match', run() {
    const match = pick(MATCHES, nextId);
    return addItem('stream', { match, request: { id: `SR-${nextRequest++}`, status: 'pending', requesterId: PEOPLE.echo.id, matchup: `${match.teamA} vs ${match.teamB}`, streamPlatform: 'twitch', faceitLinkValid: true } });
  } },
  withdraw: { label: '📺 An approved caster pulls out', run: () => addItem('withdraw', {}) },
  application: { label: '🎙️ A streaming application comes in', run: () => addItem('application', {}) },
  mainform: { label: '📝 Main stream post-cast form is due', run: () => addItem('mainform', {}) }
};
const EVENING = ['schedule', 'ticketSupport', 'stream', 'callAdmin', 'ticketRoster', 'schedule', 'check', 'ticketMatchLive', 'rosterSubmit', 'stream', 'veto', 'application', 'callAdmin', 'mainform'];

function makeTicket(topic, priority, opener) {
  const number = nextTicket++;
  return { number, topic, priority, status: 'open', channelId: `70000000000000${number}`, openerId: opener.id, claimedBy: null, adminPingUserIds: [], adminPingRoleIds: [] };
}

function addItem(kind, data) {
  tick();
  const item = { id: nextId++, kind, at: clock, ...data };
  item.pings = pingsFor(item); // who the post pinged when it went up
  items.push(item);
  return item;
}

// ---- staff clicks: what each button does to the card ---------------------------------------------

const ACTIONS = {
  ticket_claim(item, person) { item.ticket.claimedBy = person.id; return 'Claimed. The alert says you have it.'; },
  ticket_close(item) { item.cleared = 'closed'; return 'Ticket closed (from inside the ticket): its alert left the inbox.'; },
  calladmin_claim(item, person) { item.claimedBy = person.id; return 'Claimed. I posted in the match chat that you are looking into it.'; },
  calladmin_resolve(item) { item.cleared = 'resolved'; return 'Resolved: the card left the inbox.'; },
  roster_done(item) { item.cleared = 'done on FACEIT'; return 'Marked done. The captain was told and the card left the inbox.'; },
  roster_undo(item) { item.cleared = 'undone'; return 'Undone: the sheet and roles are back, and the card left the inbox.'; },
  schedule_approve(item) { item.cleared = 'approved'; return 'Approved. The match room was told, FACEIT updated, and the card left the inbox.'; },
  schedule_approve_sheetfail(item) { item.sheetFailed = true; return 'Approved, but the Google Sheet sync failed. The card stays with Retry sheet sync.'; },
  schedule_retry(item) { item.cleared = 'approved'; return 'The sheet is synced: the card left the inbox.'; },
  schedule_deny(item) { item.cleared = 'denied'; return 'Denied. The match room was told and the card left the inbox.'; },
  stream_approve(item) { item.cleared = 'approved'; return 'Approved. The caster was DMed, the website lists the stream, and the card left the inbox.'; },
  stream_deny(item) { item.cleared = 'denied'; return 'Denied. The caster was DMed the reason and the card left the inbox.'; }
};

// ---- the cards, as the bot posts and edits them ---------------------------------------------------

function pingsFor(item) {
  if (item.kind === 'ticket') return { roles: [OPS], users: item.ticket.adminPingUserIds };
  if (['calladmin', 'schedule', 'veto'].includes(item.kind)) return { roles: [OPS], users: [] };
  if (item.kind === 'roster') return { roles: [], users: item.handler ? [item.handler] : [] };
  if (item.kind === 'application') return { roles: [], users: [PEOPLE.matt.id] };
  if (item.kind === 'mainform') return { roles: [], users: [PEOPLE.crown.id, PEOPLE.matt.id] };
  return { roles: [], users: [] };
}

const link = (label) => ({ label, style: 'link' });
const btn = (label, style, action, extra = {}) => ({ label, style, action, ...extra });

function card(item) {
  const { match } = item;
  switch (item.kind) {
    case 'ticket': {
      const { ticket } = item;
      const line = ticket.claimedBy ? adminCardTag('ticket', { state: 'claimed', by: ticket.claimedBy }) : adminCardTag('ticket');
      return {
        open: true,
        content: withAdminCardTag(ticketAlertText(ticket, { roleIds: [OPS] }), line),
        buttons: [btn(ticket.claimedBy ? 'Take over' : 'Claim', ticket.claimedBy ? 'secondary' : 'primary', 'ticket_claim'), link('Open ticket'), btn('Close (in the ticket)', 'danger', 'ticket_close', { sim: true })]
      };
    }
    case 'calladmin': {
      const posted = withAdminCardTag(callAdminCardText({ teamA: match.teamA, teamB: match.teamB, stage: 'Group Stage', round: match.round, group: match.group, matchChannelId: match.channelId, requestedBy: PEOPLE.steel.id, reason: 'Server is lagging, both teams want a new one', pingRoleIds: [OPS] }), adminCardTag('calladmin'));
      return item.claimedBy
        ? { open: true, content: withAdminCardTag(withoutPingLine(posted), adminCardTag('calladmin', { state: 'claimed', by: item.claimedBy })), buttons: [btn('Resolved', 'success', 'calladmin_resolve'), link('FACEIT room')] }
        : { open: true, content: posted, buttons: [btn('Claim', 'primary', 'calladmin_claim'), link('FACEIT room')] };
    }
    case 'roster':
      return {
        open: true,
        content: withAdminCardTag(rosterCardText({ teamName: 'Team Zoro', group: 'Group A', summary: 'Added **kairo** as **Sub 1**.', requesterId: PEOPLE.zoro.id, ticketChannelId: item.ticketChannelId, player: { alias: 'kairo', faceit: 'https://www.faceit.com/en/players/kairo' }, pingUserIds: item.handler ? [item.handler] : [] }),
          item.handler ? adminCardTag('roster', { state: 'claimed', text: 'ticket claimed', by: item.handler }) : adminCardTag('roster')),
        buttons: [btn('Done on FACEIT', 'success', 'roster_done'), btn('Undo', 'danger', 'roster_undo'), link('Open team on FACEIT')]
      };
    case 'schedule': {
      const posted = withAdminCardTag(scheduleCardText({ teamA: match.teamA, teamB: match.teamB, timeText: ts(item.timeMs), stage: 'Group Stage', round: match.round, group: match.group, matchChannelId: match.channelId, proposedBy: PEOPLE.zoro.id, acceptedBy: PEOPLE.steel.id, pingRoleIds: [OPS] }), adminCardTag('schedule', { text: 'approve and put it on FACEIT' }));
      return item.sheetFailed
        ? { open: true, content: withAdminCardTag(withoutPingLine(posted), adminCardTag('schedule', { text: 'approved, but the Google Sheet sync failed' })), buttons: [btn('Retry sheet sync', 'secondary', 'schedule_retry')] }
        : { open: true, content: posted, buttons: [btn('Approve', 'success', 'schedule_approve'), btn('Deny', 'danger', 'schedule_deny'), link('FACEIT room'), btn('Approve, sheet sync fails', 'secondary', 'schedule_approve_sheetfail', { sim: true })] };
    }
    case 'check':
      return { content: withAdminCardTag(`⏰ **Time mismatch: ${match.teamA} vs ${match.teamB}**\nApproved in Discord: ${ts(item.at + 86400000)}\nFACEIT says: ${ts(item.at + 90000000)}\nUpdate FACEIT, or reschedule in Discord if FACEIT is right. <#${match.channelId}>`, adminCardTag('check', { state: 'info' })), buttons: [] };
    case 'veto':
      return { content: withAdminCardTag(`<@&${OPS}> ⏰ **Veto turn timed out** in <#${match.channelId}>: **${match.teamA} vs ${match.teamB}**. ${match.teamB} must ban a map. Use the staff buttons on the veto message (or \`/cf veto\`) to pause, resume or reset.`, adminCardTag('veto', { text: 'turn timed out' })), buttons: [] };
    case 'stream':
      return {
        open: true,
        content: withAdminCardTag(streamCardText(item.request, { timeText: ts(item.at + 86400000) }), adminCardTag('stream')),
        buttons: [btn('Approve', 'success', 'stream_approve'), btn('Deny', 'danger', 'stream_deny'), link('Stream'), link('FACEIT room'), link('X')]
      };
    case 'withdraw':
      return { content: withAdminCardTag(`↩️ <@${PEOPLE.echo.id}> withdrew from casting **Havoc vs Nightfall** (request SR-7000).\nWhen: ${ts(item.at + 3 * 3600000)}\nReason: Power cut at home\n⚠️ **LATE WITHDRAWAL** - the match is in 3 hour(s).\n**This match has no caster now.**`, adminCardTag('stream', { state: 'info' })), buttons: [] };
    case 'application': {
      const app = buildApplicationCard({ submittedMs: item.at, discord: 'newcaster', type: 'Caster / Streamer', channel: 'https://twitch.tv/newcaster', otherStream: 'No', sponsors: 'None' }, { sheetUrl: 'https://docs.google.com/spreadsheets/d/example', rowNumber: 48 });
      return { content: withAdminCardTag(`<@${PEOPLE.matt.id}>`, adminCardTag('application', { state: 'info' })), embed: { color: 0x9146ff, title: app.title, description: app.description }, buttons: [] };
    }
    case 'mainform':
      return { content: withAdminCardTag(buildMainStreamFormMessage([{ id: 'main-1210', matchup: 'Havoc vs Nightfall', startIso: new Date(item.at - 3 * 3600000).toISOString() }], { formLink: () => 'https://forms.gle/example', userIds: [PEOPLE.crown.id, PEOPLE.matt.id] }), adminCardTag('form', { state: 'info' })), buttons: [] };
    default:
      return { content: '?', buttons: [] };
  }
}

function view() {
  const live = items.filter((item) => !item.cleared);
  const messages = live.map((item) => ({ itemId: item.id, at: item.at, pings: item.pings, open: false, embed: null, ...card(item) }));
  return {
    events: Object.fromEntries(Object.entries(EVENTS).map(([key, entry]) => [key, entry.label])),
    messages,
    cleared: items.filter((item) => item.cleared).map((item) => ({ at: item.at, kind: item.kind, how: item.cleared })),
    stats: {
      open: messages.filter((message) => message.open).length,
      inChannel: messages.length,
      cleared: items.filter((item) => item.cleared).length,
      opsPings: items.filter((item) => item.pings.roles.includes(OPS)).length
    },
    people: Object.values(PEOPLE),
    roles: ROLES,
    channelNames: { ...CHANNEL_NAMES, ...Object.fromEntries(items.filter((item) => item.kind === 'ticket').map((item) => [item.ticket.channelId, `${item.ticket.topic}-${String(item.ticket.number).padStart(4, '0')}`])) }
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
    if (body.event) {
      if (!EVENTS[body.event]) throw new Error('Unknown event.');
      EVENTS[body.event].run();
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
      const item = items.find((entry) => entry.id === Number(body.item) && !entry.cleared);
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
