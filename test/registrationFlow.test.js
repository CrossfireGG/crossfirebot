import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// The whole registration flow against fake Discord objects: every modal, card and panel goes
// through discord.js's own toJSON(), so a component Discord would refuse fails here.
const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossfire-registration-'));
process.env.BOT_DATA_PATH = path.join(tempDir, 'bot-data.json');
const { createRegistration } = await import('../src/registrationBot.js');
const store = await import('../src/store.js');
const { SHEET_LOOK } = await import('../src/registration.js');
const { writePng } = await import('../src/pngImage.js');

// Logos: a red circle on a see-through square, and what's refused.
const circle = (size, outside) => writePng(size, size, (x, y) => ((x - size / 2) ** 2 + (y - size / 2) ** 2 < (size * 0.45) ** 2 ? [200, 40, 40, 255] : outside));
const GOOD_LOGO = circle(1000, [0, 0, 0, 0]);
const LOGOS = {
  'https://cdn.example/logo.png': GOOD_LOGO,
  'https://cdn.example/small-white.png': circle(300, [255, 255, 255, 255]),
  'https://cdn.example/white.png': circle(1000, [255, 255, 255, 255]),
  'https://cdn.example/broken.png': Buffer.from('not really a png')
};

const NOW = Date.parse('2026-12-05T17:00:00Z');
const TEAM_ID = '0a1b2c3d-0000-4000-8000-00000000000a';
const toJson = (value) => (value && typeof value.toJSON === 'function' ? value.toJSON() : value);
const payloadJson = (payload) => (typeof payload === 'string'
  ? { content: payload }
  : { ...payload, embeds: (payload.embeds || []).map(toJson), components: (payload.components || []).map(toJson) });
const collection = (items) => {
  const map = new Map(items.map((item) => [item.id, item]));
  map.first = () => items[0] || null;
  return map;
};

let messageIds = 0;
function makeChannel(id) {
  const channel = {
    id,
    guildId: 'g1',
    sent: [],
    isTextBased: () => true,
    async send(payload) {
      const message = { id: `m${++messageIds}`, payload: payloadJson(payload), replies: [] };
      message.edit = async (next) => { message.payload = { ...message.payload, ...payloadJson(next) }; return message; };
      message.reply = async (next) => { message.replies.push(next); };
      message.delete = async () => { message.deleted = true; channel.sent = channel.sent.filter((entry) => entry !== message); };
      channel.sent.push(message);
      return message;
    },
    messages: { fetch: async (messageId) => channel.sent.find((message) => message.id === messageId) || null }
  };
  return channel;
}

function setup({ now = () => NOW } = {}) {
  const channels = { panel: makeChannel('panel'), review: makeChannel('review') };
  const dms = [];
  const role = { id: 'role-captain', name: 'Team Captain' };
  const roleCache = new Map([[role.id, role]]);
  roleCache.find = (fn) => [...roleCache.values()].find(fn);
  const participant = { id: 'role-participant', name: 'Season Participant' };
  roleCache.set(participant.id, participant);
  // The server: playerUser(n) accounts (user<n>) are members unless listed in `absent`; anyone else joins with join().
  const members = new Map();
  const absent = new Set();
  const guild = { id: 'g1' };
  const join = (user) => {
    const cache = new Set();
    const member = { id: user.id, user, guild, roles: { cache, add: async (given) => { for (const one of [given].flat()) cache.add(one.id); } } };
    members.set(user.id, member);
    return member;
  };
  const known = (n) => (absent.has(`user${n}`) ? null : members.get(playerUser(n).id) || join(playerUser(n)));
  Object.assign(guild, {
    roles: { fetch: async (id) => (id ? roleCache.get(id) || null : roleCache), cache: roleCache, create: async ({ name }) => { const made = { id: `role-${name}`, name }; roleCache.set(made.id, made); return made; } },
    members: {
      fetch: async (id) => {
        const n = String(id).match(/^30000000000000000(\d+)$/)?.[1];
        const member = members.get(id) || (n ? known(n) : null);
        if (!member) throw new Error('Unknown Member');
        return member;
      },
      search: async ({ query }) => {
        const n = String(query).match(/^user(\d+)$/)?.[1];
        if (n) known(n);
        return new Map([...members].filter(([, member]) => String(member.user?.username || '').includes(query)));
      }
    }
  });
  const client = {
    channels: { fetch: async (id) => channels[id] || null },
    users: { fetch: async (id) => ({ send: async (payload) => { dms.push({ id, content: payload.content }); } }) },
    guilds: { cache: new Map([['g1', guild]]), fetch: async () => guild }
  };
  const sheet = { rows: [], seasons: [], logos: [], roster: [], rosterBlocks: [], rosterSetups: [] };
  const scheduleSheet = {
    mode: 'apps-script',
    setupRegistrationSeason: async (entry) => { sheet.seasons.push(entry); return { ok: true, created: Object.values(entry.tabs), existing: [] }; },
    syncRegistration: async (entry) => { sheet.rows.push(entry); return { ok: true, row: 2 + 12 * (Number(String(entry.key).replace(/\D/g, '')) - 1) }; },
    saveRegistrationLogo: async (file) => { sheet.logos.push(file); return { ok: true, id: 'LOGO', url: 'https://drive.google.com/file/d/LOGO/view' }; },
    addRosterTeam: async (entry) => { sheet.roster.push(entry); return { ok: true, headerRow: 25, existing: false }; },
    addRosterBlock: async (entry) => { sheet.rosterBlocks.push(entry); return { ok: true, row: 2 + 12 * (Number(String(entry.key).replace(/\D/g, '')) - 1) }; },
    setupRosterTab: async (entry) => { sheet.rosterSetups.push(entry); return { ok: true, sheetName: 'S8 Roster changes', created: sheet.rosterSetups.length === 1 }; }
  };
  const faceit = {
    getPlayerByNickname: async (nickname) => (nickname === 'ghost' ? null : {
      nickname,
      player_id: `faceit-id-${nickname}`,
      country: 'us',
      ...(nickname === 'nosteam' ? {} : { steam_id_64: `765611980000000${String(nickname.replace(/\D/g, '')).padStart(2, '0')}` })
    }),
    getTeam: async () => ({ name: 'Alpha FACEIT', members: ['p1', 'p2', 'p3', 'p4', 'p5'].map((nickname) => ({ nickname })) })
  };
  const config = {
    registrationSpreadsheetId: 'sheet',
    registrationLogoFolder: 'Logos',
    rosterSpreadsheetId: 'roster',
    rosterSheetName: 'Roster Tracking',
    rosterLinkLabel: '…',
    teamCaptainRoleName: 'Team Captain',
    seasonParticipantRoleName: 'Season Participant',
    discordGuildId: 'g1'
  };
  // The logo download (Discord's CDN): LOGOS by URL.
  globalThis.fetch = async (url) => {
    const bytes = LOGOS[url] || GOOD_LOGO;
    return { ok: true, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) };
  };
  const registration = createRegistration({ client, config, faceit, scheduleSheet, isStaff: (member) => Boolean(member?.staff), now });
  return { registration, channels, dms, sheet, members, role, participant, roleCache, absent, join, config, client, faceit, scheduleSheet };
}

const captain = { id: '200000000000000001', username: 'alphacap', bot: false };
const staff = { id: '200000000000000009', username: 'admin', bot: false };

function interaction({ customId = null, user = captain, values = null, text = {}, users = {}, files = {}, checks = {}, picked = {}, selects = {}, options = {}, channel = null, modal = false, member = null, fromMessage = false }) {
  const log = { replies: [], updates: [], edits: [], followUps: [], modals: [] };
  const self = {
    customId,
    values,
    user,
    member: member || { id: user.id },
    guildId: 'g1',
    channel,
    deferred: false,
    replied: false,
    log,
    isMessageComponent: () => !modal && Boolean(customId),
    isFromMessage: () => fromMessage,
    async reply(payload) { self.replied = true; log.replies.push(payloadJson(payload)); },
    async update(payload) { self.replied = true; log.updates.push(payloadJson(payload)); },
    async deferUpdate() { self.deferred = true; },
    async deferReply(options) { self.deferred = true; log.deferReply = options || {}; },
    async editReply(payload) { log.edits.push(payloadJson(payload)); },
    async followUp(payload) { log.followUps.push(payloadJson(payload)); },
    async showModal(built) { log.modals.push(built.toJSON()); },
    fields: {
      getTextInputValue: (id) => { if (!(id in text)) throw new Error(`no field ${id}`); return text[id]; },
      getSelectedUsers: (id) => (users[id] ? collection(users[id]) : null),
      getUploadedFiles: (id) => (files[id] ? collection(files[id]) : null),
      getCheckboxGroup: (id) => checks[id] || [],
      getStringSelectValues: (id) => selects[id] || [],
      getSelectedChannels: (id) => (picked[id] ? collection([{ id: picked[id] }]) : null)
    },
    options: {
      getString: (name) => options[name] ?? null,
      getInteger: (name) => options[name] ?? null,
      getChannel: (name) => options[name] ?? null
    }
  };
  return self;
}

const lastShown = (event) => event.log.edits.at(-1) || event.log.updates.at(-1) || event.log.replies.at(-1);
const buttonIds = (payload) => payload.components.flatMap((row) => row.components).map((component) => component.custom_id);
const playerUser = (n) => ({ id: `30000000000000000${n}`, username: `user${n}`, bot: false });

// Adds a player through both pages: page 1 (full name, IGN, nationality, date of birth), Next, then
// page 2 (Discord, HLTV, FACEIT, SteamID64, Twitter). When page 1 is refused, `shown` is that answer.
async function addPlayer(registration, slot, n, { nickname = `p${n}`, user = playerUser(n), by = captain, hltv = `https://www.hltv.org/player/${n}/${nickname}`, fullName = `Player ${n}`, alias = nickname, nationality = 'United States', dob = '01/02/2005', steamId = `765611980000000${String(n).padStart(2, '0')}`, twitter = '' } = {}) {
  const open = interaction({ customId: 'reg_slot', values: [String(slot)], user: by });
  await registration.handleComponent(open);
  assert.equal(open.log.modals.length, 1, 'page 1 opens');
  const pageOne = interaction({ customId: `reg_player:${slot}`, modal: true, user: by, text: { fullName, alias, nationality, dob } });
  await registration.handleComponent(pageOne);
  if (!buttonIds(lastShown(pageOne)).includes(`reg_p2:${slot}`)) return { open, pageOne, shown: lastShown(pageOne) };
  const next = interaction({ customId: `reg_p2:${slot}`, user: by });
  await registration.handleComponent(next);
  assert.equal(next.log.modals.length, 1, 'page 2 opens');
  const submit = interaction({ customId: `reg_player2:${slot}`, modal: true, user: by, text: { discord: user.username, hltv, faceit: `https://www.faceit.com/en/players/${nickname}`, steamId, twitter } });
  await registration.handleComponent(submit);
  return { open, pageOne, next, submit, shown: lastShown(submit) };
}

