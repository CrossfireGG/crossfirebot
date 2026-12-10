import test from 'node:test';
import assert from 'node:assert/strict';

import { createRoleSync, DEFAULT_ROLE_SYNC_PAIRS, roleSyncChanges } from '../src/roleSync.js';
import { getConfig } from '../src/config.js';

const INTERNAL = '1473173377005912074';
const COMMUNITY = '1128905368018354277';
const OPS = '1474118305169019163';
const LEAGUE_ADMINS = '1128907825167482900';
const PROD = '1474117290600562920';
const PROD_TEAM = '1565415307860902039';
const pairs = [
  { source: { guildId: INTERNAL, roleId: OPS }, target: { guildId: COMMUNITY, roleId: LEAGUE_ADMINS } },
  { source: { guildId: INTERNAL, roleId: PROD }, target: { guildId: COMMUNITY, roleId: PROD_TEAM } }
];

// A pretend Discord: guilds of members whose roles can be read and changed.
function fakeDiscord(servers) {
  const guilds = new Map();
  for (const [guildId, members] of Object.entries(servers)) {
    const guild = { id: guildId, name: guildId === INTERNAL ? 'INTERNAL' : 'COMMUNITY', members: null };
    const byId = new Map();
    for (const [memberId, roleIds] of Object.entries(members)) {
      const cache = new Set(roleIds);
      byId.set(memberId, {
        id: memberId, guild, partial: false, user: { tag: memberId },
        roles: { cache, add: async (id) => { cache.add(id); }, remove: async (id) => { cache.delete(id); } }
      });
    }
    guild.members = {
      fetch: async (id) => {
        if (id === undefined) return byId;
        if (!byId.has(id)) throw new Error('Unknown Member');
        return byId.get(id);
      }
    };
    guilds.set(guildId, guild);
  }
  return {
    client: { guilds: { fetch: async (id) => { if (!guilds.has(id)) throw new Error('Unknown Guild'); return guilds.get(id); } } },
    member: async (guildId, memberId) => guilds.get(guildId).members.fetch(memberId),
    rolesOf: async (guildId, memberId) => [...(await guilds.get(guildId).members.fetch(memberId)).roles.cache].sort()
  };
}
const quiet = { log: () => {}, error: () => {} };
const snapshot = (member) => ({ id: member.id, guild: member.guild, partial: false, roles: { cache: new Set(member.roles.cache) } });

test('the built-in pairs copy INTERNAL staff roles to COMMUNITY, one way', () => {
  const saved = process.env.ROLE_SYNC_PAIRS;
  delete process.env.ROLE_SYNC_PAIRS;
  try {
    const config = getConfig();
    assert.equal(config.roleSyncPairs.length, 6);
    assert.ok(config.roleSyncPairs.every((pair) => pair.source.guildId === INTERNAL && pair.target.guildId === COMMUNITY));
    assert.deepEqual(config.roleSyncPairs.map((pair) => pair.target.roleId), ['1580618707347185714', '1128907811489845308', PROD_TEAM, LEAGUE_ADMINS, '1476982872371105957', '1409219031025713245']);
  } finally {
    if (saved === undefined) delete process.env.ROLE_SYNC_PAIRS; else process.env.ROLE_SYNC_PAIRS = saved;
  }
  assert.equal(DEFAULT_ROLE_SYNC_PAIRS.split(';').length, 6);
});

test('a role change in INTERNAL becomes a change in COMMUNITY; COMMUNITY changes go nowhere', () => {
  assert.deepEqual(roleSyncChanges(pairs, { guildId: INTERNAL, hadRoleIds: [], hasRoleIds: [OPS] }), [{ guildId: COMMUNITY, roleId: LEAGUE_ADMINS, add: true }]);
  assert.deepEqual(roleSyncChanges(pairs, { guildId: INTERNAL, hadRoleIds: [OPS, PROD], hasRoleIds: [OPS] }), [{ guildId: COMMUNITY, roleId: PROD_TEAM, add: false }]);
  assert.deepEqual(roleSyncChanges(pairs, { guildId: INTERNAL, hadRoleIds: [OPS], hasRoleIds: [OPS, 'other'] }), []);
  assert.deepEqual(roleSyncChanges(pairs, { guildId: COMMUNITY, hadRoleIds: [], hasRoleIds: [LEAGUE_ADMINS] }), []);
});

test('live: given and taken in INTERNAL, given and taken in COMMUNITY; leaving INTERNAL takes it too', async () => {
  const discord = fakeDiscord({ [INTERNAL]: { crown: [], matt: [PROD] }, [COMMUNITY]: { crown: ['fan'], matt: [PROD_TEAM] } });
  const sync = createRoleSync({ client: discord.client, pairs, log: quiet });

  const crown = await discord.member(INTERNAL, 'crown');
  const before = snapshot(crown);
  crown.roles.cache.add(OPS);
  await sync.memberUpdated(before, crown);
  assert.deepEqual(await discord.rolesOf(COMMUNITY, 'crown'), [LEAGUE_ADMINS, 'fan'].sort());

  const withOps = snapshot(crown);
  crown.roles.cache.delete(OPS);
  await sync.memberUpdated(withOps, crown);
  assert.deepEqual(await discord.rolesOf(COMMUNITY, 'crown'), ['fan']);

  // A COMMUNITY-side change is not copied back.
  const communityCrown = await discord.member(COMMUNITY, 'crown');
  const cBefore = snapshot(communityCrown);
  communityCrown.roles.cache.add(LEAGUE_ADMINS);
  await sync.memberUpdated(cBefore, communityCrown);
  assert.deepEqual(await discord.rolesOf(INTERNAL, 'crown'), []);

  await sync.memberLeft(await discord.member(INTERNAL, 'matt'));
  assert.deepEqual(await discord.rolesOf(COMMUNITY, 'matt'), []);
});

test('joining COMMUNITY gives the roles INTERNAL says; catch-up only adds', async () => {
  const discord = fakeDiscord({
    [INTERNAL]: { crown: [OPS, PROD], zoro: [PROD], echo: [] },
    [COMMUNITY]: { crown: [], zoro: [PROD_TEAM], owner: [LEAGUE_ADMINS], newbie: [] }
  });
  const sync = createRoleSync({ client: discord.client, pairs, log: quiet });

  assert.equal(await sync.catchUp(), 2);
  assert.deepEqual(await discord.rolesOf(COMMUNITY, 'crown'), [LEAGUE_ADMINS, PROD_TEAM].sort());
  assert.deepEqual(await discord.rolesOf(COMMUNITY, 'zoro'), [PROD_TEAM]);
  // Given by hand in COMMUNITY, not in INTERNAL at all: kept.
  assert.deepEqual(await discord.rolesOf(COMMUNITY, 'owner'), [LEAGUE_ADMINS]);
  assert.equal(await sync.catchUp(), 0);

  // newbie is in COMMUNITY but not INTERNAL: nothing to give.
  await sync.memberJoined(await discord.member(COMMUNITY, 'newbie'));
  assert.deepEqual(await discord.rolesOf(COMMUNITY, 'newbie'), []);

  // kai is Production in INTERNAL and just joined COMMUNITY.
  const joined = fakeDiscord({ [INTERNAL]: { kai: [PROD] }, [COMMUNITY]: { kai: [] } });
  await createRoleSync({ client: joined.client, pairs, log: quiet }).memberJoined(await joined.member(COMMUNITY, 'kai'));
  assert.deepEqual(await joined.rolesOf(COMMUNITY, 'kai'), [PROD_TEAM]);
});
