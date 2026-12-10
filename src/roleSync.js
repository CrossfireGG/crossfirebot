// Staff roles copied from the CROSSFIRE INTERNAL server to the community server (ROLE_SYNC_PAIRS,
// "source_guild:source_role=target_guild:target_role;..."). The source side decides: a role given or
// taken there is given or taken on the target side, and leaving the source server takes the target
// role too. Changes made on the target side are not copied back.
//
// Catch-up (on startup, and when someone joins the target server) only ADDS roles: a target role
// someone was given by hand (an owner, a director) is never taken away just because they lack the
// source role.

// INTERNAL (1473173377005912074) -> COMMUNITY (1128905368018354277):
// Leadership -> Leadership, Director -> Director, Production -> Production Team,
// Tournament Operations -> League Admins, Head Admin -> Head Admins, Media Team -> Media Team.
export const DEFAULT_ROLE_SYNC_PAIRS = [
  '1473173377005912074:1474117162741530817=1128905368018354277:1580618707347185714',
  '1473173377005912074:1475225575936360458=1128905368018354277:1128907811489845308',
  '1473173377005912074:1474117290600562920=1128905368018354277:1565415307860902039',
  '1473173377005912074:1474118305169019163=1128905368018354277:1128907825167482900',
  '1473173377005912074:1577898423456108615=1128905368018354277:1476982872371105957',
  '1473173377005912074:1474118209966968842=1128905368018354277:1409219031025713245'
].join(';');

// The target-side changes for one member whose roles changed in guildId.
export function roleSyncChanges(pairs, { guildId, hadRoleIds, hasRoleIds }) {
  const had = new Set(hadRoleIds);
  const has = new Set(hasRoleIds);
  const changes = [];
  for (const { source, target } of pairs) {
    if (source.guildId !== guildId || had.has(source.roleId) === has.has(source.roleId)) continue;
    changes.push({ guildId: target.guildId, roleId: target.roleId, add: has.has(source.roleId) });
  }
  return changes;
}

export function createRoleSync({ client, pairs, log = console }) {
  const reason = (pair) => `Role sync: copied from server ${pair.source.guildId}`;
  const guild = (id) => client.guilds.fetch(id).catch(() => null);

  async function apply(memberId, { guildId, roleId, add }, pair) {
    const targetGuild = await guild(guildId);
    const member = targetGuild ? await targetGuild.members.fetch(memberId).catch(() => null) : null;
    if (!member || member.roles.cache.has(roleId) === add) return false;
    if (add) await member.roles.add(roleId, reason(pair));
    else await member.roles.remove(roleId, reason(pair));
    log.log?.(`[Role sync] ${add ? 'gave' : 'took'} role ${roleId} ${add ? 'to' : 'from'} ${member.user?.tag || memberId} in ${targetGuild.name || guildId}`);
    return true;
  }

  async function applyAll(memberId, changes) {
    for (const change of changes) {
      const pair = pairs.find((p) => p.target.guildId === change.guildId && p.target.roleId === change.roleId);
      await apply(memberId, change, pair).catch((error) => log.error?.(`[Role sync] could not ${change.add ? 'give' : 'take'} role ${change.roleId} for ${memberId}: ${error.message || error}`));
    }
  }

  return {
    // GuildMemberUpdate: copy a source-side role change.
    async memberUpdated(oldMember, newMember) {
      const changes = roleSyncChanges(pairs, {
        guildId: newMember.guild.id,
        hadRoleIds: [...oldMember.roles.cache.keys()],
        hasRoleIds: [...newMember.roles.cache.keys()]
      });
      await applyAll(newMember.id, changes);
    },

    // GuildMemberRemove: leaving the source server takes the roles they had there off the target side.
    async memberLeft(member) {
      if (member.partial) return;
      const changes = roleSyncChanges(pairs, { guildId: member.guild.id, hadRoleIds: [...member.roles.cache.keys()], hasRoleIds: [] });
      await applyAll(member.id, changes);
    },

    // GuildMemberAdd: someone joining the target server gets the roles their source roles give.
    async memberJoined(member) {
      for (const pair of pairs) {
        if (pair.target.guildId !== member.guild.id) continue;
        const sourceGuild = await guild(pair.source.guildId);
        const source = sourceGuild ? await sourceGuild.members.fetch(member.id).catch(() => null) : null;
        if (source?.roles.cache.has(pair.source.roleId)) await applyAll(member.id, [{ guildId: pair.target.guildId, roleId: pair.target.roleId, add: true }]);
      }
    },

    // Startup: everyone with a source role who is in the target server gets the target role.
    async catchUp() {
      const fetched = new Map();
      const membersOf = async (id) => {
        if (!fetched.has(id)) {
          const g = await guild(id);
          fetched.set(id, g ? await g.members.fetch().catch((error) => { log.error?.(`[Role sync] could not load the members of ${id}: ${error.message || error}`); return null; }) : null);
        }
        return fetched.get(id);
      };
      let given = 0;
      for (const pair of pairs) {
        const sourceMembers = await membersOf(pair.source.guildId);
        const targetMembers = await membersOf(pair.target.guildId);
        if (!sourceMembers || !targetMembers) continue;
        for (const source of sourceMembers.values()) {
          if (!source.roles.cache.has(pair.source.roleId)) continue;
          const target = targetMembers.get(source.id);
          if (!target || target.roles.cache.has(pair.target.roleId)) continue;
          const ok = await target.roles.add(pair.target.roleId, reason(pair)).then(() => true)
            .catch((error) => { log.error?.(`[Role sync] could not give role ${pair.target.roleId} to ${source.id}: ${error.message || error}`); return false; });
          if (ok) given += 1;
        }
      }
      log.log?.(`[Role sync] ${pairs.length} pair(s); catch-up gave ${given} missing role(s)`);
      return given;
    }
  };
}