test('registration: open, fill in the form, submit, accept, mark paid', async () => {
  const { registration, channels, dms, sheet, members, role, participant, roleCache, join } = setup();

  // Staff open registration in the panel channel.
  const open = interaction({ user: staff, channel: channels.panel, options: { action: 'open', season: 'Crossfire Season 8', fee: '$200 per team + $8 PayPal fee', payment_link: 'https://paypal.me/crossfire', closes: '1/15', cap: 48, review_channel: { id: 'review' } } });
  await registration.openSeason(open);
  assert.match(open.log.edits[0].content, /Crossfire Season 8\*\* registration is open/);
  // The season's three tabs are made on the registration sheet, copied from Roster Tracking.
  assert.deepEqual(sheet.seasons[0].tabs, { registrations: 'Crossfire Season 8 Registrations', public: 'Crossfire Season 8 Registrations (Public)', roster: 'Crossfire Season 8 Roster Tracking' });
  assert.deepEqual([sheet.seasons[0].spreadsheetId, sheet.seasons[0].templateSpreadsheetId, sheet.seasons[0].templateSheetName], ['sheet', 'roster', 'Roster Tracking']);
  assert.equal(sheet.seasons[0].blank.registrations.length, 11, 'labels for the first block');
  assert.match(open.log.edits[0].content, /📄 Made "Crossfire Season 8 Registrations", "Crossfire Season 8 Registrations \(Public\)", "Crossfire Season 8 Roster Tracking" on the registration sheet\./);
  const panel = channels.panel.sent[0];
  assert.equal(panel.payload.embeds[0].title, 'Crossfire Season 8 Registration');
  assert.ok(panel.payload.embeds[0].description.startsWith('Captains: click the button below and fill out the form. Entry is **$200 per team + $8 PayPal fee**.'));
  assert.deepEqual(panel.payload.embeds[0].fields.map((field) => field.name), ['Team', 'Starting 5', 'Subs and coach', 'Good to know', 'Registered teams (0) · 💰 paid · ✅ accepted · 🕒 waitlist']);
  assert.equal(panel.payload.embeds[0].fields[4].value, 'None yet.');
  assert.equal(panel.payload.embeds[0].footer.text, 'Teams paid: 0/48');
  assert.deepEqual(buttonIds(panel.payload), ['reg_start']);
  assert.equal(panel.payload.components[0].components[0].label, 'Register Your Team');

  // The captain presses Register: the team form pops up straight away, with the logo.
  const start = interaction({ customId: 'reg_start' });
  await registration.handleComponent(start);
  assert.equal(start.log.replies.length, 0);
  const teamModal = start.log.modals[0];
  assert.equal(teamModal.custom_id, 'reg_team_new');
  assert.equal(teamModal.title, 'Crossfire Season 8 Registration');
  assert.equal(teamModal.components.length, 5);
  assert.equal(teamModal.components[4].component.required, true, 'the logo is required the first time');
  const team = interaction({
    customId: 'reg_team_new', modal: true,
    text: { teamName: 'Alpha', teamFaceit: `https://www.faceit.com/en/teams/${TEAM_ID}`, teamTwitter: '@alpha', vrs: 'n/a' },
    files: { logo: [{ id: 'f1', url: 'https://cdn.example/logo.png', contentType: 'image/png', size: 4 }] }
  });
  await registration.handleComponent(team);
  // A new private message (the Register message itself is left alone), with the rest of the form.
  assert.equal(team.log.deferReply.ephemeral, true);
  assert.equal(team.log.updates.length, 0);
  const form = lastShown(team);
  assert.match(form.content, /Logo saved/);
  assert.deepEqual(buttonIds(form), ['reg_slot', 'reg_team', 'reg_review', 'reg_discard', 'reg_questions', 'reg_paste']);
  // Pressing Register again now shows the form, and the team details can be edited from it.
  const back = interaction({ customId: 'reg_start' });
  await registration.handleComponent(back);
  assert.equal(back.log.replies[0].ephemeral, true);
  assert.deepEqual(buttonIds(back.log.replies[0]), ['reg_slot', 'reg_team', 'reg_review', 'reg_discard', 'reg_questions', 'reg_paste']);
  const teamForm = interaction({ customId: 'reg_team' });
  await registration.handleComponent(teamForm);
  assert.equal(teamForm.log.modals[0].custom_id, 'reg_team_submit');
  assert.equal(teamForm.log.modals[0].title, 'Team details');
  assert.equal(teamForm.log.modals[0].components[4].component.required, false, 'the logo is already in');
  assert.equal(sheet.logos[0].fileName, 'Crossfire Season 8 - Alpha.png');
  assert.equal(sheet.logos[0].base64, GOOD_LOGO.toString('base64'));
  assert.equal(sheet.logos[0].mimeType, 'image/png');

  // Five starters, two forms each.
  for (let n = 1; n <= 5; n += 1) {
    const { shown } = await addPlayer(registration, n - 1, n);
    assert.match(shown.content, new RegExp(`Starter ${n}:\\*\\* p${n} \\(Player ${n}\\)`));
  }
  // The same Discord account twice is refused.
  const twice = await addPlayer(registration, 5, 6, { user: playerUser(1) });
  assert.match(twice.shown.content, /can only be on one roster/);
  assert.deepEqual(buttonIds(twice.shown), ['reg_edit:5', 'reg_p2:5', 'reg_back']);
  // The SteamID64 is required, even when FACEIT has a Steam account linked.
  const sub = await addPlayer(registration, 5, 6, { nickname: 'nosteam', steamId: '' });
  assert.match(sub.shown.content, /SteamID64 is required \(paste their Steam profile link into https:\/\/steamid\.io to find it\)/);
  const typed = await addPlayer(registration, 5, 6, { nickname: 'nosteam', steamId: '76561198000000066' });
  assert.match(typed.shown.content, /Sub 1:\*\* nosteam/);
  assert.equal(typed.shown.embeds[0].color, 0x2ecc71, 'complete');

  // Review & submit: emails, captain, the two boxes.
  const review = interaction({ customId: 'reg_review' });
  await registration.handleComponent(review);
  const finalModal = review.log.modals[0];
  assert.deepEqual(finalModal.components.map((entry) => entry.component.custom_id), ['paypalEmail', 'captain', 'agree'], 'no contact email question');
  const unticked = interaction({ customId: 'reg_final', modal: true, text: { contactEmail: 'cap@example.com', paypalEmail: 'pay@example.com' }, checks: { agree: ['rules'] } });
  await registration.handleComponent(unticked);
  assert.match(lastShown(unticked).content, /Tick both boxes/);
  const final = interaction({ customId: 'reg_final', modal: true, text: { contactEmail: 'cap@example.com', paypalEmail: 'pay@example.com' }, checks: { agree: ['rules', 'fee'] } });
  await registration.handleComponent(final);
  assert.match(lastShown(final).content, /\*\*Alpha\*\* is registered for \*\*Crossfire Season 8\*\* \(#1\) and is on the waitlist/);

  const [saved] = await store.listRegistrations({ season: 'Crossfire Season 8' });
  assert.deepEqual([saved.status, saved.captainId, saved.players.filter(Boolean).length, saved.team.faceitName], ['waitlist', captain.id, 6, 'Alpha FACEIT']);
  assert.deepEqual(saved.notes, ['Not on the FACEIT team yet: nosteam']);
  assert.equal(await store.getRegistrationDraft(captain.id), null, 'the draft is gone once submitted');
  assert.equal(sheet.rows.at(-1).sheetName, 'Crossfire Season 8 Registrations');
  assert.equal(sheet.rows.at(-1).spreadsheetId, 'sheet');
  assert.equal(sheet.rows.at(-1).publicSheetName, 'Crossfire Season 8 Registrations (Public)');
  assert.equal(sheet.rows.at(-1).logLine, 'Dec 5, 2026, 12:00 PM ET · #1 Alpha · Applied · by alphacap', 'the time they applied, in the REGISTRATION LOG');
  assert.equal(sheet.rows.at(-1).rows[1][9], '12/05/2026 12:00 PM', 'and in the Applied EST column');
  assert.equal(sheet.rows.at(-1).rows[0][0], 'Team #1', 'Team #1 in A1');
  assert.deepEqual(sheet.rows.at(-1).publicBlocks.map((block) => block[1][1]), ['Alpha'], 'on the public record as soon as it is submitted');
  const card = channels.review.sent.find((message) => message.payload.embeds?.length);
  assert.deepEqual(buttonIds(card.payload), [`reg_accept:${saved.id}`, `reg_decline:${saved.id}`]);
  assert.match(dms.at(-1).content, /on the waitlist/);

  // Pressing Register again shows where it stands.
  const again = interaction({ customId: 'reg_start' });
  await registration.handleComponent(again);
  assert.match(again.log.replies[0].content, /on the waitlist for \*\*Crossfire Season 8\*\*/);
  assert.deepEqual(buttonIds(again.log.replies[0]), [`reg_withdraw:${saved.id}`]);

  // Only staff can review.
  const sneaky = interaction({ customId: `reg_accept:${saved.id}` });
  await registration.handleComponent(sneaky);
  assert.match(sneaky.log.replies[0].content, /Only staff/);

  // Accept: the captain gets the payment link.
  const accept = interaction({ customId: `reg_accept:${saved.id}`, user: staff, member: { staff: true } });
  await registration.handleComponent(accept);
  assert.match(accept.log.followUps[0].content, /Accepted \*\*Alpha\*\*/);
  assert.match(dms.at(-1).content, /accepted into \*\*Crossfire Season 8\*\*[\s\S]*https:\/\/paypal\.me\/crossfire/);
  // They're asked to put the team name and their Discord ID in the PayPal note; staff see what to look for.
  assert.match(dms.at(-1).content, /\n\*\*In the PayPal note, write your team name and your Discord ID\*\* so we know the payment is yours\. Copy this: `Alpha - 200000000000000001`\n/);
  assert.match(accept.log.edits[0].embeds[0].description, /\*\*PayPal note to look for:\*\* `Alpha - 200000000000000001`/);
  const pressedAgain = interaction({ customId: 'reg_start' });
  await registration.handleComponent(pressedAgain);
  assert.match(pressedAgain.log.replies[0].content, /Copy this: `Alpha - 200000000000000001`/, 'also when they press Register again');
  assert.deepEqual(buttonIds(accept.log.edits[0]), [`reg_paid:${saved.id}`, `reg_decline:${saved.id}`]);
  assert.equal(sheet.rows.at(-1).rows[1][8], 'ACCEPTED');
  assert.match(sheet.rows.at(-1).logLine, / · #1 Alpha · Accepted · by /);

  // Mark paid: onto the roster tab, captain role, panel count.
  join(captain);
  const paid = interaction({ customId: `reg_paid:${saved.id}`, user: staff, member: { staff: true } });
  await registration.handleComponent(paid);
  assert.equal(sheet.roster[0].team.teamName, 'Alpha');
  assert.equal(sheet.roster[0].team.captain, 'alphacap');
  assert.deepEqual(
    [sheet.roster[0].spreadsheetId, sheet.roster[0].sheetName, sheet.roster[0].templateSpreadsheetId, sheet.roster[0].templateSheetName],
    ['sheet', 'Crossfire Season 8 Roster Tracking', 'roster', 'Roster Tracking'],
    "the season's own roster tab, made from Roster Tracking"
  );
  assert.match(paid.log.followUps[0].content, /Added \*\*Alpha\*\* to the Crossfire Season 8 Roster Tracking tab \(row 25\)/);
  assert.ok(members.get(captain.id).roles.cache.has(role.id));
  // Every player (and the captain) gets Season Participant and the team's role, made on the spot.
  const teamRole = roleCache.find((entry) => entry.name === 'Alpha');
  assert.ok(teamRole, 'the team role is made');
  for (const id of [captain.id, playerUser(1).id, playerUser(5).id]) {
    assert.deepEqual([members.get(id).roles.cache.has(teamRole.id), members.get(id).roles.cache.has(participant.id)], [true, true], id);
  }
  assert.match(paid.log.followUps[0].content, /🎭 Made the \*\*Alpha\*\* role\.\n🎭 7 people have \*\*Alpha\*\* and \*\*Season Participant\*\*\./);
  assert.deepEqual(buttonIds(paid.log.edits[0]), [], 'nothing left to press');
  assert.match(paid.log.edits[0].embeds[0].description, /On the roster tab \(row 25\)/);
  assert.doesNotMatch(paid.log.edits[0].embeds[0].description, /PayPal note/, 'paid: nothing to look for');
  assert.equal(panel.payload.embeds[0].footer.text, 'Teams paid: 1/48');
  assert.deepEqual(panel.payload.embeds[0].fields.at(-1), { name: 'Registered teams (1) · 💰 paid · ✅ accepted · 🕒 waitlist', value: '💰 Alpha', inline: false }, 'the registered teams on the panel');
  assert.match(dms.at(-1).content, /Payment received/);

  // Pressing it again does nothing.
  const twicePaid = interaction({ customId: `reg_paid:${saved.id}`, user: staff, member: { staff: true } });
  await registration.handleComponent(twicePaid);
  assert.match(twicePaid.log.followUps[0].content, /paid now, so that wasn't done/);
  assert.equal(sheet.roster.length, 1);

  // A second team can't use a player who is already on Alpha.
  const rival = { id: '200000000000000002', username: 'betacap', bot: false };
  await registration.handleComponent(interaction({ customId: 'reg_start', user: rival }));
  const stolen = await addPlayer(registration, 0, 1, { by: rival });
  assert.match(stolen.shown.content, /Already on \*\*Alpha\*\*'s registration as Starter 1/);

  // Status, then close: the panel's button turns off.
  // /cf registration (no options) shows the staff panel straight away once a season is set up.
  const command = interaction({ user: staff, member: { staff: true } });
  await registration.handleCommand(command);
  assert.equal(command.log.modals.length, 0, 'no form once a season is set up');
  assert.deepEqual(buttonIds(command.log.replies[0]), ['reg_set_main', 'reg_set_more', 'reg_set_sheets', 'reg_set_post', 'reg_set_close', 'reg_set_list', 'reg_set_delete']);
  assert.equal(command.log.replies[0].components[1].components[0].label, 'Update the panel');
  const status = interaction({ customId: 'reg_set_list', user: staff, member: { staff: true } });
  await registration.handleComponent(status);
  assert.match(status.log.replies[0].embeds[0].description, /Paid \(1\)\*\*\n#1 Alpha/);
  const close = interaction({ customId: 'reg_set_close', user: staff, member: { staff: true }, fromMessage: true });
  await registration.handleComponent(close);
  assert.equal(panel.payload.components[0].components[0].disabled, true);
  assert.equal(close.log.edits.at(-1).components[1].components[0].label, 'Reopen sign-ups');
  const late = interaction({ customId: 'reg_start', user: { id: '200000000000000003', username: 'late', bot: false } });
  await registration.handleComponent(late);
  assert.match(late.log.replies[0].content, /registration is closed/);
});

test('registration: decline with a reason, withdraw, and move back to the waitlist', async () => {
  const { registration, channels, dms } = setup();
  await registration.openSeason(interaction({ user: staff, channel: channels.panel, options: { action: 'open', season: 'Crossfire Season 9', payment_link: 'https://paypal.me/cf', review_channel: { id: 'review' } } }));
  const cap = { id: '200000000000000011', username: 'gammacap', bot: false };
  await registration.handleComponent(interaction({ customId: 'reg_start', user: cap }));
  await registration.handleComponent(interaction({
    customId: 'reg_team_new', modal: true, user: cap,
    text: { teamName: 'Gamma', teamFaceit: `https://www.faceit.com/en/teams/${TEAM_ID}`, teamTwitter: '', vrs: 'Gamma' },
    files: { logo: [{ id: 'f1', url: 'https://cdn.example/logo.png', contentType: 'image/png', size: 4 }] }
  }));
  for (let n = 11; n <= 15; n += 1) await addPlayer(registration, n - 11, n, { by: cap });
  const final = interaction({ customId: 'reg_final', modal: true, user: cap, text: { contactEmail: 'g@example.com', paypalEmail: 'g@example.com' }, checks: { agree: ['rules', 'fee'] } });
  await registration.handleComponent(final);
  const [saved] = await store.listRegistrations({ season: 'Crossfire Season 9' });
  assert.equal(saved.number, 1, 'numbers start again each season');

  const declineForm = interaction({ customId: `reg_decline:${saved.id}`, user: staff, member: { staff: true } });
  await registration.handleComponent(declineForm);
  assert.equal(declineForm.log.modals[0].custom_id, `reg_declined:${saved.id}`);
  const decline = interaction({ customId: `reg_declined:${saved.id}`, modal: true, user: staff, member: { staff: true }, text: { reason: 'Roster not eligible' } });
  await registration.handleComponent(decline);
  assert.match(dms.at(-1).content, /declined\.\nReason: Roster not eligible/);
  assert.deepEqual(buttonIds(decline.log.edits[0]), [`reg_reopen:${saved.id}`]);

  const reopen = interaction({ customId: `reg_reopen:${saved.id}`, user: staff, member: { staff: true } });
  await registration.handleComponent(reopen);
  assert.equal((await store.getRegistration(saved.id)).status, 'waitlist');
  assert.equal((await store.getRegistration(saved.id)).declineReason, '');

  const withdraw = interaction({ customId: `reg_withdrawyes:${saved.id}`, user: cap });
  await registration.handleComponent(withdraw);
  assert.match(withdraw.log.edits[0].content, /is withdrawn/);
  assert.equal((await store.getRegistration(saved.id)).status, 'withdrawn');
  const card = channels.review.sent.find((message) => message.id === (saved.reviewMessageId));
  assert.match(card.replies[0].content, /was withdrawn by/);
  const notMine = interaction({ customId: `reg_withdrawyes:${saved.id}`, user: staff });
  await registration.handleComponent(notMine);
  assert.match(notMine.log.edits[0].content, /isn't yours/);
});

test.after(async () => {
  await fs.rm(tempDir, { recursive: true, force: true });
});

test('registration: Review & submit turns on with five starters and says what to fix first', async () => {
  const { registration, channels } = setup();
  await registration.openSeason(interaction({ user: staff, channel: channels.panel, options: { action: 'open', season: 'Crossfire Season 10', payment_link: 'https://paypal.me/cf', review_channel: { id: 'review' } } }));
  const cap = { id: '200000000000000021', username: 'deltacap', bot: false };
  await registration.handleComponent(interaction({ customId: 'reg_start', user: cap }));
  // The team FACEIT link is typed wrong.
  const team = interaction({
    customId: 'reg_team_new', modal: true, user: cap,
    text: { teamName: 'Delta', teamFaceit: 'asd', teamTwitter: '', vrs: 'N/A' },
    files: { logo: [{ id: 'f1', url: 'https://cdn.example/logo.png', contentType: 'image/png', size: 4 }] }
  });
  await registration.handleComponent(team);
  assert.match(lastShown(team).content, /Team FACEIT link must be your team's page/);
  const reviewButton = (payload) => payload.components.flatMap((row) => row.components).find((component) => component.custom_id === 'reg_review');
  let shown;
  for (let n = 21; n <= 25; n += 1) {
    ({ shown } = await addPlayer(registration, n - 21, n, { by: cap }));
    assert.equal(reviewButton(shown).disabled, n < 25, `Review & submit is ${n < 25 ? 'off' : 'on'} with ${n - 20} starters`);
  }
  // The problem is still on the form after adding the players.
  assert.match(shown.embeds[0].description, /\*\*Delta\*\*\n⚠️ Team FACEIT link `asd` isn't a FACEIT team page/);
  const review = interaction({ customId: 'reg_review', user: cap });
  await registration.handleComponent(review);
  assert.equal(review.log.modals.length, 0, 'not the submit form yet');
  assert.match(review.log.updates[0].content, /^\*\*Almost there\. Fix this first:\*\*\n⚠️ Team FACEIT link `asd` isn't a FACEIT team page[^\n]*\nPress \*\*Team details\*\* to fix the team\.$/);
  // Fixed: now Review & submit opens the submit form.
  const fixed = interaction({ customId: 'reg_team_submit', modal: true, user: cap, text: { teamName: 'Delta', teamFaceit: `https://www.faceit.com/en/teams/${TEAM_ID}`, teamTwitter: '', vrs: 'N/A' } });
  await registration.handleComponent(fixed);
  const again = interaction({ customId: 'reg_review', user: cap });
  await registration.handleComponent(again);
  assert.equal(again.log.modals[0].custom_id, 'reg_final');
});

test('registration: Rules and VRS links are buttons, and the team form asks for the VRS team as of the VRS date', async () => {
  const { registration, channels } = setup();
  await registration.openSeason(interaction({ user: staff, channel: channels.panel, options: { action: 'open', season: 'Crossfire Season 11', payment_link: 'https://paypal.me/cf', review_channel: { id: 'review' }, rules: 'https://crossfire.example/rules', vrs_standings: 'https://vrs.example/standings', vrs_date: '1/5/2027' } }));
  const panel = channels.panel.sent.at(-1);
  const links = (payload) => payload.components.flatMap((row) => row.components).filter((component) => component.style === 5).map((component) => [component.label, component.url]);
  assert.deepEqual(links(panel.payload), [['Rules', 'https://crossfire.example/rules'], ['VRS standings', 'https://vrs.example/standings']]);
  assert.match(panel.payload.embeds[0].description, /\*\*Rules:\*\* https:\/\/crossfire\.example\/rules/);
  assert.match(panel.payload.embeds[0].fields[0].value, /VRS team \(as of January 5, 2027\)/);

  const cap = { id: '200000000000000031', username: 'epsiloncap', bot: false };
  const start = interaction({ customId: 'reg_start', user: cap });
  await registration.handleComponent(start);
  const vrs = start.log.modals[0].components[3];
  assert.deepEqual([vrs.label, vrs.description], ['VRS team (as of January 5, 2027)', "Your team's name in the VRS standings on January 5, 2027, or N/A if not ranked then."]);
  const team = interaction({
    customId: 'reg_team_new', modal: true, user: cap,
    text: { teamName: 'Epsilon', teamFaceit: `https://www.faceit.com/en/teams/${TEAM_ID}`, teamTwitter: '', vrs: 'N/A' },
    files: { logo: [{ id: 'f1', url: 'https://cdn.example/logo.png', contentType: 'image/png', size: 4 }] }
  });
  await registration.handleComponent(team);
  assert.deepEqual(links(lastShown(team)), [['Rules', 'https://crossfire.example/rules'], ['VRS standings', 'https://vrs.example/standings']], 'the form has them too');
});

test('registration: a player is two forms: who they are, then their accounts', async () => {
  const { registration, channels } = setup();
  await registration.openSeason(interaction({ user: staff, channel: channels.panel, options: { action: 'open', season: 'Crossfire Season 14', payment_link: 'https://paypal.me/cf', review_channel: { id: 'review' } } }));
  const cap = { id: '200000000000000051', username: 'etacap', bot: false };
  await registration.handleComponent(interaction({ customId: 'reg_start', user: cap }));
  await registration.handleComponent(interaction({ customId: 'reg_team_new', modal: true, user: cap, text: { teamName: 'Eta', teamFaceit: `https://www.faceit.com/en/teams/${TEAM_ID}`, teamTwitter: '', vrs: 'N/A' }, files: { logo: [{ id: 'f1', url: 'https://cdn.example/logo.png', contentType: 'image/png', size: 4 }] } }));

  // Page 1: full name, alias / IGN, nationality, date of birth. Page 2: Discord, HLTV, FACEIT, SteamID64, Twitter.
  const added = await addPlayer(registration, 0, 51, { by: cap, fullName: 'Matthew Drescher', alias: 'BignTallMatt', nationality: 'usa', dob: 'March 4, 2007', twitter: '@BignTallMatt' });
  const boxes = (event) => event.log.modals[0].components.map((entry) => [entry.label, entry.component.custom_id, entry.component.required]);
  assert.equal(added.open.log.modals[0].title, 'Starter 1 · page 1 of 2');
  assert.deepEqual(boxes(added.open), [['Full name', 'fullName', true], ['Alias / IGN', 'alias', true], ['Nationality', 'nationality', true], ['Date of birth', 'dob', true]]);
  assert.match(lastShown(added.pageOne).content, /^\*\*Starter 1\*\* · page 1 of 2 saved: BignTallMatt \(Matthew Drescher\) · United States · born 03\/04\/2007\nPress \*\*Next: page 2\*\*/);
  assert.deepEqual(buttonIds(lastShown(added.pageOne)), ['reg_p2:0', 'reg_edit:0', 'reg_back']);
  assert.equal(added.next.log.modals[0].title, 'Starter 1 · page 2 of 2');
  assert.deepEqual(boxes(added.next), [['Discord username', 'discord', true], ['HLTV profile link', 'hltv', false], ['FACEIT profile link', 'faceit', true], ['SteamID64', 'steamId', true], ['Twitter / X (optional)', 'twitter', false]]);
  // SteamID64 left blank: the one linked on their FACEIT. The IGN is the one typed, not the FACEIT name.
  assert.match(added.shown.content, /^✅ \*\*Starter 1:\*\* BignTallMatt \(Matthew Drescher\) · United States · born 03\/04\/2007 · SteamID64 `76561198000000051`$/);
  assert.match(added.shown.embeds[0].description, /\*\*Starter 1\*\* · BignTallMatt \(Matthew Drescher\) · <@3000000000000000051> · United States · born 03\/04\/2007 · SteamID64 76561198000000051\n/);
  let saved = (await store.getRegistrationDraft(cap.id)).players[0];
  assert.deepEqual([saved.alias, saved.fullName, saved.nationality, saved.dob, saved.steamId, saved.hltv, saved.twitter, saved.discordId],
    ['BignTallMatt', 'Matthew Drescher', 'United States', '2007-03-04', '76561198000000051', 'https://www.hltv.org/player/51/p51', 'https://x.com/BignTallMatt', '3000000000000000051']);
  assert.ok(!buttonIds(added.shown).includes('reg_check'), 'no separate check menu: the player is edited by picking them again');

  // Picking the player again: both pages open filled in.
  const edit = interaction({ customId: 'reg_slot', values: ['0'], user: cap });
  await registration.handleComponent(edit);
  assert.deepEqual(edit.log.modals[0].components.map((entry) => entry.component.value), ['Matthew Drescher', 'BignTallMatt', 'United States', '03/04/2007']);
  await registration.handleComponent(interaction({ customId: 'reg_player:0', modal: true, user: cap, text: { fullName: 'Matthew Drescher', alias: 'BignTallMatt', nationality: 'Canada', dob: '03/04/2007' } }));
  const editTwo = interaction({ customId: 'reg_p2:0', user: cap });
  await registration.handleComponent(editTwo);
  assert.deepEqual(editTwo.log.modals[0].components.map((entry) => entry.component.value), ['user51', 'https://www.hltv.org/player/51/p51', 'https://www.faceit.com/en/players/p51', '76561198000000051', '@BignTallMatt']);
  // A typed SteamID64 is the one saved; no HLTV is fine.
  const changed = interaction({ customId: 'reg_player2:0', modal: true, user: cap, text: { discord: '@User51', hltv: '', faceit: 'https://www.faceit.com/en/players/p51', steamId: '76561198000000099', twitter: '' } });
  await registration.handleComponent(changed);
  assert.match(lastShown(changed).content, /· Canada · born 03\/04\/2007 · SteamID64 `76561198000000099` · no HLTV$/);
  saved = (await store.getRegistrationDraft(cap.id)).players[0];
  assert.deepEqual([saved.nationality, saved.steamId, saved.hltv, saved.twitter], ['Canada', '76561198000000099', '', '']);

  // Page 1 mistakes: said straight away, kept to fix, and no page 2 yet.
  const wrong = await addPlayer(registration, 1, 52, { by: cap, nationality: 'NA', dob: '14/14/2007' });
  assert.match(wrong.shown.content, /\*\*Starter 2\*\*: some details need fixing\.\n• Nationality `NA` isn't a country\.[^\n]*\n• Date of birth `14\/14\/2007` isn't a real date/);
  assert.deepEqual(buttonIds(wrong.shown), ['reg_edit:1', 'reg_back']);
  const again = interaction({ customId: 'reg_edit:1', user: cap });
  await registration.handleComponent(again);
  assert.deepEqual(again.log.modals[0].components.slice(2).map((entry) => entry.component.value), ['NA', '14/14/2007'], 'what they typed, to fix');
  const early = interaction({ customId: 'reg_p2:1', user: cap });
  await registration.handleComponent(early);
  assert.equal(early.log.modals.length, 0, 'page 2 waits for page 1');

  // Page 2 mistakes: a bad HLTV link and SteamID64, with buttons back to either page.
  const bad = await addPlayer(registration, 1, 52, { by: cap, hltv: 's1mple', steamId: '12345' });
  assert.match(bad.shown.content, /• The HLTV link must be an hltv\.org profile[^\n]*\n• SteamID64 must be 17 digits and start with 7656119/);
  assert.deepEqual(buttonIds(bad.shown), ['reg_edit:1', 'reg_p2:1', 'reg_back']);
  const retry = interaction({ customId: 'reg_p2:1', user: cap });
  await registration.handleComponent(retry);
  assert.deepEqual(retry.log.modals[0].components.slice(1, 4).map((entry) => entry.component.value), ['s1mple', 'https://www.faceit.com/en/players/p52', '12345']);
  // A FACEIT name that doesn't exist, and a SteamID64 already on this roster.
  const ghost = await addPlayer(registration, 1, 52, { by: cap, nickname: 'ghost' });
  assert.match(ghost.shown.content, /There's no FACEIT player called \*\*ghost\*\*/);
  const clash = await addPlayer(registration, 1, 52, { by: cap, steamId: '76561198000000099' });
  assert.match(clash.shown.content, /can only be on one roster/);
  assert.ok(!(await store.getRegistrationDraft(cap.id)).players[1], 'nothing saved');
  const fine = await addPlayer(registration, 1, 52, { by: cap });
  assert.match(fine.shown.content, /^✅ \*\*Starter 2:\*\* p52 \(Player 52\) · United States · born 01\/02\/2005 · SteamID64 `76561198000000052`$/);
});

test('registration: the logo must be a PNG, at least 500 × 500, with a transparent background', async () => {
  const { registration, channels, sheet } = setup();
  await registration.openSeason(interaction({ user: staff, channel: channels.panel, options: { action: 'open', season: 'Crossfire Season 13', payment_link: 'https://paypal.me/cf', review_channel: { id: 'review' } } }));
  const panel = channels.panel.sent.at(-1);
  assert.match(panel.payload.embeds[0].fields[0].value, /logo \(PNG, at least 500 × 500 pixels, transparent background\)/);
  const cap = { id: '200000000000000041', username: 'zetacap', bot: false };
  const start = interaction({ customId: 'reg_start', user: cap });
  await registration.handleComponent(start);
  assert.equal(start.log.modals[0].components[4].description, 'PNG, at least 500 × 500 pixels, transparent background.');
  const text = { teamName: 'Zeta', teamFaceit: `https://www.faceit.com/en/teams/${TEAM_ID}`, teamTwitter: '', vrs: 'N/A' };
  const upload = async (file, customId = 'reg_team_submit') => {
    const event = interaction({ customId, modal: true, user: cap, text, files: { logo: [{ id: 'f1', size: 1000, contentType: 'image/png', ...file }] } });
    await registration.handleComponent(event);
    return lastShown(event);
  };
  const before = sheet.logos.length;

  // Too small, and a white background: both said at once, nothing saved.
  let shown = await upload({ url: 'https://cdn.example/small-white.png', name: 'logo.png' }, 'reg_team_new');
  assert.match(shown.content, /⚠️ The logo is 300 × 300 pixels\. It must be at least 500 × 500\.\n⚠️ The logo's background isn't transparent: its corners are filled in\./);
  assert.match(shown.content, /Fix the logo and upload it again in \*\*Team details\*\*\./);
  assert.match(shown.embeds[0].description, /Logo: not uploaded yet[\s\S]*Still needed:\*\* team logo/);
  assert.equal(sheet.logos.length, before);
  // The right size, but not transparent.
  shown = await upload({ url: 'https://cdn.example/white.png', name: 'logo.png' });
  assert.match(shown.content, /background isn't transparent/);
  assert.doesNotMatch(shown.content, /pixels/);
  // A JPEG is refused before it's downloaded; a broken file is caught.
  shown = await upload({ url: 'https://cdn.example/logo.jpg', name: 'logo.jpg', contentType: 'image/jpeg' });
  assert.match(shown.content, /The logo must be a PNG file \(PNG, at least 500 × 500 pixels, transparent background\)\./);
  shown = await upload({ url: 'https://cdn.example/broken.png', name: 'broken.png' });
  assert.match(shown.content, /isn't a PNG the bot can read \(not a PNG\)/);
  assert.equal(sheet.logos.length, before);

  // The right one is saved; a wrong one later keeps it.
  shown = await upload({ url: 'https://cdn.example/logo.png', name: 'logo.png' });
  assert.match(shown.content, /Logo saved/);
  assert.equal(sheet.logos.length, before + 1);
  shown = await upload({ url: 'https://cdn.example/white.png', name: 'logo.png' });
  assert.match(shown.content, /background isn't transparent[^\n]*\nYour earlier logo is kept\./);
  assert.equal((await store.getRegistrationDraft(cap.id)).team.logo, 'https://drive.google.com/file/d/LOGO/view');
  const edit = interaction({ customId: 'reg_team', user: cap });
  await registration.handleComponent(edit);
  assert.equal(edit.log.modals[0].components[4].description, 'Already uploaded. To replace it: PNG, at least 500 × 500 pixels, transparent background.');
});

test('registration: a player not in the Discord yet is added by username and gets their roles when they join', async () => {
  const { registration, channels, sheet, members, participant, roleCache, absent, join } = setup();
  await registration.openSeason(interaction({ user: staff, channel: channels.panel, options: { action: 'open', season: 'Crossfire Season 19', payment_link: 'https://paypal.me/cf', review_channel: { id: 'review' } } }));
  const cap = { id: '200000000000000081', username: 'iotacap', bot: false };
  join(cap);
  await registration.handleComponent(interaction({ customId: 'reg_start', user: cap }));
  await registration.handleComponent(interaction({ customId: 'reg_team_new', modal: true, user: cap, text: { teamName: 'Iota', teamFaceit: `https://www.faceit.com/en/teams/${TEAM_ID}`, teamTwitter: '', vrs: 'N/A' }, files: { logo: [{ id: 'f1', url: 'https://cdn.example/logo.png', contentType: 'image/png', size: 4 }] } }));
  for (let n = 81; n <= 84; n += 1) await addPlayer(registration, n - 81, n, { by: cap });
  // Starter 5 hasn't joined the server: saved by username, with a note. A display name is refused.
  absent.add('user85');
  const display = await addPlayer(registration, 4, 85, { by: cap, user: { username: 'Big Matt' } });
  assert.match(display.shown.content, /• `Big Matt` isn't a Discord username\./);
  const late = await addPlayer(registration, 4, 85, { by: cap, user: { username: '@User85' } });
  assert.match(late.shown.content, /\n⏳ \*\*@user85\*\* isn't in this Discord yet\. That's fine: they get their roles when they join\./);
  assert.match(late.shown.embeds[0].description, /\*\*Starter 5\*\* · p85 \(Player 85\) · @user85 \(not in the Discord yet\) · /);
  // The same username can't be on the roster twice.
  const twice = await addPlayer(registration, 5, 86, { by: cap, user: { username: 'user85' } });
  assert.match(twice.shown.content, /can only be on one roster:\n• Already on this roster as \*\*Starter 5\*\* \(p85\), same Discord\./);

  await registration.handleComponent(interaction({ customId: 'reg_final', modal: true, user: cap, text: { contactEmail: 'cap@example.com', paypalEmail: 'pay@example.com' }, checks: { agree: ['rules', 'fee'] } }));
  const [saved] = await store.listRegistrations({ season: 'Crossfire Season 19' });
  assert.deepEqual([saved.players[4].discord, saved.players[4].discordId], ['user85', null]);
  assert.match(channels.review.sent.at(-1).payload.embeds[0].description, /\*\*Starter 5\*\* · [^\n]* · @user85 \(not in the Discord yet\) · /);

  // Paid: everyone in the server gets the roles; the staff are told who is still to join.
  await registration.handleComponent(interaction({ customId: `reg_accept:${saved.id}`, user: staff, member: { staff: true } }));
  const paid = interaction({ customId: `reg_paid:${saved.id}`, user: staff, member: { staff: true } });
  await registration.handleComponent(paid);
  assert.match(paid.log.followUps[0].content, /🎭 5 people have \*\*Iota\*\* and \*\*Season Participant\*\*\.\n⏳ Not in the Discord yet: @user85\. They get their roles when they join\./);
  const teamRole = roleCache.find((entry) => entry.name === 'Iota');

  // Someone else joining changes nothing; user85 joining is linked and gets both roles.
  const stranger = join({ id: '300000000000000099', username: 'stranger', bot: false });
  await registration.memberJoined(stranger);
  assert.equal(stranger.roles.cache.size, 0);
  absent.delete('user85');
  const syncs = sheet.rows.length;
  const joined = join(playerUser(85));
  await registration.memberJoined(joined);
  assert.deepEqual([joined.roles.cache.has(teamRole.id), joined.roles.cache.has(participant.id)], [true, true]);
  const after = await store.getRegistration(saved.id);
  assert.equal(after.players[4].discordId, playerUser(85).id);
  assert.equal(sheet.rows.length, syncs + 1, 'the registrations tab gets their Discord ID');
  assert.match(channels.review.sent.at(-1).payload.embeds[0].description, /\*\*Starter 5\*\* · [^\n]* · <@3000000000000000085> · /);
  assert.ok(members.has(playerUser(85).id));
});

test('registration: the captain is typed by username, who can join the Discord later, and the card says who submitted', async () => {
  const { registration, channels, dms, members, role, roleCache, join } = setup();
  await registration.openSeason(interaction({ user: staff, channel: channels.panel, options: { action: 'open', season: 'Crossfire Season 20', payment_link: 'https://paypal.me/cf', review_channel: { id: 'review' } } }));
  const manager = { id: '200000000000000091', username: 'kappamanager', bot: false };
  join(manager);
  await registration.handleComponent(interaction({ customId: 'reg_start', user: manager }));
  await registration.handleComponent(interaction({ customId: 'reg_team_new', modal: true, user: manager, text: { teamName: 'Kappa', teamFaceit: `https://www.faceit.com/en/teams/${TEAM_ID}`, teamTwitter: '', vrs: 'N/A' }, files: { logo: [{ id: 'f1', url: 'https://cdn.example/logo.png', contentType: 'image/png', size: 4 }] } }));
  for (let n = 91; n <= 95; n += 1) await addPlayer(registration, n - 91, n, { by: manager });
  // The captain box is a typed username now.
  const open = interaction({ customId: 'reg_review', user: manager });
  await registration.handleComponent(open);
  const box = open.log.modals[0].components[1];
  assert.deepEqual([box.label, box.component.type, box.component.required], ["Team captain's Discord username", 4, false]);
  const final = (captain) => interaction({ customId: 'reg_final', modal: true, user: manager, text: { contactEmail: 'cap@example.com', paypalEmail: 'pay@example.com', captain }, checks: { agree: ['rules', 'fee'] } });
  const bad = final('Kappa Captain');
  await registration.handleComponent(bad);
  assert.ok(lastShown(bad).content.includes("• Team captain: `Kappa Captain` isn't a Discord username."), lastShown(bad).content);
  const done = final('@KappaCap');
  await registration.handleComponent(done);
  assert.ok(lastShown(done).content.includes("the payment link is DMed to you.\n⏳ **@kappacap** (your captain) isn't in this Discord yet."), lastShown(done).content);
  const [saved] = await store.listRegistrations({ season: 'Crossfire Season 20' });
  assert.deepEqual([saved.captainId, saved.captainName, saved.registrantId], [null, 'kappacap', manager.id]);
  const card = () => channels.review.sent.at(-1).payload.embeds[0].description;
  assert.ok(card().includes("**Captain:** @kappacap (not in the Discord yet)\n**Submitted by:** <@200000000000000091> (kappamanager)\n"), card());

  // Accept: the payment link goes to whoever submitted the form, with their ID for the PayPal note.
  const accept = interaction({ customId: `reg_accept:${saved.id}`, user: staff, member: { staff: true } });
  await registration.handleComponent(accept);
  assert.ok(accept.log.followUps[0].content.includes("<@200000000000000091> (who submitted the form) was DMed the payment link. The captain, @kappacap (not in the Discord yet), can't be DMed."), accept.log.followUps[0].content);
  assert.ok(dms.at(-1).content.includes("Copy this: `Kappa - 200000000000000091`"), dms.at(-1).content);
  assert.equal(dms.at(-1).id, manager.id);

  // Paid: the captain's role waits for them; when they join they are linked and get all three.
  const paid = interaction({ customId: `reg_paid:${saved.id}`, user: staff, member: { staff: true } });
  await registration.handleComponent(paid);
  assert.ok(paid.log.followUps[0].content.includes("⏳ The captain, @kappacap, isn't in the Discord yet. They get **Team Captain** when they join."), paid.log.followUps[0].content);
  const joined = join({ id: '200000000000000092', username: 'kappacap', bot: false });
  await registration.memberJoined(joined);
  const after = await store.getRegistration(saved.id);
  assert.deepEqual([after.captainId, after.captainName], ['200000000000000092', 'kappacap']);
  const teamRole = roleCache.find((entry) => entry.name === 'Kappa');
  assert.deepEqual([joined.roles.cache.has(role.id), joined.roles.cache.has(teamRole.id)], [true, true]);
  assert.ok(card().includes("**Captain:** <@200000000000000092> (kappacap)\n**Submitted by:** <@200000000000000091> (kappamanager)\n"), card());
  assert.ok(members.has(joined.id));
});

test('registration: staff delete the season from the setup panel', async () => {
  const { registration, channels, config } = setup();
  await registration.openSeason(interaction({ user: staff, channel: channels.panel, options: { action: 'open', season: 'Crossfire Season 21', fee: '$200', payment_link: 'https://paypal.me/cf', closes: '1/15', review_channel: { id: 'review' } } }));
  const panel = channels.panel.sent.at(-1);
  // One team submits; another captain leaves a form unfinished.
  const cap = { id: '200000000000000021', username: 'deltacap', bot: false };
  await registration.handleComponent(interaction({ customId: 'reg_start', user: cap }));
  await registration.handleComponent(interaction({
    customId: 'reg_team_new', modal: true, user: cap,
    text: { teamName: 'Delta', teamFaceit: `https://www.faceit.com/en/teams/${TEAM_ID}`, teamTwitter: '', vrs: 'Delta' },
    files: { logo: [{ id: 'f1', url: 'https://cdn.example/logo.png', contentType: 'image/png', size: 4 }] }
  }));
  for (let n = 21; n <= 25; n += 1) await addPlayer(registration, n - 21, n, { by: cap });
  await registration.handleComponent(interaction({ customId: 'reg_final', modal: true, user: cap, text: { contactEmail: 'd@example.com', paypalEmail: 'd@example.com' }, checks: { agree: ['rules', 'fee'] } }));
  const [saved] = await store.listRegistrations({ season: 'Crossfire Season 21' });
  const card = channels.review.sent.find((message) => message.id === saved.reviewMessageId);
  const unfinished = { id: '200000000000000022', username: 'halfway', bot: false };
  await registration.handleComponent(interaction({ customId: 'reg_start', user: unfinished }));
  assert.ok(await store.getRegistrationDraft(unfinished.id));

  // /cf registration -> Delete season -> a confirm that says what goes and what stays.
  const by = { user: staff, member: { staff: true } };
  const command = interaction(by);
  await registration.handleCommand(command);
  assert.ok(buttonIds(command.log.replies[0]).includes('reg_set_delete'));
  const ask = interaction({ ...by, customId: 'reg_set_delete', fromMessage: true });
  await registration.handleComponent(ask);
  const confirm = ask.log.edits.at(-1);
  assert.equal(confirm.embeds[0].title, '🗑️ Delete Crossfire Season 21?');
  assert.match(confirm.embeds[0].description, /all 1 sign-up and their review cards are deleted/);
  assert.match(confirm.embeds[0].description, /can't be undone/);
  assert.deepEqual(buttonIds(confirm), ['reg_set_delyes', 'reg_set_delno']);
  assert.equal(panel.deleted, undefined, 'nothing happens before Yes');

  // Keep it: back to the panel.
  const keep = interaction({ ...by, customId: 'reg_set_delno', fromMessage: true });
  await registration.handleComponent(keep);
  assert.equal(keep.log.edits.at(-1).embeds[0].title, '📝 Registration setup');

  // Yes: the panel, the card, the sign-up and the unfinished form are gone; fee and links are kept.
  const yes = interaction({ ...by, customId: 'reg_set_delyes', fromMessage: true });
  await registration.handleComponent(yes);
  assert.match(yes.log.edits.at(-1).content, /^🗑️ \*\*Crossfire Season 21\*\* is deleted: the Register panel, 1 sign-up and their review cards and its dates are gone\./);
  assert.deepEqual(yes.log.edits.at(-1).components, []);
  assert.equal(panel.deleted, true);
  assert.equal(card.deleted, true);
  assert.deepEqual(await store.listRegistrations({ season: 'Crossfire Season 21' }), []);
  assert.equal(await store.getRegistrationDraft(unfinished.id), null);
  const after = await store.getRegistrationSettings();
  assert.deepEqual([after.season, after.open, after.closesOn ?? null, after.panelMessageId], [null, false, null, null]);
  assert.deepEqual([after.fee, after.paymentLink, after.reviewChannelId], ['$200', 'https://paypal.me/cf', 'review']);
  assert.equal(config.rosterSheetName, 'Roster Tracking');

  // Next /cf registration starts at step 1, with the kept settings filled in.
  const next = interaction(by);
  await registration.handleCommand(next);
  assert.equal(next.log.modals[0].title, 'Step 1 of 3: Season & dates');
  assert.equal(next.log.modals[0].components[0].component.value ?? '', '');
  // A new season under the same name starts at #1 again.
  await registration.openSeason(interaction({ user: staff, channel: channels.panel, options: { action: 'open', season: 'Crossfire Season 21' } }));
  assert.match(channels.panel.sent.at(-1).payload.embeds[0].description, /Entry is \*\*\$200\*\*/);
});

test('registration: staff fill the form with test answers in one press, then submit it live', async () => {
  const { registration, channels, sheet } = setup();
  await registration.openSeason(interaction({ user: staff, channel: channels.panel, options: { action: 'open', season: 'Crossfire Season 22', fee: '$200', payment_link: 'https://paypal.me/cf', closes: '1/15', review_channel: { id: 'review' } } }));
  const by = { user: staff, member: { staff: true } };

  // A captain goes straight to the team form, with no test button anywhere.
  const captainStart = interaction({ customId: 'reg_start' });
  await registration.handleComponent(captainStart);
  assert.equal(captainStart.log.modals.length, 1);
  const sneaky = interaction({ customId: 'reg_testfill' });
  await registration.handleComponent(sneaky);
  assert.match(sneaky.log.replies[0].content, /Only staff/);
  assert.equal((await store.getRegistrationDraft(captain.id)).team.name, undefined);

  // Staff get the form, with 🧪 Fill with test answers.
  const start = interaction({ ...by, customId: 'reg_start' });
  await registration.handleComponent(start);
  assert.equal(start.log.modals.length, 0);
  assert.ok(buttonIds(start.log.replies[0]).includes('reg_testfill'));
  const fill = interaction({ ...by, customId: 'reg_testfill' });
  await registration.handleComponent(fill);
  const filled = fill.log.edits.at(-1);
  assert.match(filled.content, /🧪 Filled in \*\*TEST Team \w+\*\* with 5 test players/);
  assert.match(filled.content, /Test logo saved in the logo folder/);
  const review = filled.components.flatMap((row) => row.components).find((component) => component.custom_id === 'reg_review');
  assert.equal(review.disabled, false, 'Review & submit is on');
  assert.equal(sheet.logos.length, 1);
  assert.match(sheet.logos[0].fileName, /TEST Team/);
  const { readPng } = await import('../src/pngImage.js');
  const { logoImageProblems } = await import('../src/registration.js');
  assert.deepEqual(logoImageProblems(readPng(Buffer.from(sheet.logos[0].base64, 'base64'))), [], 'the test logo passes the logo rules');

  // The final form has the test emails in; tick the boxes and submit.
  const final = interaction({ ...by, customId: 'reg_review' });
  await registration.handleComponent(final);
  const values = Object.fromEntries(final.log.modals[0].components.map((part) => [part.component?.custom_id, part.component?.value]));
  assert.equal(values.paypalEmail, 'test-paypal@example.com');
  const submit = interaction({ ...by, customId: 'reg_final', modal: true, text: { contactEmail: values.contactEmail, paypalEmail: values.paypalEmail, captain: '' }, checks: { agree: ['rules', 'fee'] } });
  await registration.handleComponent(submit);
  assert.match(submit.log.edits.at(-1).content, /TEST Team \w+\*\* is registered for \*\*Crossfire Season 22\*\* \(#1\)/);
  const [saved] = await store.listRegistrations({ season: 'Crossfire Season 22' });
  assert.equal(saved.players.filter(Boolean).length, 5);
  assert.equal(saved.captainId, staff.id);
  assert.ok(saved.reviewMessageId, 'a review card was posted');
  assert.deepEqual([sheet.rows.at(-1).key, sheet.rows.at(-1).keyColumn, sheet.rows.at(-1).keyOnHeader], [`Team #${saved.number}`, 1, true]);
});

test('registration: captains copy the player questions, and paste each player\'s reply back in', async () => {
  const { registration, channels } = setup();
  await registration.openSeason(interaction({ user: staff, channel: channels.panel, options: { action: 'open', season: 'Crossfire Season 24', payment_link: 'https://paypal.me/cf', review_channel: { id: 'review' } } }));
  const cap = { id: '200000000000000024', username: 'golfcap', bot: false };
  await registration.handleComponent(interaction({ customId: 'reg_start', user: cap }));
  await registration.handleComponent(interaction({
    customId: 'reg_team_new', modal: true, user: cap,
    text: { teamName: 'Golf', teamFaceit: `https://www.faceit.com/en/teams/${TEAM_ID}`, teamTwitter: '', vrs: 'N/A' },
    files: { logo: [{ id: 'f1', url: 'https://cdn.example/logo.png', contentType: 'image/png', size: 4 }] }
  }));

  // 📋 Questions for players: one block to copy, in a code block.
  const questions = interaction({ customId: 'reg_questions', user: cap });
  await registration.handleComponent(questions);
  const sent = questions.log.replies[0];
  assert.equal(sent.ephemeral, true);
  assert.match(sent.content, /Copy this and send it to each player/);
  assert.match(sent.content, /```\nCrossfire Season 24 registration for Golf: fill this in and send it back to your captain\.\n\nFull name: \nIGN: \nNationality: \nDate of birth \(MM\/DD\/YYYY\): \nDiscord username: \nFACEIT profile link: \nHLTV profile link \(or none\): \nSteamID64 \(17 digits, from steamid\.io\): \nTwitter \/ X \(or none\): \n```/);

  // 📥 Paste player answers: which spot (the first empty one is picked) and the reply.
  const open = interaction({ customId: 'reg_paste', user: cap });
  await registration.handleComponent(open);
  const form = open.log.modals[0];
  assert.equal(form.title, 'Paste player answers');
  const slot = form.components[0].component;
  assert.deepEqual([slot.type, slot.options.find((option) => option.default)?.label], [3, 'Starter 1']);

  // A filled-in reply (the questions as sent): the player is saved, SteamID64 from FACEIT.
  const reply = sent.content.split('```')[1].trim()
    .replace('Full name: ', 'Full name: Player Seven')
    .replace('IGN: ', 'IGN: p7')
    .replace('Nationality: ', 'Nationality: USA')
    .replace('(MM/DD/YYYY): ', '(MM/DD/YYYY): 03/14/2007')
    .replace('Discord username: ', 'Discord username: @user7')
    .replace('FACEIT profile link: ', 'FACEIT profile link: https://www.faceit.com/en/players/p7')
    .replace('HLTV profile link (or none): ', 'HLTV profile link (or none): none')
    .replace('from steamid.io): ', 'from steamid.io): 76561198000000007')
    .replace('Twitter / X (or none):', 'Twitter / X (or none): @p7cs');
  const paste = interaction({ customId: 'reg_pasted', modal: true, user: cap, selects: { slot: ['0'] }, text: { answers: reply } });
  await registration.handleComponent(paste);
  assert.match(paste.log.edits.at(-1).content, /✅ \*\*Starter 1:\*\* p7 \(Player Seven\) · United States · born 03\/14\/2007 · SteamID64 `76561198000000007` · no HLTV/);
  const saved = (await store.getRegistrationDraft(cap.id)).players[0];
  assert.deepEqual([saved.alias, saved.discord, saved.discordId, saved.faceit, saved.hltv, saved.twitter, saved.faceitId], ['p7', 'user7', '300000000000000007', 'https://www.faceit.com/en/players/p7', '', 'https://x.com/p7cs', 'faceit-id-p7'], 'their FACEIT ID, from FACEIT');

  // Written another way (any order, other labels, the answer under its label): still read.
  const loose = interaction({ customId: 'reg_pasted', modal: true, user: cap, selects: { slot: ['1'] }, text: { answers: '**Name:** Player Eight\n- discord: user8\nign - p8\ncountry = Canada\nDOB:\n01/02/2006\nfaceit: https://www.faceit.com/en/players/p8\nsteam: 76561198000000008' } });
  await registration.handleComponent(loose);
  assert.match(loose.log.edits.at(-1).content, /✅ \*\*Starter 2:\*\* p8 \(Player Eight\) · Canada · born 01\/02\/2006/);

  // Something wrong: the usual fix message, and that page opens filled in with what was pasted.
  const wrong = interaction({ customId: 'reg_pasted', modal: true, user: cap, selects: { slot: ['2'] }, text: { answers: reply.replace('IGN: p7', 'IGN: p9').replace('Discord username: @user7', 'Discord username: @user9').replace('/players/p7', '/players/p9').replace('Nationality: USA', 'Nationality: Murica') } });
  await registration.handleComponent(wrong);
  const fix = wrong.log.edits.at(-1);
  assert.match(fix.content, /\*\*Starter 3\*\*: some details need fixing\.\n• Nationality `Murica` isn't a country/);
  assert.deepEqual(buttonIds(fix), ['reg_edit:2', 'reg_back']);
  const page1 = interaction({ customId: 'reg_edit:2', user: cap });
  await registration.handleComponent(page1);
  assert.deepEqual(page1.log.modals[0].components.map((part) => part.component.value), ['Player Seven', 'p9', 'Murica', '03/14/2007']);
  await registration.handleComponent(interaction({ customId: 'reg_player:2', modal: true, user: cap, text: { fullName: 'Player Seven', alias: 'p9', nationality: 'Mexico', dob: '03/14/2007' } }));
  const page2 = interaction({ customId: 'reg_p2:2', user: cap });
  await registration.handleComponent(page2);
  assert.deepEqual(page2.log.modals[0].components.map((part) => part.component.value), ['@user9', undefined, 'https://www.faceit.com/en/players/p9', '76561198000000007', '@p7cs'], 'page 2 filled in from the paste');
  // No SteamID64 in the reply: it's required.
  const noSteam = interaction({ customId: 'reg_pasted', modal: true, user: cap, selects: { slot: ['3'] }, text: { answers: reply.replace(/IGN: p7/, 'IGN: p10').replace('@user7', '@user10').replace('/players/p7', '/players/p10').replace('from steamid.io): 76561198000000007', 'from steamid.io): ') } });
  await registration.handleComponent(noSteam);
  assert.match(noSteam.log.edits.at(-1).content, /\*\*Starter 4\*\*: some details need fixing\.\n• SteamID64 is required/);

  // Nothing that looks like answers.
  const junk = interaction({ customId: 'reg_pasted', modal: true, user: cap, selects: { slot: ['3'] }, text: { answers: 'hey here you go lol' } });
  await registration.handleComponent(junk);
  assert.match(junk.log.edits.at(-1).content, /Couldn't find any answers in that/);
});

test('registration: tabs staff made (linked in step 3) are used as they are', async () => {
  let clock = NOW;
  const { registration, channels, sheet, config } = setup({ now: () => clock });
  const regTab = 'https://docs.google.com/spreadsheets/d/1uHrhvN_ezcWWQA7rBaE0t2AyFn5Ji5mzsrx9KKAP2-M/edit?gid=0#gid=0';
  const publicTab = 'https://docs.google.com/spreadsheets/d/18LwNY0GN7bSfNbiieH3toj7BaH-q_CK2Cj8tOZUEDwk/edit?gid=0#gid=0';
  const made = sheet.seasons.length;
  const open = interaction({ user: staff, channel: channels.panel, options: { season: 'Crossfire Season 23', payment_link: 'https://paypal.me/cf', review_channel: { id: 'review' }, sheet: regTab, team_list: publicTab } });
  await registration.openSeason(open);
  assert.equal(sheet.seasons.length, made, 'no season tabs are made');
  assert.match(open.log.edits.at(-1).content, /📄 Sign-ups go on the registration tab you linked, and on the public team list's tab as soon as they submit\./);

  // A team signs up: its block goes on the linked tab (by gid), the public record gets nobody yet.
  const cap = { id: '200000000000000031', username: 'echocap', bot: false };
  await registration.handleComponent(interaction({ customId: 'reg_start', user: cap }));
  await registration.handleComponent(interaction({
    customId: 'reg_team_new', modal: true, user: cap,
    text: { teamName: 'Echo', teamFaceit: `https://www.faceit.com/en/teams/${TEAM_ID}`, teamTwitter: '', vrs: 'Echo' },
    files: { logo: [{ id: 'f1', url: 'https://cdn.example/logo.png', contentType: 'image/png', size: 4 }] }
  }));
  for (let n = 31; n <= 35; n += 1) await addPlayer(registration, n - 31, n, { by: cap });
  await registration.handleComponent(interaction({ customId: 'reg_final', modal: true, user: cap, text: { contactEmail: 'e@example.com', paypalEmail: 'e@example.com' }, checks: { agree: ['rules', 'fee'] } }));
  const submitted = sheet.rows.at(-1);
  assert.deepEqual([submitted.spreadsheetId, submitted.sheetGid, submitted.publicSpreadsheetId, submitted.publicSheetGid], ['1uHrhvN_ezcWWQA7rBaE0t2AyFn5Ji5mzsrx9KKAP2-M', 0, '18LwNY0GN7bSfNbiieH3toj7BaH-q_CK2Cj8tOZUEDwk', 0]);
  assert.deepEqual([submitted.rows[1][8], submitted.statusColor], ['WAITLIST', null]);
  assert.deepEqual(submitted.publicBlocks.map((block) => block[1][1]), ['Echo'], 'listed publicly once submitted');

  // Accepted, then paid: PAID in green and on the public record; no roster block is added anywhere.
  const [saved] = await store.listRegistrations({ season: 'Crossfire Season 23' });
  await registration.handleComponent(interaction({ customId: `reg_accept:${saved.id}`, user: staff, member: { staff: true } }));
  const rosterCalls = sheet.roster.length;
  const paid = interaction({ customId: `reg_paid:${saved.id}`, user: staff, member: { staff: true } });
  await registration.handleComponent(paid);
  assert.equal(sheet.roster.length, rosterCalls, 'no Roster Tracking block');
  assert.doesNotMatch(JSON.stringify(paid.log), /Roster Tracking tab/);
  const after = sheet.rows.at(-1);
  assert.deepEqual([after.rows[1][8], after.statusColumn, after.statusColor], ['PAID', 9, '#b7e1cd']);
  assert.deepEqual(after.publicBlocks.map((block) => block[1][1]), ['Echo']);

  // Sign-ups are open, but no roster changes tab is linked: roster changes stay where they are.
  clock = Date.parse('2027-01-21T01:00:00Z');
  await registration.tick();
  assert.equal(config.rosterSheetName, 'Roster Tracking');
  assert.notEqual((await store.getRegistrationSettings()).rosterTab?.season, 'Crossfire Season 23');
  await store.saveRegistrationSettings({ sheetUrl: '', spreadsheetId: null, teamListUrl: '' });
});

test('registration: with a roster changes tab linked, roster changes use it once sign-ups open, and paid teams go on it', async () => {
  let clock = NOW;
  const { registration, channels, sheet, config } = setup({ now: () => clock });
  await store.saveRegistrationSettings({ rosterTab: null });
  const rnr = 'https://docs.google.com/spreadsheets/d/1uHrhvN_ezcWWQA7rBaE0t2AyFn5Ji5mzsrx9KKAP2-M/edit';
  const open = interaction({ user: staff, channel: channels.panel, options: { season: 'Crossfire Season 24', payment_link: 'https://paypal.me/cf', review_channel: { id: 'review' }, sheet: `${rnr}?gid=0#gid=0`, roster_tab: `${rnr}?gid=777#gid=777`, opens: '12/7 7pm' } });
  await registration.openSeason(open);
  // Post (before sign-ups open): the history box is drawn on it; roster changes stay where they are.
  assert.deepEqual(sheet.rosterSetups.at(-1), { spreadsheetId: '1uHrhvN_ezcWWQA7rBaE0t2AyFn5Ji5mzsrx9KKAP2-M', sheetGid: 777, column: 12, look: SHEET_LOOK });
  assert.match(open.log.edits.at(-1).content, /📋 Paid teams go on the roster changes tab \("S8 Roster changes"\), which now has its ROSTER CHANGE HISTORY box\. Roster changes use it as soon as sign-ups open\./);
  assert.equal(config.rosterSheetName, 'Roster Tracking');
  // Sign-ups open: roster changes use the linked tab, by its name, and staff are told.
  clock = Date.parse('2026-12-08T00:00:00Z');
  await registration.tick();
  assert.deepEqual([config.rosterSpreadsheetId, config.rosterSheetName], ['1uHrhvN_ezcWWQA7rBaE0t2AyFn5Ji5mzsrx9KKAP2-M', 'S8 Roster changes']);
  assert.equal(channels.review.sent.at(-1).payload.content, '📋 **Crossfire Season 24** sign-ups are open. Roster changes now use the "S8 Roster changes" tab (before: "Roster Tracking").');

  const cap = { id: '200000000000000041', username: 'golfcap', bot: false };
  await registration.handleComponent(interaction({ customId: 'reg_start', user: cap }));
  await registration.handleComponent(interaction({
    customId: 'reg_team_new', modal: true, user: cap,
    text: { teamName: 'Golf', teamFaceit: `https://www.faceit.com/en/teams/${TEAM_ID}`, teamTwitter: '', vrs: 'Golf' },
    files: { logo: [{ id: 'f1', url: 'https://cdn.example/logo.png', contentType: 'image/png', size: 4 }] }
  }));
  for (let n = 41; n <= 45; n += 1) await addPlayer(registration, n - 41, n, { by: cap });
  await registration.handleComponent(interaction({ customId: 'reg_final', modal: true, user: cap, text: { paypalEmail: 'g@example.com' }, checks: { agree: ['rules', 'fee'] } }));
  const [saved] = await store.listRegistrations({ season: 'Crossfire Season 24' });
  await registration.handleComponent(interaction({ customId: `reg_accept:${saved.id}`, user: staff, member: { staff: true } }));
  assert.equal(sheet.rosterBlocks.length, 0, 'not before it is paid');

  // Paid: its block goes on the roster changes tab, in the registration layout.
  const paid = interaction({ customId: `reg_paid:${saved.id}`, user: staff, member: { staff: true } });
  await registration.handleComponent(paid);
  const block = sheet.rosterBlocks.at(-1);
  assert.deepEqual([block.spreadsheetId, block.sheetGid, block.key, block.keyOnHeader, block.look], ['1uHrhvN_ezcWWQA7rBaE0t2AyFn5Ji5mzsrx9KKAP2-M', 777, `Team #${saved.number}`, true, SHEET_LOOK]);
  assert.deepEqual([block.rows[1][0], block.rows[1][1], block.rows[1][2], block.rows[3][1]], ['Team Info', 'Golf', 'golfcap', 'p41']);
  assert.match(JSON.stringify(paid.log), /📋 Added \*\*Golf\*\* to the roster changes tab \(row \d+\)\./);
  assert.equal(sheet.roster.length, 0, 'no Roster Tracking block');

  // Posted when sign-ups are already open: the switch happens straight away.
  await store.saveRegistrationSettings({ rosterTab: null });
  config.rosterSpreadsheetId = 'roster';
  config.rosterSheetName = 'Roster Tracking';
  await registration.openSeason(interaction({ user: staff, channel: channels.panel, options: { season: 'Crossfire Season 25', review_channel: { id: 'review' } } }));
  assert.deepEqual([config.rosterSheetName, (await store.getRegistrationSettings()).rosterTab.season], ['S8 Roster changes', 'Crossfire Season 25']);
  await store.saveRegistrationSettings({ sheetUrl: '', spreadsheetId: null, rosterUrl: '', opensAt: null, season: null, open: false, rosterTab: null });
  config.rosterSpreadsheetId = 'roster';
  config.rosterSheetName = 'Roster Tracking';
});

test('registration: the rules link starts as CROSSFIRE_RULES_URL', async () => {
  const { registration, channels } = setup();
  const created = createRegistration({ client: { channels: { fetch: async (id) => channels[id] || null } }, config: { rulesUrl: 'https://crossfire.example/default-rules' }, scheduleSheet: { mode: 'log-only' }, isStaff: () => true, now: () => NOW });
  await store.saveRegistrationSettings({ rulesUrl: undefined }); // as if no season was ever opened
  await created.openSeason(interaction({ user: staff, channel: channels.panel, options: { action: 'open', season: 'Crossfire Season 12', review_channel: { id: 'review' } } }));
  assert.equal((await store.getRegistrationSettings()).rulesUrl, 'https://crossfire.example/default-rules');
  await registration.openSeason(interaction({ user: staff, channel: channels.panel, options: { action: 'open', rules: 'none' } }));
  await created.openSeason(interaction({ user: staff, channel: channels.panel, options: { action: 'open' } }));
  assert.equal((await store.getRegistrationSettings()).rulesUrl, '', 'cleared stays cleared');
});

test('registration: the public team list sheet gets the public tab and a Registered teams button', async () => {
  const { registration, channels, sheet } = setup();
  const list = 'https://docs.google.com/spreadsheets/d/1PublicTeamListSheet000000000000/edit';
  const open = interaction({ user: staff, channel: channels.panel, options: { action: 'open', season: 'Crossfire Season 18', payment_link: 'https://paypal.me/cf', review_channel: { id: 'review' }, team_list: list } });
  await registration.openSeason(open);
  assert.equal(sheet.seasons.at(-1).publicSpreadsheetId, '1PublicTeamListSheet000000000000', 'the public tab is made there');
  assert.equal(sheet.seasons.at(-1).spreadsheetId, 'sheet', 'the private tabs stay on the registration sheet');
  assert.match(open.log.edits[0].content, /Public team list: \[open sheet\]\(https:\/\/docs\.google\.com\/spreadsheets\/d\/1PublicTeamListSheet000000000000\/edit\)\n/);
  const panel = channels.panel.sent.at(-1);
  const links = panel.payload.components[0].components.filter((component) => component.style === 5).map((component) => [component.label, component.url]);
  assert.deepEqual(links.at(-1), ['Registered teams', list]);
  // A "Publish to web" link is only a button; the public tab stays on the registration sheet.
  await registration.openSeason(interaction({ user: staff, channel: channels.panel, options: { action: 'open', team_list: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vPublished/pubhtml' } }));
  assert.equal(sheet.seasons.at(-1).publicSpreadsheetId, 'sheet');
  await store.saveRegistrationSettings({ teamListUrl: '' });
});

test('registration: posted before it opens, the Register button turns on at the opening time', async () => {
  let clock = NOW; // Dec 5, 2026, noon ET
  const { registration, channels } = setup({ now: () => clock });
  const opensAt = Date.parse('2026-12-08T00:00:00Z'); // Dec 7, 7 PM ET
  const unix = opensAt / 1000;
  const open = interaction({ user: staff, channel: channels.panel, options: { action: 'open', season: 'Crossfire Season 15', payment_link: 'https://paypal.me/cf', review_channel: { id: 'review' }, opens: '12/7 7pm', closes: '1/15' } });
  await registration.openSeason(open);
  const reply = open.log.edits.at(-1).content;
  assert.ok(reply.startsWith(`🗓️ **Crossfire Season 15** registration opens <t:${unix}:F> (<t:${unix}:R>). The panel is posted here: teams can see it now, and its Register button turns on by itself at that time.`), reply);
  assert.ok(reply.includes(`Opens: <t:${unix}:F> (<t:${unix}:R>) (the Register button is off until then)`));

  const panel = channels.panel.sent.at(-1);
  const button = () => panel.payload.components[0].components[0];
  assert.deepEqual([button().disabled, button().label], [true, 'Opens Dec 7, 2026, 7:00 PM ET']);
  assert.ok(panel.payload.embeds[0].description.includes(`🗓️ Registration opens **<t:${unix}:F> (<t:${unix}:R>)**.`));
  assert.deepEqual(panel.payload.embeds[0].fields.map((field) => field.name), ['Team', 'Starting 5', 'Subs and coach', 'Good to know', 'Registered teams (0) · 💰 paid · ✅ accepted · 🕒 waitlist']);

  // A press that gets through early (an old copy of the message) is told when.
  const early = interaction({ customId: 'reg_start' });
  await registration.handleComponent(early);
  assert.equal(early.log.replies[0].content, `Crossfire Season 15 registration opens <t:${unix}:F> (<t:${unix}:R>).`);
  assert.equal(early.log.modals.length, 0);

  await registration.handleCommand(interaction({ user: staff, member: { staff: true } }));
  const status = interaction({ customId: 'reg_set_list', user: staff, member: { staff: true } });
  await registration.handleComponent(status);
  assert.ok(status.log.replies[0].embeds[0].description.startsWith(`**Crossfire Season 15** · not open yet: opens <t:${unix}:F>`));

  // The once-a-minute check: still off a minute before, on at the time.
  clock = opensAt - 60_000;
  await registration.tick();
  assert.equal(button().disabled, true);
  clock = opensAt;
  await registration.tick();
  assert.deepEqual([button().disabled, button().label], [false, 'Register Your Team']);
  assert.doesNotMatch(panel.payload.embeds[0].description, /opens/);
  const onTime = interaction({ customId: 'reg_start' });
  await registration.handleComponent(onTime);
  assert.equal(onTime.log.modals.length, 1, 'the team form opens');

  // And off again after the close date.
  clock = Date.parse('2027-01-16T05:30:00Z');
  await registration.tick();
  assert.equal(button().disabled, true);
  assert.match(panel.payload.embeds[0].description, /🔒 Crossfire Season 15 registration closed Jan 15, 2027, 11:59 PM ET\./);

  // Staff can open it straight away instead.
  clock = NOW;
  const now = interaction({ user: staff, channel: channels.panel, options: { action: 'open', opens: '12/7 7pm' } });
  await registration.openSeason(now);
  await registration.openSeason(interaction({ user: staff, channel: channels.panel, options: { action: 'open', opens: 'now' } }));
  assert.equal((await store.getRegistrationSettings()).opensAt, null);
  assert.deepEqual([button().disabled, button().label], [false, 'Register Your Team']);
});

test('registration: when sign-ups open, roster changes switch to the season Roster Tracking tab, and stay after a restart', async () => {
  let clock = NOW;
  const world = setup({ now: () => clock });
  const { registration, channels, config } = world;
  const starts = Date.parse('2027-01-21T00:00:00Z'); // Jan 20, 7 PM ET
  await store.saveRegistrationSettings({ season: 'Crossfire Season 9', open: true, panelMessageId: null, opensAt: new Date(starts).toISOString(), spreadsheetId: 'rnr2027', reviewChannelId: 'review', rosterTab: null });

  // Before sign-ups open: the tab from ROSTER_SPREADSHEET_ID / ROSTER_SHEET_NAME.
  await registration.tick();
  assert.deepEqual([config.rosterSpreadsheetId, config.rosterSheetName], ['roster', 'Roster Tracking']);
  assert.equal(channels.review.sent.length, 0);

  // When they open: the season's own tab on the registration sheet, and staff are told.
  clock = starts + 60_000;
  await registration.tick();
  assert.deepEqual([config.rosterSpreadsheetId, config.rosterSheetName], ['rnr2027', 'Crossfire Season 9 Roster Tracking']);
  assert.equal(channels.review.sent.at(-1).payload.content, '📋 **Crossfire Season 9** sign-ups are open. Roster changes now use the "Crossfire Season 9 Roster Tracking" tab (before: "Roster Tracking").');
  assert.deepEqual((await store.getRegistrationSettings()).rosterTab, { spreadsheetId: 'rnr2027', sheetName: 'Crossfire Season 9 Roster Tracking', season: 'Crossfire Season 9', since: new Date(clock).toISOString() });
  await registration.tick();
  assert.equal(channels.review.sent.length, 1, 'once');

  // A restart: the bot starts with ROSTER_SHEET_NAME again, and goes back to the season's tab.
  const restarted = { ...config, rosterSpreadsheetId: 'roster', rosterSheetName: 'Roster Tracking' };
  const again = createRegistration({ client: world.client, config: restarted, faceit: world.faceit, scheduleSheet: world.scheduleSheet, isStaff: () => true, now: () => clock });
  again.start();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual([restarted.rosterSpreadsheetId, restarted.rosterSheetName], ['rnr2027', 'Crossfire Season 9 Roster Tracking']);

  // The next season set up while this one runs: roster changes stay here until its sign-ups open.
  await store.saveRegistrationSettings({ season: 'Crossfire Season 10', opensAt: '2027-06-01T00:00:00.000Z' });
  await registration.tick();
  assert.equal(config.rosterSheetName, 'Crossfire Season 9 Roster Tracking');
  await store.saveRegistrationSettings({ season: null, open: false, opensAt: null, spreadsheetId: null, rosterTab: null });
});

test('registration: staff set it up in three steps, then Post', async () => {
  const { registration, channels } = setup();
  channels.signups = makeChannel('signups');
  await store.saveRegistrationSettings({ season: null, open: false, panelChannelId: null, panelMessageId: null, opensAt: null, closesOn: null, closesAt: null, seasonStartsAt: null, sheetUrl: '', spreadsheetId: null, fee: '', paymentLink: '', cap: null, reviewChannelId: null, rulesUrl: '', vrsUrl: '' });
  const as = (extra) => interaction({ user: staff, member: { id: staff.id, staff: true }, ...extra });
  const ids = (payload) => payload.components.map((row) => row.components.map((component) => component.custom_id));
  const fieldIds = (modal) => modal.components.map((entry) => entry.component.custom_id);
  let shown = null;
  const click = async (extra) => {
    const event = as(extra);
    await registration.handleComponent(event);
    shown = event.log.edits.at(-1) || shown;
    return event;
  };

  // Step 1 pops up straight from /cf registration: the season and its dates.
  const command = as({ channel: channels.review, options: {} });
  await registration.handleCommand(command);
  assert.deepEqual(fieldIds(command.log.modals[0]), ['season', 'opens', 'closes', 'cap']);
  assert.equal(command.log.modals[0].title, 'Step 1 of 3: Season & dates');
  const first = await click({ customId: 'reg_setm_main', modal: true, text: { season: 'Crossfire Season 16', opens: 'whenever', closes: '1/15 6pm', cap: '32' } });
  assert.equal(first.log.deferReply.ephemeral, true, 'the setup message, only for this person');
  assert.equal(shown.embeds[0].title, '📝 Registration setup: step 1 of 3 done');
  assert.match(shown.embeds[0].description, /^✅ 1\. Season & dates {3}➡️ 2\. Payment & links {3}⬜ 3\. Sheets & channels/);
  assert.match(shown.embeds[0].description, /\*\*Live now:\*\* nothing yet/);
  assert.deepEqual(ids(shown), [['reg_set_more', 'reg_set_main']], 'Next, and back to step 1');
  assert.equal(shown.components[0].components[0].label, 'Next: 2. Payment & links');
  assert.match(shown.embeds[0].description, /⚠️ Couldn't read \*\*Sign-ups open at\*\* "whenever"/, 'a mistake shows straight away');
  assert.doesNotMatch(shown.embeds[0].description, /review channel/, "the review channel isn't asked yet");
  // Fixed from the same step.
  await click({ customId: 'reg_setm_main', modal: true, fromMessage: true, text: { season: 'Crossfire Season 16', opens: '12/7 7pm', closes: '1/15 6pm', cap: '32' } });
  assert.doesNotMatch(shown.embeds[0].description, /⚠️ Couldn't/, 'fixed');
  assert.match(shown.embeds[0].description, /Closes: Jan 15, 2027, 6:00 PM ET/);

  // Step 2: payment and links.
  const two = await click({ customId: 'reg_set_more' });
  assert.deepEqual(fieldIds(two.log.modals[0]), ['fee', 'paymentLink', 'rulesUrl', 'vrsUrl', 'vrsDate']);
  assert.equal(two.log.modals[0].title, 'Step 2 of 3: Payment & links');
  await click({ customId: 'reg_setm_more', modal: true, fromMessage: true, text: { fee: '$200 per team', paymentLink: 'https://paypal.me/cf', rulesUrl: '', vrsUrl: '', vrsDate: two.log.modals[0].components[4].component.value || '' } });
  assert.deepEqual(ids(shown), [['reg_set_sheets', 'reg_set_more']]);

  // Step 3: the sheets and both channels, picked in the form.
  const three = await click({ customId: 'reg_set_sheets' });
  assert.deepEqual(fieldIds(three.log.modals[0]), ['sheetUrl', 'teamListUrl', 'rosterUrl', 'panelChannel', 'reviewChannel']);
  assert.deepEqual(three.log.modals[0].components.slice(3).map((entry) => [entry.component.type, entry.component.required]), [[8, true], [8, true]], 'two channel menus');
  assert.deepEqual(three.log.modals[0].components[3].component.default_values, [{ id: 'review', type: 'channel' }], 'the panel defaults to where the command was run');
  const sheetLink = 'https://docs.google.com/spreadsheets/d/1RnR2027RnR2027RnR2027RnR2027xyz/edit';
  await click({ customId: 'reg_setm_sheets', modal: true, fromMessage: true, text: { sheetUrl: sheetLink, teamListUrl: '' }, picked: { panelChannel: 'signups', reviewChannel: 'review' } });
  assert.equal(shown.embeds[0].title, '📝 Registration setup');
  assert.match(shown.embeds[0].description, /^✅ 1\. Season & dates {3}✅ 2\. Payment & links {3}✅ 3\. Sheets & channels/);
  assert.match(shown.embeds[0].description, /Panel: <#signups> · Review: <#review>/);
  assert.ok(shown.embeds[0].description.includes(`Registration: [open sheet](${sheetLink})
`));
  assert.doesNotMatch(shown.embeds[0].description, /⚠️/);
  assert.match(shown.embeds[0].description, /✏️ \*\*Changed here, not live yet:\*\* season, fee, payment link, cap, opening time, closing time, registration sheet, review channel\. Press \*\*Post the panel\*\*/);
  assert.deepEqual(ids(shown), [['reg_set_main', 'reg_set_more', 'reg_set_sheets'], ['reg_set_post', 'reg_set_list', 'reg_set_undo']]);
  assert.equal(channels.signups.sent.length, 0, 'nothing is live before Post');
  // A step reopened is filled in with what's set.
  const again = await click({ customId: 'reg_set_main' });
  assert.deepEqual(again.log.modals[0].components.map((entry) => entry.component.value), ['Crossfire Season 16', '12/7/2026 7:00 PM', '1/15/2027 6:00 PM', '32']);

  // Post: the panel goes up in the picked channel, before its opening time.
  const post = await click({ customId: 'reg_set_post' });
  assert.ok(post.log.edits.at(-1).content.startsWith('🗓️ **Crossfire Season 16** registration opens <t:'), post.log.edits.at(-1).content);
  assert.match(post.log.edits.at(-1).content, /The panel is posted in <#signups>: teams can see it now/);
  const panel = channels.signups.sent[0];
  assert.deepEqual([panel.payload.components[0].components[0].label, panel.payload.components[0].components[0].disabled], ['Opens Dec 7, 2026, 7:00 PM ET', true]);
  assert.match(panel.payload.embeds[0].description, /Entry is \*\*\$200 per team\*\*\..*Spots are limited to \*\*32 teams\*\*/s);
  assert.match(panel.payload.embeds[0].description, /Registration closes \*\*Jan 15, 2027, 6:00 PM ET\*\*/);
  assert.match(shown.embeds[0].description, /\*\*Live now:\*\* Crossfire Season 16 · opens <t:\d+:F>.* · panel in <#signups>/);
  assert.deepEqual(ids(shown)[1], ['reg_set_post', 'reg_set_close', 'reg_set_list', 'reg_set_delete']);
  assert.equal(shown.components[1].components[0].label, 'Update the panel');
  assert.equal((await store.getRegistrationSettings()).spreadsheetId, '1RnR2027RnR2027RnR2027RnR2027xyz', 'the sheet picked is kept');

  // A change, then Update: the same message is edited.
  await click({ customId: 'reg_setm_more', modal: true, fromMessage: true, text: { fee: '$250 per team', paymentLink: 'https://paypal.me/cf', rulesUrl: '', vrsUrl: '', vrsDate: two.log.modals[0].components[4].component.value || '' } });
  assert.match(shown.embeds[0].description, /not live yet:\*\* fee\./);
  assert.ok(ids(shown)[1].includes('reg_set_undo'));
  await click({ customId: 'reg_set_post' });
  assert.equal(channels.signups.sent.length, 1);
  assert.match(panel.payload.embeds[0].description, /\$250 per team/);

  const list = await click({ customId: 'reg_set_list' });
  assert.equal(list.log.replies[0].embeds[0].title, '📝 Registration');

  await click({ customId: 'reg_set_close' });
  assert.match(shown.content, /^🔒 \*\*Crossfire Season 16\*\* registration is closed/);
  assert.equal(panel.payload.components[0].components[0].disabled, true);
  assert.equal(shown.components[1].components[0].label, 'Reopen sign-ups');
  // Reopen: the same message, its button back on (still before the opening time, so it waits for it).
  await click({ customId: 'reg_set_post' });
  assert.equal(channels.signups.sent.length, 1);
  assert.equal((await store.getRegistrationSettings()).open, true);
  assert.equal(shown.components[1].components[0].label, 'Update the panel');
  await click({ customId: 'reg_set_close' });

  // Only staff, and only with a setup open.
  const outsider = interaction({ customId: 'reg_set_post', user: captain });
  await registration.handleComponent(outsider);
  assert.equal(outsider.log.replies[0].content, 'Only staff can set up registration.');
  const stale = interaction({ customId: 'reg_set_post', user: { id: '200000000000000008', username: 'other', bot: false }, member: { staff: true } });
  await registration.handleComponent(stale);
  assert.match(stale.log.updates[0].content, /out of date/);
  await store.saveRegistrationSettings({ opensAt: null });
});
