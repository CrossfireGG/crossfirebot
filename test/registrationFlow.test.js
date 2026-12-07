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
const { writePng } = await import('../src/pngImage.js');

// Logos: a red circle on a see-through square, and what's refused.
const circle = (size, outside) => writePng(size, size, (x, y) => ((x - size / 2) ** 2 + (y - size / 2) ** 2 < (size * 0.45) ** 2 ? [200, 40, 40, 255] : outside));
const GOOD_LOGO = circle(1000, [0, 0, 0, 0]);
const LOGOS = {
  'https://cdn.example/logo.png': GOOD_LOGO,
  'https://cdn.example/small-white.png': circle(500, [255, 255, 255, 255]),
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
  const members = new Map();
  const guild = { id: 'g1', roles: { fetch: async () => roleCache, cache: roleCache }, members: { fetch: async (id) => { if (!members.has(id)) throw new Error('Unknown Member'); return members.get(id); } } };
  const client = {
    channels: { fetch: async (id) => channels[id] || null },
    users: { fetch: async (id) => ({ send: async (payload) => { dms.push({ id, content: payload.content }); } }) },
    guilds: { cache: new Map([['g1', guild]]), fetch: async () => guild }
  };
  const sheet = { rows: [], seasons: [], logos: [], roster: [] };
  const scheduleSheet = {
    mode: 'apps-script',
    setupRegistrationSeason: async (entry) => { sheet.seasons.push(entry); return { ok: true, created: Object.values(entry.tabs), existing: [] }; },
    syncRegistration: async (entry) => { sheet.rows.push(entry); return { ok: true, row: 2 + 12 * (Number(entry.key) - 1) }; },
    saveRegistrationLogo: async (file) => { sheet.logos.push(file); return { ok: true, id: 'LOGO', url: 'https://drive.google.com/file/d/LOGO/view' }; },
    addRosterTeam: async (entry) => { sheet.roster.push(entry); return { ok: true, headerRow: 25, existing: false }; }
  };
  const faceit = {
    getPlayerByNickname: async (nickname) => (nickname === 'ghost' ? null : {
      nickname,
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
    discordGuildId: 'g1'
  };
  // The logo download (Discord's CDN): LOGOS by URL.
  globalThis.fetch = async (url) => {
    const bytes = LOGOS[url] || GOOD_LOGO;
    return { ok: true, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) };
  };
  const registration = createRegistration({ client, config, faceit, scheduleSheet, isStaff: (member) => Boolean(member?.staff), now });
  return { registration, channels, dms, sheet, members, role };
}

const captain = { id: '200000000000000001', username: 'alphacap', bot: false };
const staff = { id: '200000000000000009', username: 'admin', bot: false };

function interaction({ customId = null, user = captain, values = null, text = {}, users = {}, files = {}, checks = {}, options = {}, channel = null, modal = false, member = null, fromMessage = false }) {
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
      getCheckboxGroup: (id) => checks[id] || []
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

// Adds a player. hltv is the "HLTV link or date of birth" box.
async function addPlayer(registration, slot, n, { nickname = `p${n}`, user = playerUser(n), by = captain, hltv = `https://www.hltv.org/player/${n}/${nickname}` } = {}) {
  const open = interaction({ customId: 'reg_slot', values: [String(slot)], user: by });
  await registration.handleComponent(open);
  assert.equal(open.log.modals.length, 1, 'the player form opens');
  const submit = interaction({ customId: `reg_player:${slot}`, modal: true, user: by, text: { faceit: `https://www.faceit.com/en/players/${nickname}`, fullName: `Player ${n}`, hltv, twitter: '' }, users: { discordUser: [user] } });
  await registration.handleComponent(submit);
  return { open, submit, shown: lastShown(submit) };
}

test('registration: open, fill in the form, submit, accept, mark paid', async () => {
  const { registration, channels, dms, sheet, members, role } = setup();

  // Staff open registration in the panel channel.
  const open = interaction({ user: staff, channel: channels.panel, options: { action: 'open', season: 'Crossfire Season 8', fee: '$200 per team + $8 PayPal fee', payment_link: 'https://paypal.me/crossfire', closes: '1/15', cap: 48, review_channel: { id: 'review' } } });
  await registration.handleCommand(open);
  assert.match(open.log.edits[0].content, /Crossfire Season 8\*\* registration is open/);
  // The season's three tabs are made on the registration sheet, copied from Roster Tracking.
  assert.deepEqual(sheet.seasons[0].tabs, { registrations: 'Crossfire Season 8 Registrations', public: 'Crossfire Season 8 Registrations (Public)', roster: 'Crossfire Season 8 Roster Tracking' });
  assert.deepEqual([sheet.seasons[0].spreadsheetId, sheet.seasons[0].templateSpreadsheetId, sheet.seasons[0].templateSheetName], ['sheet', 'roster', 'Roster Tracking']);
  assert.equal(sheet.seasons[0].blank.registrations.length, 11, 'labels for the first block');
  assert.match(open.log.edits[0].content, /📄 Made "Crossfire Season 8 Registrations", "Crossfire Season 8 Registrations \(Public\)", "Crossfire Season 8 Roster Tracking" on the registration sheet\./);
  const panel = channels.panel.sent[0];
  assert.equal(panel.payload.embeds[0].title, 'Crossfire Season 8 Registration');
  assert.ok(panel.payload.embeds[0].description.startsWith('Captains: click the button below and fill out the form. Entry is **$200 per team + $8 PayPal fee**.'));
  assert.deepEqual(panel.payload.embeds[0].fields.map((field) => field.name), ['Team', 'Starting 5', 'Subs and coach', 'Good to know']);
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
  assert.deepEqual(buttonIds(form), ['reg_slot', 'reg_team', 'reg_review', 'reg_discard']);
  // Pressing Register again now shows the form, and the team details can be edited from it.
  const back = interaction({ customId: 'reg_start' });
  await registration.handleComponent(back);
  assert.equal(back.log.replies[0].ephemeral, true);
  assert.deepEqual(buttonIds(back.log.replies[0]), ['reg_slot', 'reg_team', 'reg_review', 'reg_discard']);
  const teamForm = interaction({ customId: 'reg_team' });
  await registration.handleComponent(teamForm);
  assert.equal(teamForm.log.modals[0].custom_id, 'reg_team_submit');
  assert.equal(teamForm.log.modals[0].title, 'Team details');
  assert.equal(teamForm.log.modals[0].components[4].component.required, false, 'the logo is already in');
  assert.equal(sheet.logos[0].fileName, 'Crossfire Season 8 - Alpha.png');
  assert.equal(sheet.logos[0].base64, GOOD_LOGO.toString('base64'));
  assert.equal(sheet.logos[0].mimeType, 'image/png');

  // Five starters, each filled in from FACEIT.
  for (let n = 1; n <= 5; n += 1) {
    const { shown } = await addPlayer(registration, n - 1, n);
    assert.match(shown.content, new RegExp(`Starter ${n}:\\*\\* p${n} \\(Player ${n}\\)`));
  }
  // The same Discord account twice is refused.
  const twice = await addPlayer(registration, 5, 6, { user: playerUser(1) });
  assert.match(twice.shown.content, /can only be on one roster/);
  assert.deepEqual(buttonIds(twice.shown), ['reg_edit:5', 'reg_back']);
  // A sub with no Steam account on FACEIT types their SteamID64 on page 2.
  const sub = await addPlayer(registration, 5, 6, { nickname: 'nosteam' });
  assert.match(sub.shown.content, /no Steam account linked/);
  const pageTwo = interaction({ customId: 'reg_p2:5' });
  await registration.handleComponent(pageTwo);
  assert.deepEqual(pageTwo.log.modals[0].components.map((entry) => entry.component.custom_id), ['steamId']);
  const typed = interaction({ customId: 'reg_player2:5', modal: true, text: { steamId: '76561198000000066' } });
  await registration.handleComponent(typed);
  assert.match(lastShown(typed).content, /Sub 1:\*\* nosteam/);
  assert.equal(lastShown(typed).embeds[0].color, 0x2ecc71, 'complete');

  // Review & submit: emails, captain, the two boxes.
  const review = interaction({ customId: 'reg_review' });
  await registration.handleComponent(review);
  const finalModal = review.log.modals[0];
  assert.deepEqual(finalModal.components.map((entry) => entry.component.custom_id), ['contactEmail', 'paypalEmail', 'captain', 'agree']);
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
  assert.equal(sheet.rows.at(-1).rows[1][11], 'Dec 5, 2026, 12:00 PM ET', 'and in the Applied column');
  assert.deepEqual(sheet.rows.at(-1).publicBlocks.map((block) => block[1][1]), ['Alpha']);
  const card = channels.review.sent[0];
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
  assert.equal(sheet.rows.at(-1).rows[1][10], 'Accepted');
  assert.match(sheet.rows.at(-1).logLine, / · #1 Alpha · Accepted · by /);

  // Mark paid: onto the roster tab, captain role, panel count.
  members.set(captain.id, { id: captain.id, roles: { cache: new Set(), add: async (given) => { members.get(captain.id).roles.cache.add(given.id); } } });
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
  assert.deepEqual(buttonIds(paid.log.edits[0]), [], 'nothing left to press');
  assert.match(paid.log.edits[0].embeds[0].description, /On the roster tab \(row 25\)/);
  assert.doesNotMatch(paid.log.edits[0].embeds[0].description, /PayPal note/, 'paid: nothing to look for');
  assert.equal(panel.payload.embeds[0].footer.text, 'Teams paid: 1/48');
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
  const status = interaction({ user: staff, options: { action: 'status' } });
  await registration.handleCommand(status);
  assert.match(status.log.edits[0].embeds[0].description, /Paid \(1\)\*\*\n#1 Alpha/);
  const close = interaction({ user: staff, options: { action: 'close' } });
  await registration.handleCommand(close);
  assert.equal(panel.payload.components[0].components[0].disabled, true);
  const late = interaction({ customId: 'reg_start', user: { id: '200000000000000003', username: 'late', bot: false } });
  await registration.handleComponent(late);
  assert.match(late.log.replies[0].content, /registration is closed/);
});

test('registration: decline with a reason, withdraw, and move back to the waitlist', async () => {
  const { registration, channels, dms } = setup();
  await registration.handleCommand(interaction({ user: staff, channel: channels.panel, options: { action: 'open', season: 'Crossfire Season 9', payment_link: 'https://paypal.me/cf', review_channel: { id: 'review' } } }));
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
  await registration.handleCommand(interaction({ user: staff, channel: channels.panel, options: { action: 'open', season: 'Crossfire Season 10', payment_link: 'https://paypal.me/cf', review_channel: { id: 'review' } } }));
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

test('registration: Rules and VRS links are buttons, and FACEIT details can be checked and fixed', async () => {
  const { registration, channels } = setup();
  await registration.handleCommand(interaction({ user: staff, channel: channels.panel, options: { action: 'open', season: 'Crossfire Season 11', payment_link: 'https://paypal.me/cf', review_channel: { id: 'review' }, rules: 'https://crossfire.example/rules', vrs_standings: 'https://vrs.example/standings' } }));
  const panel = channels.panel.sent.at(-1);
  const links = (payload) => payload.components.flatMap((row) => row.components).filter((component) => component.style === 5).map((component) => [component.label, component.url]);
  assert.deepEqual(links(panel.payload), [['Rules', 'https://crossfire.example/rules'], ['VRS standings', 'https://vrs.example/standings']]);
  assert.match(panel.payload.embeds[0].description, /\*\*Rules:\*\* https:\/\/crossfire\.example\/rules/);

  const cap = { id: '200000000000000031', username: 'epsiloncap', bot: false };
  await registration.handleComponent(interaction({ customId: 'reg_start', user: cap }));
  const team = interaction({
    customId: 'reg_team_new', modal: true, user: cap,
    text: { teamName: 'Epsilon', teamFaceit: `https://www.faceit.com/en/teams/${TEAM_ID}`, teamTwitter: '', vrs: 'N/A' },
    files: { logo: [{ id: 'f1', url: 'https://cdn.example/logo.png', contentType: 'image/png', size: 4 }] }
  });
  await registration.handleComponent(team);
  assert.deepEqual(links(lastShown(team)), [['Rules', 'https://crossfire.example/rules'], ['VRS standings', 'https://vrs.example/standings']], 'the form has them too');

  // What FACEIT filled in is shown on the form.
  const { shown } = await addPlayer(registration, 0, 31, { by: cap });
  assert.match(shown.content, /From FACEIT: IGN \*\*p31\*\* · \*\*United States\*\* · SteamID64 `76561198000000031`/);
  assert.match(shown.embeds[0].description, /\*\*Starter 1\*\* · p31 \(Player 31\) · <@3000000000000000031> · United States · SteamID64 76561198000000031/);
  const check = shown.components.flatMap((row) => row.components).find((component) => component.custom_id === 'reg_check');
  assert.deepEqual(check.options.map((option) => [option.label, option.description]), [['Starter 1 · p31', 'United States · SteamID64 76561198000000031']]);

  // Check or fix: all three details, filled in, to change.
  const open = interaction({ customId: 'reg_check', values: ['0'], user: cap });
  await registration.handleComponent(open);
  const modal = open.log.modals[0];
  assert.equal(modal.custom_id, 'reg_player2:0');
  assert.equal(modal.title, 'Starter 1: check their details');
  assert.deepEqual(modal.components.map((entry) => [entry.component.custom_id, entry.component.value]), [['alias', 'p31'], ['nationality', 'United States'], ['steamId', '76561198000000031']]);
  const fixed = interaction({ customId: 'reg_player2:0', modal: true, user: cap, text: { alias: 'p31', nationality: 'Canada', steamId: '76561198000000031' } });
  await registration.handleComponent(fixed);
  assert.match(lastShown(fixed).content, /Starter 1:\*\* p31 \(Player 31\) · saved: IGN \*\*p31\*\* · \*\*Canada\*\*/);
  const saved = (await store.getRegistrationDraft(cap.id)).players[0];
  assert.deepEqual([saved.nationality, saved.fromFaceit, saved.discordId, saved.fullName], ['Canada', false, '3000000000000000031', 'Player 31']);

  // A SteamID64 that's already on the roster is refused, and nothing changes.
  await addPlayer(registration, 1, 32, { by: cap });
  await registration.handleComponent(interaction({ customId: 'reg_check', values: ['1'], user: cap }));
  const clash = interaction({ customId: 'reg_player2:1', modal: true, user: cap, text: { alias: 'p32', nationality: 'United States', steamId: '76561198000000031' } });
  await registration.handleComponent(clash);
  assert.match(lastShown(clash).content, /can only be on one roster/);
  assert.equal((await store.getRegistrationDraft(cap.id)).players[1].steamId, '76561198000000032');
});

test('registration: the logo must be a PNG, 1000 × 1000, with a transparent background', async () => {
  const { registration, channels, sheet } = setup();
  await registration.handleCommand(interaction({ user: staff, channel: channels.panel, options: { action: 'open', season: 'Crossfire Season 13', payment_link: 'https://paypal.me/cf', review_channel: { id: 'review' } } }));
  const panel = channels.panel.sent.at(-1);
  assert.match(panel.payload.embeds[0].fields[0].value, /logo \(PNG, 1000 × 1000 pixels, transparent background\)/);
  const cap = { id: '200000000000000041', username: 'zetacap', bot: false };
  const start = interaction({ customId: 'reg_start', user: cap });
  await registration.handleComponent(start);
  assert.equal(start.log.modals[0].components[4].description, 'PNG, 1000 × 1000 pixels, transparent background.');
  const text = { teamName: 'Zeta', teamFaceit: `https://www.faceit.com/en/teams/${TEAM_ID}`, teamTwitter: '', vrs: 'N/A' };
  const upload = async (file, customId = 'reg_team_submit') => {
    const event = interaction({ customId, modal: true, user: cap, text, files: { logo: [{ id: 'f1', size: 1000, contentType: 'image/png', ...file }] } });
    await registration.handleComponent(event);
    return lastShown(event);
  };
  const before = sheet.logos.length;

  // Too small, and a white background: both said at once, nothing saved.
  let shown = await upload({ url: 'https://cdn.example/small-white.png', name: 'logo.png' }, 'reg_team_new');
  assert.match(shown.content, /⚠️ The logo is 500 × 500 pixels\. It must be exactly 1000 × 1000\.\n⚠️ The logo's background isn't transparent: its corners are filled in\./);
  assert.match(shown.content, /Fix the logo and upload it again in \*\*Team details\*\*\./);
  assert.match(shown.embeds[0].description, /Logo: not uploaded yet[\s\S]*Still needed:\*\* team logo/);
  assert.equal(sheet.logos.length, before);
  // The right size, but not transparent.
  shown = await upload({ url: 'https://cdn.example/white.png', name: 'logo.png' });
  assert.match(shown.content, /background isn't transparent/);
  assert.doesNotMatch(shown.content, /pixels/);
  // A JPEG is refused before it's downloaded; a broken file is caught.
  shown = await upload({ url: 'https://cdn.example/logo.jpg', name: 'logo.jpg', contentType: 'image/jpeg' });
  assert.match(shown.content, /The logo must be a PNG file \(PNG, 1000 × 1000 pixels, transparent background\)\./);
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
  assert.equal(edit.log.modals[0].components[4].description, 'Already uploaded. To replace it: PNG, 1000 × 1000 pixels, transparent background.');
});

test('registration: one box takes the HLTV link, or the date of birth when there is no HLTV', async () => {
  const { registration, channels } = setup();
  await registration.handleCommand(interaction({ user: staff, channel: channels.panel, options: { action: 'open', season: 'Crossfire Season 14', payment_link: 'https://paypal.me/cf', review_channel: { id: 'review' } } }));
  const cap = { id: '200000000000000051', username: 'etacap', bot: false };
  await registration.handleComponent(interaction({ customId: 'reg_start', user: cap }));
  await registration.handleComponent(interaction({ customId: 'reg_team_new', modal: true, user: cap, text: { teamName: 'Eta', teamFaceit: `https://www.faceit.com/en/teams/${TEAM_ID}`, teamTwitter: '', vrs: 'N/A' }, files: { logo: [{ id: 'f1', url: 'https://cdn.example/logo.png', contentType: 'image/png', size: 4 }] } }));
  const open = interaction({ customId: 'reg_slot', values: ['0'], user: cap });
  await registration.handleComponent(open);
  const box = open.log.modals[0].components[3];
  assert.equal(open.log.modals[0].components.length, 5, 'still five questions');
  assert.deepEqual([box.label, box.description, box.component.placeholder, box.component.required], ['HLTV link or date of birth', 'No HLTV profile? Type their date of birth instead (MM/DD/YYYY).', 'https://www.hltv.org/player/… or 03/14/2007', true]);

  // A date of birth: saved straight away, no second step.
  const added = await addPlayer(registration, 0, 51, { by: cap, hltv: 'March 4, 2007' });
  assert.equal(added.submit.log.modals.length, 0);
  assert.match(added.shown.content, /^✅ \*\*Starter 1:\*\* p51 \(Player 51\) · no HLTV, born \*\*03\/04\/2007\*\*\n/);
  assert.match(added.shown.embeds[0].description, /\*\*Starter 1\*\* · p51 [^\n]* · no HLTV, born 03\/04\/2007/);
  let saved = (await store.getRegistrationDraft(cap.id)).players[0];
  assert.deepEqual([saved.hltv, saved.dob, saved.fromFaceit], ['', '2007-03-04', true]);
  // Editing the player shows it in the box.
  const edit = interaction({ customId: 'reg_slot', values: ['0'], user: cap });
  await registration.handleComponent(edit);
  assert.equal(edit.log.modals[0].components[3].component.value, '03/04/2007');
  // Check or fix keeps it.
  await registration.handleComponent(interaction({ customId: 'reg_check', values: ['0'], user: cap }));
  const checked = interaction({ customId: 'reg_player2:0', modal: true, user: cap, text: { alias: 'p51', nationality: 'Canada', steamId: '76561198000000051' } });
  await registration.handleComponent(checked);
  assert.match(lastShown(checked).content, /saved: IGN \*\*p51\*\* · \*\*Canada\*\* · SteamID64 `76561198000000051` · no HLTV, born \*\*03\/04\/2007\*\*/);
  assert.equal((await store.getRegistrationDraft(cap.id)).players[0].dob, '2007-03-04');

  // Not a date, "N/A", or an impossible date: said straight away, with the form to fix it.
  for (const [typed, said] of [
    ['N/A', /• HLTV link or date of birth is missing\. Paste their HLTV profile link, or type their date of birth \(MM\/DD\/YYYY\) if they have no HLTV\./],
    ['s1mple', /• `s1mple` isn't an HLTV link or a date of birth\./],
    ['14/14/2007', /• Date of birth `14\/14\/2007` isn't a real date/]
  ]) {
    const wrong = await addPlayer(registration, 1, 52, { by: cap, hltv: typed });
    assert.match(wrong.shown.content, said, typed);
    assert.deepEqual(buttonIds(wrong.shown), ['reg_edit:1', 'reg_back'], typed);
    const again = interaction({ customId: 'reg_edit:1', user: cap });
    await registration.handleComponent(again);
    assert.equal(again.log.modals[0].components[3].component.value, typed, 'what they typed, to fix');
  }
  // An HLTV link: no date of birth; switching a player to a link drops it.
  const other = await addPlayer(registration, 1, 52, { by: cap });
  assert.match(other.shown.content, /^✅ \*\*Starter 2:\*\* p52 \(Player 52\)\n/);
  await addPlayer(registration, 0, 51, { by: cap });
  saved = (await store.getRegistrationDraft(cap.id)).players[0];
  assert.deepEqual([saved.hltv, saved.dob], ['https://www.hltv.org/player/51/p51', '']);
  // Check or fix is only the FACEIT details.
  const check = interaction({ customId: 'reg_check', values: ['0'], user: cap });
  await registration.handleComponent(check);
  assert.deepEqual(check.log.modals[0].components.map((entry) => entry.component.custom_id), ['alias', 'nationality', 'steamId']);
});

test('registration: the rules link starts as CROSSFIRE_RULES_URL', async () => {
  const { registration, channels } = setup();
  const created = createRegistration({ client: { channels: { fetch: async (id) => channels[id] || null } }, config: { rulesUrl: 'https://crossfire.example/default-rules' }, scheduleSheet: { mode: 'log-only' }, isStaff: () => true, now: () => NOW });
  await store.saveRegistrationSettings({ rulesUrl: undefined }); // as if no season was ever opened
  await created.handleCommand(interaction({ user: staff, channel: channels.panel, options: { action: 'open', season: 'Crossfire Season 12', review_channel: { id: 'review' } } }));
  assert.equal((await store.getRegistrationSettings()).rulesUrl, 'https://crossfire.example/default-rules');
  await registration.handleCommand(interaction({ user: staff, channel: channels.panel, options: { action: 'open', rules: 'none' } }));
  await created.handleCommand(interaction({ user: staff, channel: channels.panel, options: { action: 'open' } }));
  assert.equal((await store.getRegistrationSettings()).rulesUrl, '', 'cleared stays cleared');
});

test('registration: posted before it opens, the Register button turns on at the opening time', async () => {
  let clock = NOW; // Dec 5, 2026, noon ET
  const { registration, channels } = setup({ now: () => clock });
  const opensAt = Date.parse('2026-12-08T00:00:00Z'); // Dec 7, 7 PM ET
  const unix = opensAt / 1000;
  const open = interaction({ user: staff, channel: channels.panel, options: { action: 'open', season: 'Crossfire Season 15', payment_link: 'https://paypal.me/cf', review_channel: { id: 'review' }, opens: '12/7 7pm', closes: '1/15' } });
  await registration.handleCommand(open);
  const reply = open.log.edits.at(-1).content;
  assert.ok(reply.startsWith(`🗓️ **Crossfire Season 15** registration opens <t:${unix}:F> (<t:${unix}:R>). The panel is posted here: teams can see it now, and its Register button turns on by itself at that time.`), reply);
  assert.ok(reply.includes(`**Opens:** <t:${unix}:F> (<t:${unix}:R>); the Register button is off until then`));

  const panel = channels.panel.sent.at(-1);
  const button = () => panel.payload.components[0].components[0];
  assert.deepEqual([button().disabled, button().label], [true, 'Opens Dec 7, 2026, 7:00 PM ET']);
  assert.ok(panel.payload.embeds[0].description.includes(`🗓️ Registration opens **<t:${unix}:F> (<t:${unix}:R>)**.`));
  assert.deepEqual(panel.payload.embeds[0].fields.map((field) => field.name), ['Team', 'Starting 5', 'Subs and coach', 'Good to know']);

  // A press that gets through early (an old copy of the message) is told when.
  const early = interaction({ customId: 'reg_start' });
  await registration.handleComponent(early);
  assert.equal(early.log.replies[0].content, `Crossfire Season 15 registration opens <t:${unix}:F> (<t:${unix}:R>).`);
  assert.equal(early.log.modals.length, 0);

  const status = interaction({ user: staff, options: { action: 'status' } });
  await registration.handleCommand(status);
  assert.ok(status.log.edits[0].embeds[0].description.startsWith(`**Crossfire Season 15** · not open yet: opens <t:${unix}:F>`));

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
  assert.match(panel.payload.embeds[0].description, /🔒 Crossfire Season 15 registration closed on January 15, 2027\./);

  // Staff can open it straight away instead.
  clock = NOW;
  const now = interaction({ user: staff, channel: channels.panel, options: { action: 'open', opens: '12/7 7pm' } });
  await registration.handleCommand(now);
  await registration.handleCommand(interaction({ user: staff, channel: channels.panel, options: { action: 'open', opens: 'now' } }));
  assert.equal((await store.getRegistrationSettings()).opensAt, null);
  assert.deepEqual([button().disabled, button().label], [false, 'Register Your Team']);
});

test('registration: staff set it up with one form, the channel menus, then Post', async () => {
  const { registration, channels } = setup();
  channels.signups = makeChannel('signups');
  await store.saveRegistrationSettings({ season: null, open: false, panelChannelId: null, panelMessageId: null, opensAt: null, closesOn: null, fee: '', paymentLink: '', cap: null, reviewChannelId: null, rulesUrl: '', vrsUrl: '' });
  const as = (extra) => interaction({ user: staff, member: { id: staff.id, staff: true }, ...extra });
  const ids = (payload) => payload.components.map((row) => row.components.map((component) => component.custom_id));
  let shown = null;
  const click = async (extra) => {
    const event = as(extra);
    await registration.handleComponent(event);
    shown = event.log.edits.at(-1) || shown;
    return event;
  };

  // /cf registration with nothing after it pops up one form: what changes each season.
  const command = as({ channel: channels.review, options: {} });
  await registration.handleCommand(command);
  assert.deepEqual(command.log.modals[0].components.map((entry) => entry.component.custom_id), ['season', 'fee', 'paymentLink', 'opens', 'closes']);
  assert.equal(command.log.modals[0].title, 'Registration setup');
  const first = await click({ customId: 'reg_setm_main', modal: true, text: { season: 'Crossfire Season 16', fee: '$200 per team', paymentLink: 'https://paypal.me/cf', opens: 'whenever', closes: '1/15' } });
  assert.equal(first.log.deferReply.ephemeral, true, 'the setup panel, only for this person');
  assert.equal(shown.embeds[0].title, '📝 Registration setup');
  assert.match(shown.embeds[0].description, /\*\*Live now:\*\* nothing yet/);
  assert.deepEqual(ids(shown), [['reg_set_where'], ['reg_set_review'], ['reg_set_main', 'reg_set_more'], ['reg_set_post', 'reg_set_list', 'reg_set_undo']]);
  assert.equal(shown.components[0].components[0].type, 8, 'a channel menu');
  assert.match(shown.embeds[0].description, /⚠️ Couldn't read \*\*Sign-ups open at\*\* "whenever"/);
  assert.match(shown.embeds[0].description, /⚠️ Give the review channel \(the second menu\)/);
  assert.equal(shown.components[3].components[0].disabled, true, "Post stays off while something's wrong");

  // The menus pick the channels.
  await click({ customId: 'reg_set_where', values: ['signups'] });
  await click({ customId: 'reg_set_review', values: ['review'] });
  assert.match(shown.embeds[0].description, /\*\*Panel channel:\*\* <#signups>/);
  assert.match(shown.embeds[0].description, /\*\*Review channel:\*\* <#review>/);
  assert.deepEqual(shown.components[0].components[0].default_values, [{ id: 'signups', type: 'channel' }]);

  // The form again from the panel, filled in with what's set; and More options.
  const again = await click({ customId: 'reg_set_main' });
  assert.deepEqual(again.log.modals[0].components.map((entry) => entry.component.value), ['Crossfire Season 16', '$200 per team', 'https://paypal.me/cf', undefined, '1/15/2027']);
  await click({ customId: 'reg_setm_main', modal: true, fromMessage: true, text: { season: 'Crossfire Season 16', fee: '$200 per team', paymentLink: 'https://paypal.me/cf', opens: '12/7 7pm', closes: '1/15/2027' } });
  const more = await click({ customId: 'reg_set_more' });
  assert.deepEqual(more.log.modals[0].components.map((entry) => entry.component.custom_id), ['cap', 'rulesUrl', 'vrsUrl']);
  await click({ customId: 'reg_setm_more', modal: true, fromMessage: true, text: { cap: '32', rulesUrl: '', vrsUrl: '' } });
  assert.doesNotMatch(shown.embeds[0].description, /⚠️/);
  assert.match(shown.embeds[0].description, /✏️ \*\*Changed here, not live yet:\*\* season, fee, payment link, cap, opening time, close date, review channel\. Press \*\*Post the panel\*\*/);
  assert.equal(channels.signups.sent.length, 0, 'nothing is live before Post');

  // Post: the panel goes up in the picked channel, before its opening time.
  const post = await click({ customId: 'reg_set_post' });
  assert.ok(post.log.edits.at(-1).content.startsWith('🗓️ **Crossfire Season 16** registration opens <t:'), post.log.edits.at(-1).content);
  assert.match(post.log.edits.at(-1).content, /The panel is posted in <#signups>: teams can see it now/);
  const panel = channels.signups.sent[0];
  assert.deepEqual([panel.payload.components[0].components[0].label, panel.payload.components[0].components[0].disabled], ['Opens Dec 7, 2026, 7:00 PM ET', true]);
  assert.match(panel.payload.embeds[0].description, /Entry is \*\*\$200 per team\*\*\..*Spots are limited to \*\*32 teams\*\*/s);
  assert.match(shown.embeds[0].description, /\*\*Live now:\*\* Crossfire Season 16 · opens <t:\d+:F>.* · panel in <#signups>/);
  assert.deepEqual(ids(shown)[3], ['reg_set_post', 'reg_set_close', 'reg_set_list']);
  assert.equal(shown.components[3].components[0].label, 'Update the panel');

  // A change, then Update: the same message is edited.
  await click({ customId: 'reg_setm_main', modal: true, fromMessage: true, text: { season: 'Crossfire Season 16', fee: '$250 per team', paymentLink: 'https://paypal.me/cf', opens: '12/7/2026 7:00 PM', closes: '1/15/2027' } });
  assert.match(shown.embeds[0].description, /not live yet:\*\* fee\./);
  assert.ok(ids(shown)[3].includes('reg_set_undo'));
  await click({ customId: 'reg_set_post' });
  assert.equal(channels.signups.sent.length, 1);
  assert.match(panel.payload.embeds[0].description, /\$250 per team/);

  const list = await click({ customId: 'reg_set_list' });
  assert.equal(list.log.replies[0].embeds[0].title, '📝 Registration');

  await click({ customId: 'reg_set_close' });
  assert.match(shown.content, /^🔒 \*\*Crossfire Season 16\*\* registration is closed/);
  assert.equal(panel.payload.components[0].components[0].disabled, true);
  assert.equal(shown.components[3].components[0].label, 'Post the panel');

  // Only staff, and only with a setup open.
  const outsider = interaction({ customId: 'reg_set_post', user: captain });
  await registration.handleComponent(outsider);
  assert.equal(outsider.log.replies[0].content, 'Only staff can set up registration.');
  const stale = interaction({ customId: 'reg_set_post', user: { id: '200000000000000008', username: 'other', bot: false }, member: { staff: true } });
  await registration.handleComponent(stale);
  assert.match(stale.log.updates[0].content, /out of date/);
  await store.saveRegistrationSettings({ opensAt: null });
});
