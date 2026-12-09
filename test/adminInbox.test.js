import test from 'node:test';
import assert from 'node:assert/strict';

import {
  adminCardTag,
  callAdminCardText,
  expiredNoticeCards,
  NOTICE_CARD_LIFETIME_MS,
  isAdminCardTag,
  isNoticeCard,
  rosterCardText,
  scheduleCardText,
  streamCardText,
  withAdminCardTag,
  withoutPingLine
} from '../src/adminInbox.js';
import { getConfig } from '../src/config.js';

test('the inbox line says what a card is and whether it still needs an admin', () => {
  assert.equal(adminCardTag('ticket'), '🎫 **Ticket** · needs an admin');
  assert.equal(adminCardTag('ticket', { state: 'claimed', by: '123456789012345678' }), '🎫 **Ticket** · claimed by <@123456789012345678>');
  assert.equal(adminCardTag('schedule', { state: 'done', text: 'approved', by: '123456789012345678' }), '✅ **Schedule** · approved by <@123456789012345678>');
  assert.equal(adminCardTag('check', { state: 'info' }), '📅 **Schedule check** · FYI');
  assert.equal(adminCardTag('stream', { state: 'done', text: 'expired' }), '✅ **Stream request** · expired');
  assert.throws(() => adminCardTag('nope'), /Unknown admin card type/);
});

test('FYI and veto timeout cards are deleted after 24 hours; nothing else is', () => {
  const bot = '111111111111111111';
  const now = Date.parse('2026-12-10T12:00:00Z');
  const hours = (n) => now - n * 60 * 60 * 1000;
  const card = (id, content, createdTimestamp, author = bot) => ({ id, content, createdTimestamp, author: { id: author } });
  assert.equal(NOTICE_CARD_LIFETIME_MS, 24 * 60 * 60 * 1000);
  assert.equal(isNoticeCard(withAdminCardTag('⏰ **Time mismatch: A vs B**', adminCardTag('check', { state: 'info' }))), true);
  assert.equal(isNoticeCard(adminCardTag('form', { state: 'info' })), true);
  assert.equal(isNoticeCard(withAdminCardTag('x', adminCardTag('ticket'))), false);
  assert.equal(isNoticeCard('📅 **Schedule check** · FYI is what this line says'), false);
  const messages = [
    card('old-fyi', withAdminCardTag('A caster pulled out', adminCardTag('stream', { state: 'info' })), hours(25)),
    card('exactly-24h', adminCardTag('application', { state: 'info' }), hours(24)),
    card('new-fyi', adminCardTag('check', { state: 'info' }), hours(23)),
    card('old-open-card', withAdminCardTag('x', adminCardTag('ticket')), hours(48)),
    card('old-veto-timeout', withAdminCardTag('<@&1> ⏰ **Veto turn timed out** in <#2>', adminCardTag('veto', { text: 'turn timed out' })), hours(48)),
    card('new-veto-timeout', adminCardTag('veto', { text: 'turn timed out' }), hours(2)),
    card('other-veto-card', withAdminCardTag('x', adminCardTag('veto')), hours(48)),
    card('someone-else', adminCardTag('check', { state: 'info' }), hours(48), '222222222222222222')
  ];
  assert.deepEqual(expiredNoticeCards(messages, { botId: bot, now }).map((m) => m.id), ['old-fyi', 'exactly-24h', 'old-veto-timeout']);
});

test('the inbox line is put on top once and replaced as the card is handled', () => {
  const ops = '<@&1474118305169019163>';
  const posted = withAdminCardTag(ops, adminCardTag('calladmin'));
  assert.equal(posted, `🚨 **Call admin** · needs an admin\n${ops}`);
  const claimed = withAdminCardTag(posted, adminCardTag('calladmin', { state: 'done', text: 'claimed', by: '42424242424242424' }));
  assert.equal(claimed, `✅ **Call admin** · claimed by <@42424242424242424>\n${ops}`);
  // A post from before the inbox lines (no tag yet) gets one on top.
  assert.equal(withAdminCardTag('Hey there', adminCardTag('ticket')), '🎫 **Ticket** · needs an admin\nHey there');
  // An empty message is just the line; a long one stays within Discord's 2000 characters.
  assert.equal(withAdminCardTag('', adminCardTag('roster')), '🔁 **Roster change** · needs an admin');
  assert.equal(withAdminCardTag('x'.repeat(2500), adminCardTag('roster')).length, 2000);
  // Only the bot's own lines count as tags.
  assert.equal(isAdminCardTag('🎙️ **Streaming application** · FYI'), true);
  assert.equal(isAdminCardTag('⏰ **Time mismatch: A vs B**'), false);
});

const CHANNEL_KEYS = [
  'ADMIN_CHANNEL_ID', 'TICKET_ALERT_CHANNEL_ID', 'CALL_ADMIN_CHANNEL_ID', 'ROSTER_CHANGE_CHANNEL_ID',
  'ADMIN_SCHEDULE_CHANNEL_ID', 'VETO_STAFF_CHANNEL_ID', 'STREAM_REQUEST_CHANNEL_ID',
  'CASTER_APPLICATION_CHANNEL_ID', 'MAINSTREAM_FORM_CHANNEL_ID', 'ARENA_TICKET_ALERT_CHANNEL_ID', 'REQUEST_IP_CHANNEL_ID'
];

