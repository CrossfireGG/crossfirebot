import test from 'node:test';
import assert from 'node:assert/strict';

import { adminCardTag, isAdminCardTag, withAdminCardTag } from '../src/adminInbox.js';
import { getConfig } from '../src/config.js';

test('the inbox line says what a card is and whether it still needs an admin', () => {
  assert.equal(adminCardTag('ticket'), '🎫 **Ticket** · needs an admin');
  assert.equal(adminCardTag('ticket', { state: 'claimed', by: '123456789012345678' }), '🎫 **Ticket** · claimed by <@123456789012345678>');
  assert.equal(adminCardTag('schedule', { state: 'done', text: 'approved', by: '123456789012345678' }), '✅ **Schedule** · approved by <@123456789012345678>');
  assert.equal(adminCardTag('check', { state: 'info' }), '📅 **Schedule check** · FYI');
  assert.equal(adminCardTag('stream', { state: 'done', text: 'expired' }), '✅ **Stream request** · expired');
  assert.throws(() => adminCardTag('nope'), /Unknown admin card type/);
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