function withEnv(values, run) {
  const keys = ['DISCORD_TOKEN', 'DISCORD_CLIENT_ID', 'DISCORD_GUILD_ID', 'FACEIT_API_KEY', 'FACEIT_SOURCES', ...CHANNEL_KEYS];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    for (const key of CHANNEL_KEYS) delete process.env[key];
    Object.assign(process.env, {
      DISCORD_TOKEN: 'test-token',
      DISCORD_CLIENT_ID: '111111111111111',
      DISCORD_GUILD_ID: '222222222222222',
      FACEIT_API_KEY: 'test-key',
      FACEIT_SOURCES: 'championship:test-id:Test Championship',
      ...values
    });
    run(getConfig());
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('ADMIN_CHANNEL_ID puts every admin alert in one channel', () => {
  withEnv({
    ADMIN_CHANNEL_ID: '999999999999999999',
    TICKET_ALERT_CHANNEL_ID: '100000000000000001',
    CALL_ADMIN_CHANNEL_ID: '100000000000000002',
    ROSTER_CHANGE_CHANNEL_ID: '100000000000000003',
    ADMIN_SCHEDULE_CHANNEL_ID: '100000000000000004',
    STREAM_REQUEST_CHANNEL_ID: '100000000000000005',
    ARENA_TICKET_ALERT_CHANNEL_ID: '100000000000000006',
    REQUEST_IP_CHANNEL_ID: '100000000000000007'
  }, (config) => {
    assert.equal(config.adminChannelId, '999999999999999999');
    for (const key of ['ticketAlertChannelId', 'callAdminChannelId', 'rosterChangeChannelId', 'adminScheduleChannelId',
      'vetoStaffChannelId', 'streamRequestChannelId', 'casterApplicationChannelId', 'mainStreamFormChannelId']) {
      assert.equal(config[key], '999999999999999999', key);
    }
    // Arena tickets and the crew's #request-ip keep their own channels.
    assert.equal(config.arenaTicketAlertChannelId, '100000000000000006');
    assert.equal(config.requestIpChannelId, '100000000000000007');
  });
});

test('without ADMIN_CHANNEL_ID each alert keeps its own channel setting', () => {
  withEnv({
    TICKET_ALERT_CHANNEL_ID: '100000000000000001',
    ADMIN_SCHEDULE_CHANNEL_ID: '100000000000000004',
    STREAM_REQUEST_CHANNEL_ID: '100000000000000005'
  }, (config) => {
    assert.equal(config.adminChannelId, null);
    assert.equal(config.ticketAlertChannelId, '100000000000000001');
    assert.equal(config.callAdminChannelId, '100000000000000004');
    assert.equal(config.vetoStaffChannelId, '100000000000000004');
    assert.equal(config.streamRequestChannelId, '100000000000000005');
    assert.equal(config.rosterChangeChannelId, '1569823541858410507');
  });
});

test('the short cards: one summary line, what matters, the ping last', () => {
  assert.equal(callAdminCardText({ teamA: 'Zoro', teamB: 'Steel', stage: 'Group Stage', round: 'Round 2', group: 'Group A', matchChannelId: '555', requestedBy: '8', reason: 'Server lag', pingRoleIds: ['1'] }),
    '**Zoro vs Steel** · Group Stage · Round 2 · Group A · <#555>\n<@8>: Server lag\n<@&1>');
  assert.equal(rosterCardText({ teamName: 'Zoro', group: 'Group A', summary: 'Added **kai** as **Sub 1**.', requesterId: '8', ticketChannelId: '66', player: { alias: 'kai', faceit: 'https://faceit.com/p/kai' } }),
    '**Zoro** (Group A) · Added **kai** as **Sub 1**. · by <@8> · <#66>\nNew: **kai** · https://faceit.com/p/kai', 'no ping when the ticket alert already pinged');
  assert.match(rosterCardText({ teamName: 'Zoro', summary: 'x', requesterId: '8', sheetChange: false, pingUserIds: ['9'] }), /\n⚠️ The sheet was not changed \(admin to decide\)\.\n<@9>$/);
  assert.equal(scheduleCardText({ teamA: 'Zoro', teamB: 'Steel', timeText: '<t:1:f>', round: 'Round 2', matchChannelId: '555', previousTimeText: 'Nov 6 9 PM', warnings: ['Outside the round window', null], proposedBy: '8', acceptedBy: '9', pingRoleIds: ['1'] }),
    '**Zoro vs Steel** · <t:1:f> · Round 2 · <#555>\nWas: Nov 6 9 PM\n⚠️ Outside the round window\nProposed by <@8> · accepted by <@9>\n<@&1>');
  assert.match(scheduleCardText({ teamA: 'A', teamB: 'B', timeText: 'x', setBy: '7' }), /\nSet by Tournament Ops <@7>$/);
  const request = { matchup: 'Zoro vs Steel', requesterId: '8', streamPlatform: 'twitch', faceitLinkValid: true, status: 'pending' };
  assert.equal(streamCardText(request, { timeText: '<t:1:f>' }), '**Zoro vs Steel** · <t:1:f> · <@8> on twitch');
  assert.match(streamCardText({ ...request, faceitLinkValid: false, faceitValidationError: 'Room not found' }), /\n⚠️ FACEIT link not verified: Room not found$/);
  assert.match(streamCardText({ ...request, status: 'publish_failed', lastPublishError: 'HTTP 503', publishAttempts: 3 }), /⚠️ Website: HTTP 503 \(3 tries\)/);
});

test('a claimed card drops its ping line', () => {
  const posted = withAdminCardTag(callAdminCardText({ teamA: 'A', teamB: 'B', requestedBy: '8', reason: 'lag', pingRoleIds: ['1', '2'] }), adminCardTag('calladmin'));
  assert.equal(withAdminCardTag(withoutPingLine(posted), adminCardTag('calladmin', { state: 'claimed', by: '9' })),
    '🚨 **Call admin** · claimed by <@9>\n**A vs B**\n<@8>: lag', 'the line saying who asked stays');
});
