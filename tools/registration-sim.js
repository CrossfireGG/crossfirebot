// Local registration simulator: open registration, sign teams up, review them and mark them paid
// in the browser, with no Discord, no FACEIT and no Google Sheet.
//   node tools/registration-sim.js        then open http://localhost:3213
// It runs the bot's real registration code (src/registrationBot.js, src/registration.js,
// src/store.js) against a pretend Discord server, and the real sheet script
// (docs/schedule-log-apps-script.gs) against a pretend copy of the Player Tracking spreadsheet and
// Drive, through the same AppsScriptScheduleSheet the live bot posts with. The messages, forms, DMs,
// sheet cells and logos are what the bot and the script would make, so a change to either shows up
// here once the simulator is restarted. Discord's rules are checked as well: a message or form
// Discord would refuse, or a click the bot answers twice or not at all, is listed as a problem.
// Nothing is posted to Discord, nothing is written to the real sheet or Drive, and the bot's real
// data file is never touched.

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.REGISTRATION_SIM_PORT || 3213);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = process.env.REGISTRATION_SIM_DIR || path.join(os.tmpdir(), 'crossfire-registration-sim');
fs.mkdirSync(DIR, { recursive: true });
// The simulator's own data file. Set before src/store.js is loaded.
const DATA_PATH = path.join(DIR, 'bot-data.json');
process.env.BOT_DATA_PATH = DATA_PATH;

// The simulator's clock: "+1 day" moves Date.now forward for the registration code (close dates).
let clockOffset = 0;
const realNow = Date.now.bind(Date);
Date.now = () => realNow() + clockOffset;

const { Collection, ModalSubmitFields, ModalSubmitInteraction } = await import('discord.js');
const store = await import('../src/store.js');
const { createRegistration } = await import('../src/registrationBot.js');
const { AppsScriptScheduleSheet, LogOnlyScheduleSheet } = await import('../src/scheduleSheet.js');
const { countryName } = await import('../src/countries.js');
const { displayValue, exception, fakeSpreadsheetApp, makeBook } = await import('./fakeSpreadsheet.js');

// ---------- the pretend server ----------

const GUILD_ID = '900000000000000001';
const CHANNELS = [
  { key: 'register', id: '910000000000000001', name: 'register' },
  { key: 'review', id: '910000000000000002', name: 'registrations-review' },
  { key: 'staff', id: '910000000000000003', name: 'staff-chat' }
];
const CAPTAIN_ROLE = { id: '920000000000000001', name: 'Team Captain' };
const SHEET_ID = 'sim-player-tracking';
const RNR_ID = 'simSeason8RnRRegistrationSheet01';
// The public team list: its own spreadsheet, anyone can view it (staff link it with team_list).
const PUBLIC_ID = 'simPublicTeamList2027abcdef';
const PUBLIC_URL = `https://docs.google.com/spreadsheets/d/${PUBLIC_ID}/edit`;
const LOGO_FOLDER = 'Crossfire Registration Logos';

// Pretend FACEIT players. country: FACEIT's two-letter code; steam: false = no Steam account
// linked on FACEIT. fullName and hltv are what a captain would type.
const PLAYERS = {
  alexcap: { fullName: 'Alex Rivera', country: 'us', hltv: 'https://www.hltv.org/player/20001/alexcap' },
  zyro: { fullName: 'Zyro Martins', country: 'br', hltv: 'https://www.hltv.org/player/20002/zyro', twitter: '@zyro_cs' },
  kestrel: { fullName: 'Kes Lindqvist', country: 'se' },
  nyx: { fullName: 'Nia Okafor', country: 'gb' },
  brickwall: { fullName: 'Ben Walsh', country: 'ca' },
  vandal: { fullName: 'Victor Anders', country: 'dk' },
  mako: { fullName: 'Marco Kovac', country: 'hr' },
  sage: { fullName: 'Sam Greene', country: 'us' },
  blakecap: { fullName: 'Blake Turner', country: 'us' },
  tempo: { fullName: 'Tomas Peralta', country: 'ar' },
  solace: { fullName: 'Sol Nakamura', country: 'jp' },
  drift: { fullName: 'Dmitri Fedorov', country: 'fi', steam: false },
  onyx: { fullName: 'Owen Hart', country: '' },
  ripley: { fullName: 'Rae Ripley', country: 'au' },
  quill: { fullName: 'Quinn Adler', country: 'de' },
  atlas: { fullName: 'Andre Laurent', country: 'fr' }
};
const NICKNAMES = Object.keys(PLAYERS);
const steamIdOf = (nickname) => `765611980${String(10000000 + NICKNAMES.indexOf(nickname) * 1234567).slice(-8)}`;
// The two teams on FACEIT, and who is on each FACEIT team (mako isn't yet, to show the staff note).
const TEAMS = {
  alpha: { name: 'Alpha Wolves', id: 'a1fa0000-0000-4000-8000-000000000001', twitter: '@alphawolvesgg', roster: ['alexcap', 'zyro', 'kestrel', 'nyx', 'brickwall', 'vandal', 'mako', 'sage'], onFaceit: ['alexcap', 'zyro', 'kestrel', 'nyx', 'brickwall', 'vandal'] },
  bravo: { name: 'Bravo Six', id: 'b2a40000-0000-4000-8000-000000000002', twitter: '', roster: ['blakecap', 'tempo', 'solace', 'drift', 'onyx', 'ripley', 'quill', 'atlas'], onFaceit: ['blakecap', 'tempo', 'solace', 'drift', 'onyx', 'ripley', 'quill'] }
};
const teamUrl = (team) => `https://www.faceit.com/en/teams/${team.id}`;

// The people you can click as, then everyone else in the server (the players and the bot).
const PEOPLE = [
  { key: 'morgan', id: '100000000000000003', username: 'morgan.staff', name: 'Morgan', note: 'staff (Tournament Operations)', staff: true, team: 'alpha' },
  { key: 'alex', id: '100000000000000001', username: 'alexcap', name: 'Alex', note: 'captain of Alpha Wolves', team: 'alpha' },
  { key: 'blake', id: '100000000000000002', username: 'blakecap', name: 'Blake', note: 'captain of Bravo Six', team: 'bravo' }
];
const BOT = { id: '100000000000000099', username: 'CROSSFIRE Bot', name: 'CROSSFIRE Bot', bot: true };
const members = new Map();
for (const person of PEOPLE) members.set(person.id, { ...person, roles: new Set() });
NICKNAMES.filter((nickname) => !PEOPLE.some((person) => person.username === nickname)).forEach((nickname, index) => {
  const id = `2000000000000000${String(index + 10).padStart(2, '0')}`;
  members.set(id, { id, username: nickname, name: nickname[0].toUpperCase() + nickname.slice(1), roles: new Set() });
});
members.set(BOT.id, { ...BOT, roles: new Set() });
const memberByUsername = (username) => [...members.values()].find((member) => member.username === username) || null;

// What can go wrong, set from the page.
const trouble = { faceitDown: false, driveDenied: false, roleTooLow: false, sheetMode: 'ok', dmsClosed: {} };

// ---------- what happened ----------

let seq = 0; // goes up with every click; what the latest click changed is highlighted
let label = ''; // what the person did, shown beside what the bot answered
let ids = 0;
let messages = []; // channel messages: { id, channelId, payload, at, edits, seq, label, replyTo, pinged }
let ephemerals = []; // "only you can see this": { id, userId, channelId, payload, at, edits, seq, label, thinking, dismissed }
let dms = []; // { id, userId, content, at, seq, failed }
let modals = {}; // userId -> { token, json, source, channelId, label }
let problems = []; // { at, seq, text }
let botLog = []; // what the bot's code printed with console.error
let sheetCalls = []; // { at, seq, action, result }
const uploads = new Map(); // attachment id -> { name, type, bytes }
let drive = { folders: [], files: [] };
let bot = null;

const nextId = (prefix) => `${prefix}${++ids}`;
const problem = (text) => problems.push({ at: Date.now(), seq, text });

const originalError = console.error.bind(console);
console.error = (...args) => {
  botLog.push({ at: Date.now(), seq, text: args.map((arg) => (arg instanceof Error ? arg.stack || arg.message : String(arg))).join(' ') });
  originalError(...args);
};

class SimDiscordError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'DiscordAPIError';
    this.code = code;
  }
}
const unknownMessage = () => new SimDiscordError('Unknown Message', 10008);

// ---------- Discord's rules for messages and forms ----------

const toJson = (value) => (value && typeof value.toJSON === 'function' ? value.toJSON() : value);
const len = (value) => String(value ?? '').length;

function messageProblems(body, { edit = false } = {}) {
  const out = [];
  if (len(body.content) > 2000) out.push(`the text is ${len(body.content)} characters (Discord allows 2000)`);
  const embeds = body.embeds || [];
  if (embeds.length > 10) out.push(`${embeds.length} embeds (10 at most)`);
  embeds.forEach((embed, index) => {
    const name = embeds.length > 1 ? `embed ${index + 1}` : 'the embed';
    if (len(embed.title) > 256) out.push(`${name}'s title is ${len(embed.title)} characters (256 at most)`);
    if (len(embed.description) > 4096) out.push(`${name}'s text is ${len(embed.description)} characters (4096 at most)`);
    if (len(embed.footer?.text) > 2048) out.push(`${name}'s footer is too long`);
    if ((embed.fields || []).length > 25) out.push(`${name} has ${embed.fields.length} fields (25 at most)`);
    (embed.fields || []).forEach((field) => {
      if (!len(field.name) || !len(field.value)) out.push(`${name} has an empty field`);
      if (len(field.name) > 256 || len(field.value) > 1024) out.push(`${name} has a field that is too long`);
    });
    const total = len(embed.title) + len(embed.description) + len(embed.footer?.text) + len(embed.author?.name)
      + (embed.fields || []).reduce((sum, field) => sum + len(field.name) + len(field.value), 0);
    if (total > 6000) out.push(`${name} has ${total} characters in all (6000 at most)`);
    if (embed.thumbnail?.url && !/^https?:\/\//.test(embed.thumbnail.url)) out.push(`${name}'s thumbnail isn't a web link`);
  });
  const rows = body.components || [];
  if (rows.length > 5) out.push(`${rows.length} rows of buttons and menus (5 at most)`);
  const seen = new Set();
  rows.forEach((row, index) => {
    const parts = row.components || [];
    if (row.type !== 1) out.push(`row ${index + 1} isn't an action row`);
    if (!parts.length) out.push(`row ${index + 1} is empty`);
    if (parts.some((part) => part.type !== 2) && parts.length > 1) out.push(`row ${index + 1} has a menu and something else`);
    if (parts.length > 5) out.push(`row ${index + 1} has ${parts.length} buttons (5 at most)`);
    for (const part of parts) {
      if (part.custom_id) {
        if (seen.has(part.custom_id)) out.push(`two buttons or menus share the id "${part.custom_id}"`);
        seen.add(part.custom_id);
        if (len(part.custom_id) > 100) out.push(`the id "${part.custom_id}" is too long`);
      }
      if (part.type === 2) {
        if (len(part.label) > 80) out.push(`the button "${part.label}" has a label over 80 characters`);
        if (!part.label && !part.emoji) out.push('a button has no label');
        if (!part.custom_id && !part.url) out.push(`the button "${part.label}" has no id or link`);
      }
      if (part.type === 3) {
        const options = part.options || [];
        if (!options.length || options.length > 25) out.push(`the menu "${part.custom_id}" has ${options.length} choices (1 to 25)`);
        if (new Set(options.map((option) => option.value)).size !== options.length) out.push(`the menu "${part.custom_id}" has two choices with the same value`);
        for (const option of options) {
          if (!len(option.label) || len(option.label) > 100) out.push(`the menu choice "${option.label}" needs 1 to 100 characters`);
          if (len(option.value) > 100 || len(option.description) > 100) out.push(`the menu choice "${option.label}" has a value or description over 100 characters`);
        }
        if (len(part.placeholder) > 150) out.push(`the menu "${part.custom_id}" has a placeholder over 150 characters`);
      }
    }
  });
  if (!edit && !len(body.content) && !embeds.length && !rows.length) out.push('the message is empty');
  return out;
}

// What Discord receives: builders turned into JSON (which is where discord.js checks them), then
// Discord's own limits. A message Discord would refuse throws, as it would in the live bot.
function apiPayload(payload, { edit = false } = {}) {
  const body = typeof payload === 'string' ? { content: payload } : { ...(payload || {}) };
  try {
    if ('embeds' in body) body.embeds = (body.embeds || []).map(toJson);
    if ('components' in body) body.components = (body.components || []).map(toJson);
  } catch (error) {
    problem(`${label}: discord.js refused to build a message: ${error.message}`);
    throw error;
  }
  const found = messageProblems(body, { edit });
  if (found.length) {
    problem(`${label}: Discord would refuse a message: ${found.join('; ')}.`);
    throw new SimDiscordError(`Invalid Form Body: ${found.join('; ')}`, 50035);
  }
  return body;
}

function modalProblems(json) {
  const out = [];
  if (!len(json.title) || len(json.title) > 45) out.push(`the form title "${json.title}" is ${len(json.title)} characters (1 to 45)`);
  const parts = json.components || [];
  if (!parts.length || parts.length > 5) out.push(`the form has ${parts.length} questions (1 to 5)`);
  const seen = new Set();
  for (const part of parts) {
    if (part.type !== 18) {
      out.push('a question is not inside a label');
      continue;
    }
    const component = part.component || {};
    const name = `"${part.label}"`;
    if (!len(part.label) || len(part.label) > 45) out.push(`the question ${name} is ${len(part.label)} characters (1 to 45)`);
    if (len(part.description) > 100) out.push(`the hint under ${name} is over 100 characters`);
    if (seen.has(component.custom_id)) out.push(`two questions share the id "${component.custom_id}"`);
    seen.add(component.custom_id);
    if (component.type === 4) {
      const max = component.max_length ?? 4000;
      if (max > 4000) out.push(`${name} allows more than 4000 characters`);
      if (len(component.value) > max) out.push(`${name} is filled in with ${len(component.value)} characters but allows ${max}`);
      if (len(component.placeholder) > 100) out.push(`${name} has a placeholder over 100 characters`);
    }
    if (component.type === 5 && (component.default_values || []).length > (component.max_values ?? 1)) out.push(`${name} starts with more people picked than it allows`);
    if (component.type === 22) {
      const options = component.options || [];
      if (!options.length || options.length > 10) out.push(`${name} has ${options.length} boxes (1 to 10)`);
      if ((component.min_values ?? 1) > options.length) out.push(`${name} needs ${component.min_values} ticks but has ${options.length} boxes`);
      for (const option of options) if (!len(option.label) || len(option.label) > 100 || len(option.description) > 100) out.push(`a box in ${name} has a label or hint over 100 characters`);
    }
    if (component.type === 19 && ((component.max_values ?? 1) > 10 || (component.min_values ?? 1) > (component.max_values ?? 1))) out.push(`${name} has a bad number of files`);
  }
  return out;
}

// Who a new message pings: mentions in its text that allowedMentions lets through.
function pingsOf(body) {
  const content = String(body.content || '');
  const allowed = body.allowedMentions;
  const roles = [...content.matchAll(/<@&(\d+)>/g)].map((match) => match[1])
    .filter((id) => !allowed || allowed.parse?.includes('roles') || allowed.roles?.includes(id));
  const users = [...content.matchAll(/<@!?(\d+)>/g)].map((match) => match[1])
    .filter((id) => !allowed || allowed.parse?.includes('users') || allowed.users?.includes(id));
  return [...new Set([...roles.map((id) => `role:${id}`), ...users.map((id) => `user:${id}`)])];
}

const isEphemeral = (body) => Boolean(body.ephemeral || (Number(body.flags) & 64));
const stored = (body) => {
  const { ephemeral, flags, allowedMentions, ...rest } = body;
  return rest;
};

// ---------- the pretend Discord objects the bot is handed ----------

function userObject(member) {
  return {
    id: member.id,
    username: member.username,
    globalName: member.name,
    bot: Boolean(member.bot),
    toString: () => `<@${member.id}>`,
    send: async (payload) => {
      const body = apiPayload(payload);
      if (trouble.dmsClosed[member.id]) {
        dms.push({ id: nextId('dm'), userId: member.id, content: body.content || '', at: Date.now(), seq, failed: true });
        throw new SimDiscordError('Cannot send messages to this user', 50007);
      }
      dms.push({ id: nextId('dm'), userId: member.id, content: body.content || '', at: Date.now(), seq, failed: false });
      return { id: nextId('m') };
    }
  };
}

function memberObject(member) {
  return {
    id: member.id,
    user: userObject(member),
    displayName: member.name,
    staff: Boolean(member.staff),
    roles: {
      cache: { has: (roleId) => member.roles.has(roleId) },
      add: async (given) => {
        if (trouble.roleTooLow) throw new SimDiscordError('Missing Permissions', 50013);
        for (const role of [given].flat()) member.roles.add(role?.id || role);
      }
    }
  };
}

const PARTICIPANT_ROLE = { id: '920000000000000002', name: 'Season Participant' };
const roleCache = new Collection([[CAPTAIN_ROLE.id, { ...CAPTAIN_ROLE, toString: () => `<@&${CAPTAIN_ROLE.id}>` }], [PARTICIPANT_ROLE.id, { ...PARTICIPANT_ROLE }]]);
const guild = {
  id: GUILD_ID,
  name: 'CROSSFIRE (simulator)',
  roles: {
    cache: roleCache,
    fetch: async (id) => (id ? roleCache.get(id) || null : roleCache),
    // A team's role, made when the team is marked paid.
    create: async ({ name }) => {
      const role = { id: nextId('role'), name };
      roleCache.set(role.id, role);
      return role;
    }
  },
  members: {
    fetch: async (id) => {
      const member = members.get(String(id));
      if (!member) throw new SimDiscordError('Unknown Member', 10007);
      return memberObject(member);
    },
    search: async ({ query }) => new Collection([...members.values()].filter((member) => String(member.username).toLowerCase().startsWith(String(query).toLowerCase())).map((member) => [member.id, memberObject(member)]))
  }
};

function handleFor(record) {
  return {
    id: record.id,
    channelId: record.channelId,
    edit: async (payload) => {
      if (record.deleted) throw unknownMessage();
      record.payload = { ...record.payload, ...stored(apiPayload(payload, { edit: true })) };
      record.edits += 1;
      record.seq = seq;
      return handleFor(record);
    },
    reply: async (payload) => handleFor(postInChannel(record.channelId, apiPayload(payload), record.id)),
    delete: async () => {
      if (record.deleted) throw unknownMessage();
      record.deleted = true;
    }
  };
}

function postInChannel(channelId, body, replyTo = null) {
  const record = { id: nextId('m'), channelId, payload: stored(body), at: Date.now(), edits: 0, seq, label, replyTo, pinged: pingsOf(body) };
  messages.push(record);
  return record;
}

function channelObject(id) {
  const channel = CHANNELS.find((entry) => entry.id === id);
  if (!channel) return null;
  return {
    id,
    name: channel.name,
    type: 0,
    guildId: GUILD_ID,
    guild,
    isTextBased: () => true,
    toString: () => `<#${id}>`,
    send: async (payload) => handleFor(postInChannel(id, apiPayload(payload))),
    messages: {
      fetch: async (messageId) => {
        const record = messages.find((message) => message.id === messageId && message.channelId === id && !message.deleted);
        if (!record) throw unknownMessage();
        return handleFor(record);
      }
    }
  };
}

const client = {
  user: { id: BOT.id, username: BOT.username },
  channels: {
    fetch: async (id) => {
      const channel = channelObject(String(id));
      if (!channel) throw new SimDiscordError('Unknown Channel', 10003);
      return channel;
    }
  },
  users: {
    fetch: async (id) => {
      const member = members.get(String(id));
      if (!member) throw new SimDiscordError('Unknown User', 10013);
      return userObject(member);
    }
  },
  guilds: { cache: new Collection([[GUILD_ID, guild]]), fetch: async () => guild }
};

// An ephemeral reply or a channel message, by reference: { kind: 'channel' | 'ephemeral', id }.
function findRef(ref) {
  if (!ref) return null;
  return ref.kind === 'ephemeral' ? ephemerals.find((entry) => entry.id === ref.id) : messages.find((entry) => entry.id === ref.id);
}

function editRef(ref, body) {
  const record = findRef(ref);
  if (!record || record.deleted || record.dismissed) throw unknownMessage();
  record.payload = { ...record.payload, ...stored(body) };
  record.thinking = false;
  record.edits += 1;
  record.seq = seq;
}

// One interaction, the way discord.js hands it to src/registrationBot.js. kind: 'command',
// 'component' (a button or menu) or 'modal' (a submitted form). source: the message the button,
// menu or form came from. Answering twice, or editing before answering, throws like discord.js.
function makeInteraction({ kind, who, customId = null, values = null, options = {}, fields = null, source = null, channelId }) {
  const member = members.get(who);
  const created = realNow();
  let response = null;
  const fromMessage = Boolean(source);
  const already = () => interaction.deferred || interaction.replied;
  const acknowledge = (what) => {
    if (already()) throw new Error('The reply to this interaction has already been sent or deferred.');
    const waited = realNow() - created;
    if (waited > 3000) problem(`${label}: the bot took ${(waited / 1000).toFixed(1)} s to answer (${what}). Discord only waits 3 seconds, so the person would see "This interaction failed".`);
  };
  const answered = () => {
    if (!already()) throw new Error('The reply to this interaction has not been sent or deferred.');
  };
  // A reply or follow-up: "only you can see this" when ephemeral, else a message in the channel.
  const post = (body) => {
    if (!isEphemeral(body)) return { kind: 'channel', id: postInChannel(channelId, body).id };
    const record = { id: nextId('e'), userId: who, channelId, payload: stored(body), at: Date.now(), edits: 0, seq, label, thinking: Boolean(body.thinking), dismissed: false };
    ephemerals.push(record);
    return { kind: 'ephemeral', id: record.id };
  };
  const interaction = {
    id: nextId('i'),
    customId,
    values,
    user: userObject(member),
    member: memberObject(member),
    guildId: GUILD_ID,
    guild,
    channelId,
    get channel() { return channelObject(channelId); },
    deferred: false,
    replied: false,
    fields,
    options: {
      getSubcommand: () => 'registration',
      getString: (name) => (options[name] === undefined || options[name] === null || options[name] === '' ? null : String(options[name])),
      getInteger: (name) => (options[name] === undefined || options[name] === null || options[name] === '' ? null : Number(options[name])),
      getChannel: (name) => (options[name] ? channelObject(options[name]) : null)
    },
    isMessageComponent: () => kind === 'component',
    isButton: () => kind === 'component' && !values,
    isStringSelectMenu: () => kind === 'component' && Boolean(values),
    isModalSubmit: () => kind === 'modal',
    isChatInputCommand: () => kind === 'command',
    isAutocomplete: () => false,
    isFromMessage: () => fromMessage,
    async reply(payload) {
      acknowledge('reply');
      const body = apiPayload(payload);
      interaction.replied = true;
      response = post(body);
    },
    async deferReply(opts = {}) {
      acknowledge('deferReply');
      interaction.deferred = true;
      response = post({ content: '', thinking: true, ephemeral: Boolean(opts.ephemeral || (Number(opts.flags) & 64)) });
    },
    async editReply(payload) {
      answered();
      editRef(response, apiPayload(payload, { edit: true }));
    },
    async followUp(payload) {
      answered();
      post(apiPayload(payload));
    },
    async update(payload) {
      if (!fromMessage) throw new Error('update() only works for a button, menu or form opened from a message.');
      acknowledge('update');
      const body = apiPayload(payload, { edit: true });
      interaction.replied = true;
      response = source;
      editRef(source, body);
    },
    async deferUpdate() {
      if (!fromMessage) throw new Error('deferUpdate() only works for a button, menu or form opened from a message.');
      acknowledge('deferUpdate');
      interaction.deferred = true;
      response = source;
    },
    async showModal(modal) {
      if (kind === 'modal') throw new Error('A form cannot open another form.');
      acknowledge('showModal');
      let json;
      try {
        json = toJson(modal);
      } catch (error) {
        problem(`${label}: discord.js refused to build a form: ${error.message}`);
        throw error;
      }
      const found = modalProblems(json);
      if (found.length) {
        problem(`${label}: Discord would refuse the form "${json.title}": ${found.join('; ')}.`);
        throw new SimDiscordError(`Invalid Form Body: ${found.join('; ')}`, 50035);
      }
      interaction.replied = true;
      modals[who] = { token: nextId('form'), json, source: kind === 'component' ? source : null, channelId, label };
    }
  };
  return interaction;
}

// Runs a handler the way src/index.js does: an error is answered with "Something failed".
async function run(interaction, handler) {
  try {
    await handler(interaction);
  } catch (error) {
    console.error(error);
    problem(`${label}: the bot's code threw: ${error.message}`);
    try {
      if (interaction.deferred || interaction.replied) await interaction.followUp({ content: `Something failed: ${error.message}`, ephemeral: true });
      else await interaction.reply({ content: `Something failed: ${error.message}`, ephemeral: true });
    } catch (inner) {
      console.error(`Could not send interaction error response: ${inner.message}`);
    }
  }
  if (!interaction.deferred && !interaction.replied) problem(`${label}: the bot never answered. Discord would show "This interaction failed".`);
}

// ---------- the pretend FACEIT ----------

const faceit = {
  async getPlayerByNickname(nickname) {
    if (trouble.faceitDown) throw new Error('fetch failed');
    const key = NICKNAMES.find((name) => name.toLowerCase() === String(nickname).toLowerCase());
    if (!key) return null; // FACEIT answers 404; src/faceit.js turns that into null
    const player = PLAYERS[key];
    return {
      player_id: `player-${key}`,
      nickname: key,
      country: player.country,
      ...(player.steam === false ? {} : { steam_id_64: steamIdOf(key), games: { cs2: { game_player_id: steamIdOf(key), skill_level: 7 } } })
    };
  },
  async getTeam(teamId) {
    if (trouble.faceitDown) throw new Error('fetch failed');
    const team = Object.values(TEAMS).find((entry) => entry.id === String(teamId).toLowerCase());
    if (!team) throw new Error('FACEIT 404: {"errors":[{"message":"The resource was not found."}]}');
    return { team_id: team.id, name: team.name, nickname: team.name, members: team.onFaceit.map((nickname) => ({ user_id: `player-${nickname}`, nickname })) };
  }
};

// ---------- the pretend spreadsheets and Drive, for the real sheet script ----------

// Every cell a call writes is marked with the click that wrote it (outlined on the page).
const stamp = (entry) => { entry.seq = seq; };
// Two spreadsheets, as for real: Player Tracking (last season's Roster Tracking, whose look the new
// tabs copy) and 2027 RnR (each season's registration and roster tabs). Filled by resetWorld().
const books = {};
const BOOK_TITLES = { [SHEET_ID]: 'Crossfire Player Tracking', [RNR_ID]: '2027 RnR', [PUBLIC_ID]: 'Registered Teams (public sheet)' };
const allSheets = () => Object.values(books).flatMap((entry) => entry.sheets.map((sheet) => ({ book: entry, sheet })));
const SpreadsheetApp = fakeSpreadsheetApp(books);

function folderApi(folder) {
  return {
    getName: () => folder.name,
    getId: () => folder.id,
    createFile: (blob) => {
      const file = { id: `simlogo${drive.files.length + 1}x${seq}`, name: blob.name, mimeType: blob.mime, bytes: blob.bytes, folder: folder.name, shared: false, seq, at: Date.now() };
      drive.files.push(file);
      return {
        getId: () => file.id,
        getName: () => file.name,
        getUrl: () => `https://drive.google.com/file/d/${file.id}/view?usp=drivesdk`,
        setSharing: () => { file.shared = true; }
      };
    }
  };
}

// Before the new script version is approved for Drive, the first Drive call is refused.
const denied = (what) => exception(`You do not have permission to call DriveApp.${what}. Required permissions: https://www.googleapis.com/auth/drive`);
const DriveApp = {
  Access: { ANYONE_WITH_LINK: 'ANYONE_WITH_LINK' },
  Permission: { VIEW: 'VIEW' },
  getFoldersByName: (name) => {
    if (trouble.driveDenied) throw denied('getFoldersByName');
    const list = drive.folders.filter((folder) => folder.name === name);
    let index = 0;
    return { hasNext: () => index < list.length, next: () => folderApi(list[index++]) };
  },
  getFolderById: (id) => {
    if (trouble.driveDenied) throw denied('getFolderById');
    const folder = drive.folders.find((entry) => entry.id === id);
    if (!folder) throw exception(`No item with the given ID could be found, or you do not have permission to access it. (${id})`);
    return folderApi(folder);
  },
  createFolder: (name) => {
    if (trouble.driveDenied) throw denied('createFolder');
    const folder = { id: `folder${drive.folders.length + 1}`, name };
    drive.folders.push(folder);
    return folderApi(folder);
  }
};

const Utilities = {
  base64Decode: (text) => Array.from(Buffer.from(String(text), 'base64')).map((byte) => (byte > 127 ? byte - 256 : byte)),
  newBlob: (bytes, mime, name) => ({ bytes: Buffer.from(bytes.map((byte) => byte & 255)), mime, name })
};
const LockService = { getScriptLock: () => ({ waitLock: () => {}, tryLock: () => true, releaseLock: () => {} }) };
const ContentService = {
  createTextOutput: (text) => {
    const output = { text, getContent: () => text, setMimeType: () => output };
    return output;
  },
  MimeType: { JSON: 'JSON', TEXT: 'TEXT' }
};

// The real sheet script, run here against the pretend spreadsheet and Drive.
const SCRIPT_SOURCE = fs.readFileSync(path.join(HERE, '..', 'docs', 'schedule-log-apps-script.gs'), 'utf8');
const script = new Function('SpreadsheetApp', 'DriveApp', 'Utilities', 'LockService', 'ContentService',
  `${SCRIPT_SOURCE}\nreturn { doPost, rosterBlockRows_, secret: SHARED_SECRET };`)(SpreadsheetApp, DriveApp, Utilities, LockService, ContentService);

// The registration actions an Apps Script deployment from before this feature doesn't know.
const NEW_ACTIONS = ['registrationSeason', 'registrationSync', 'registrationLogo', 'rosterAddTeam', 'rosterTabSetup'];
function scriptFetch({ outdated }) {
  return async (url, init) => {
    const body = JSON.parse(init.body);
    let text;
    if (outdated && NEW_ACTIONS.includes(body.action)) {
      text = JSON.stringify({ status: 400, ok: false, error: `unknown action: ${body.action}` });
    } else {
      text = script.doPost({ postData: { contents: init.body } }).getContent();
    }
    const answer = JSON.parse(text);
    sheetCalls.push({ at: Date.now(), seq, action: body.action, sheetName: body.sheetName || body.folderName || '', answer: { ...answer, status: undefined } });
    return { status: 200, text: async () => text };
  };
}
const quiet = { info: () => {}, warn: () => {}, error: (...args) => console.error(...args) };
const SHEETS = {
  ok: new AppsScriptScheduleSheet({ webhookUrl: 'https://script.google.com/macros/s/SIMULATED/exec', secret: script.secret, timeoutMs: 30_000, fetchImpl: scriptFetch({ outdated: false }), log: quiet }),
  outdated: new AppsScriptScheduleSheet({ webhookUrl: 'https://script.google.com/macros/s/SIMULATED/exec', secret: script.secret, timeoutMs: 30_000, fetchImpl: scriptFetch({ outdated: true }), log: quiet }),
  off: new LogOnlyScheduleSheet({ log: quiet })
};
// The bot keeps one scheduleSheet; this one follows the "Google Sheet" setting on the page.
const scheduleSheet = new Proxy({}, {
  get(target, key) {
    const sheet = SHEETS[trouble.sheetMode] || SHEETS.ok;
    const value = sheet[key];
    return typeof value === 'function' ? value.bind(sheet) : value;
  }
});

// The Roster Tracking tab as last season left it: two teams, then an empty block, each block
// styled like the real tab and followed by a divider row, and the ROSTER CHANGE HISTORY box in K-P
// (one merged row per line).
const STYLE = {
  head: { bg: '#073763', color: '#ffffff', bold: true },
  info: { bg: '#cfe2f3', color: '#000000' },
  label: { bg: '#d9d9d9', color: '#000000', bold: true },
  slot: { bg: '#ffffff', color: '#000000' },
  divider: { bg: '#434343' }
};
const OLD_TEAMS = [
  { teamName: 'Old Guard', captain: 'oldguard.cap', twitter: 'https://x.com/oldguardgg', faceitUrl: 'https://www.faceit.com/en/teams/c3c30000-0000-4000-8000-000000000003', vrs: 'Old Guard', abbreviation: 'OG', players: ['grizz', 'hollow', 'pike', 'rook', 'tusk', 'wren', '', 'mentor'] },
  { teamName: 'Night Owls', captain: 'owl.cap', twitter: '', faceitUrl: 'https://www.faceit.com/en/teams/d4d40000-0000-4000-8000-000000000004', vrs: 'N/A', abbreviation: 'NO', players: ['hoot', 'talon', 'dusk', 'glide', 'perch', 'swoop', '', ''] },
  null
];

const OLD_HISTORY = [
  'Nov 16, 2026 · Night Owls · Removed · "wisp" · Sub 2 · by owl.cap',
  'Nov 18, 2026 · Old Guard · Added · wren · Sub 1 · by oldguard.cap'
];

function seedRosterTab() {
  const sheet = books[SHEET_ID].insertSheet('Roster Tracking');
  let start = 1;
  OLD_TEAMS.forEach((team, index) => {
    if (index) {
      sheet.getRange(start, 1, 1, 9).setBackground(STYLE.divider.bg);
      start += 1;
    }
    const rows = script.rosterBlockRows_(team ? {
      ...team,
      players: team.players.map((alias, slot) => (alias ? { alias, discord: alias, faceit: `https://www.faceit.com/en/players/${alias}`, nationality: 'United States', steamId: `7656119800000${String(4000 + index * 10 + slot)}`, fullName: `${alias[0].toUpperCase()}${alias.slice(1)} Example` } : {}))
    } : {});
    sheet.getRange(start + 3, 8, 8, 1).setNumberFormat('@');
    sheet.getRange(start, 1, 11, 9).setValues(rows);
    const paint = (row, style) => sheet.getRange(row, 1, 1, 9).setBackground(style.bg).setFontColor(style.color).setFontWeight(style.bold ? 'bold' : 'normal');
    paint(start, STYLE.head);
    paint(start + 1, STYLE.info);
    paint(start + 2, STYLE.head);
    for (let slot = 0; slot < 8; slot += 1) paint(start + 3 + slot, STYLE.slot);
    sheet.getRange(start + 1, 1, 10, 1).setBackground(STYLE.label.bg).setFontColor(STYLE.label.color).setFontWeight('bold');
    if (team) {
      const link = (r, c, url, text) => sheet.getRange(r, c).setRichTextValue(SpreadsheetApp.newRichTextValue().setText(text).setLinkUrl(url).build());
      link(start + 1, 5, team.faceitUrl, 'faceit.com/...');
      if (team.twitter) link(start + 1, 4, team.twitter, team.twitter.replace(/^https?:\/\//, ''));
      team.players.forEach((alias, slot) => { if (alias) link(start + 3 + slot, 5, `https://www.faceit.com/en/players/${alias}`, '…'); });
    }
    start += 11;
  });
  sheet.getRange(1, 11).setValue('ROSTER CHANGE HISTORY');
  sheet.getRange(1, 11, 1, 6).merge().setBackground(STYLE.head.bg).setFontColor(STYLE.head.color).setFontWeight('bold');
  for (let row = 2; row < start; row += 1) {
    sheet.getRange(row, 11, 1, 6).merge().setBackground(STYLE.info.bg).setFontColor(STYLE.info.color);
    if (OLD_HISTORY[row - 2]) sheet.getRange(row, 11).setValue(OLD_HISTORY[row - 2]);
  }
  // Nothing on the tab counts as changed by your first click.
  for (const row of books[SHEET_ID].sheets[0].cells) for (const entry of row || []) if (entry) entry.seq = -1;
}

// ---------- starting over ----------

function makeBot() {
  return createRegistration({
    client,
    config: {
      discordGuildId: GUILD_ID,
      registrationSpreadsheetId: RNR_ID,
      registrationLogoFolder: LOGO_FOLDER,
      registrationReviewChannelId: null,
      rosterSpreadsheetId: SHEET_ID,
      rosterSheetName: 'Roster Tracking',
      rosterLinkLabel: '…',
      teamCaptainRoleId: null,
      teamCaptainRoleName: CAPTAIN_ROLE.name,
      seasonParticipantRoleName: PARTICIPANT_ROLE.name
    },
    faceit,
    scheduleSheet,
    isStaff: (member) => Boolean(member?.staff),
    now: () => Date.now()
  });
}

function resetWorld() {
  fs.rmSync(DATA_PATH, { force: true });
  clockOffset = 0;
  seq = 0;
  label = '';
  messages = [];
  ephemerals = [];
  dms = [];
  modals = {};
  problems = [];
  botLog = [];
  sheetCalls = [];
  uploads.clear();
  drive = { folders: [], files: [] };
  for (const member of members.values()) member.roles.clear();
  for (const id of Object.keys(books)) delete books[id];
  books[SHEET_ID] = makeBook(SHEET_ID, { onTouch: stamp });
  books[RNR_ID] = makeBook(RNR_ID, { onTouch: stamp });
  // Like the real Season 8 RnR: tabs staff made by hand, linked in step 3 by their gid.
  books[RNR_ID].insertSheet('S8 Registration');
  books[RNR_ID].insertSheet('S8 Roster changes');
  books[PUBLIC_ID] = makeBook(PUBLIC_ID, { onTouch: stamp });
  books[PUBLIC_ID].insertSheet('Season 8 Public Record');
  seedRosterTab();
  bot = makeBot();
}

// The season as staff set it up before captains arrive (the sidebar's Staff only form starts with
// the same answers): closes two weeks from now.
function seasonOptions() {
  const closes = new Date(Date.now() + 14 * 86400000);
  return {
    action: 'open',
    season: 'Crossfire Season 8',
    fee: '$200 per team + $8 PayPal fee',
    payment_link: 'https://www.paypal.com/ncp/payment/SIMULATED',
    opens: '',
    closes: `${closes.getMonth() + 1}/${closes.getDate()}`,
    cap: 32,
    review_channel: CHANNELS.find((channel) => channel.key === 'review').id,
    rules: `http://localhost:${PORT}/rules`,
    vrs_standings: 'https://github.com/ValveSoftware/counter-strike_regional_standings',
    vrs_date: `${closes.getMonth() + 1}/${closes.getDate()}`,
    sheet: `https://docs.google.com/spreadsheets/d/${RNR_ID}/edit?gid=0#gid=0`,
    team_list: `${PUBLIC_URL}?gid=0#gid=0`,
    roster_tab: `https://docs.google.com/spreadsheets/d/${RNR_ID}/edit?gid=1001#gid=1001`
  };
}

// Starting over leaves the Register message already in #register, the way captains find it: staff
// post it once a season with /cf registration, and nobody else ever runs a command.
async function postRegisterMessage() {
  const staff = PEOPLE.find((person) => person.staff);
  label = 'Posted by staff once for the season with /cf registration';
  await run(makeInteraction({ kind: 'command', who: staff.id, options: seasonOptions(), channelId: CHANNELS[0].id }), (it) => bot.openSeason(it));
  ephemerals = [];
  for (const message of messages) message.seq = -1;
  for (const call of sheetCalls) call.seq = -1;
  for (const { sheet } of allSheets()) for (const row of sheet.cells) for (const entry of row || []) if (entry) entry.seq = -1;
  label = '';
}

// ---------- what the page can do ----------

const personFor = (id) => PEOPLE.find((person) => person.id === id) || PEOPLE[0];

function findComponent(payload, customId) {
  for (const row of payload?.components || []) for (const part of row.components || []) if (part.custom_id === customId) return part;
  return null;
}

// A submitted form, as Discord sends it, turned into discord.js's own ModalSubmitFields.
function modalFields(json, answers) {
  const resolved = {};
  const components = (json.components || []).map((part, index) => {
    const component = part.component || {};
    const answer = answers[component.custom_id];
    const raw = { type: component.type, id: index * 2 + 2, custom_id: component.custom_id };
    if (component.type === 4) raw.value = String(answer ?? '');
    if (component.type === 5) {
      raw.values = (Array.isArray(answer) ? answer : []).filter((id) => members.has(id));
      resolved.users = resolved.users || {};
      resolved.members = resolved.members || {};
      for (const id of raw.values) {
        const member = members.get(id);
        resolved.users[id] = { id, username: member.username, global_name: member.name, bot: Boolean(member.bot) };
        resolved.members[id] = { nick: null, roles: [] };
      }
    }
    if (component.type === 19) {
      raw.values = [];
      resolved.attachments = resolved.attachments || {};
      for (const file of Array.isArray(answer) ? answer : []) {
        const bytes = Buffer.from(String(file.base64 || ''), 'base64');
        const id = String(Date.now()) + String(uploads.size + 1).padStart(4, '0');
        uploads.set(id, { name: file.name || 'upload', type: file.type || 'application/octet-stream', bytes });
        const url = `http://127.0.0.1:${PORT}/cdn/attachments/${id}/${encodeURIComponent(file.name || 'upload')}`;
        resolved.attachments[id] = { id, filename: file.name || 'upload', size: bytes.length, url, proxy_url: url, content_type: file.type || undefined };
        raw.values.push(id);
      }
    }
    if (component.type === 22 || component.type === 3) raw.values = Array.isArray(answer) ? answer.map(String) : [];
    // A channel menu: the channels picked, as Discord sends them (resolved, like users).
    if (component.type === 8) {
      raw.values = (Array.isArray(answer) ? answer : []).map(String).filter((id) => CHANNELS.some((channel) => channel.id === id));
      resolved.channels = resolved.channels || {};
      for (const id of raw.values) resolved.channels[id] = { id, type: 0, name: CHANNELS.find((channel) => channel.id === id).name, guild_id: GUILD_ID, permissions: '0' };
    }
    return { type: 18, id: index * 2 + 1, component: raw };
  });
  const transformClient = { users: { _add: (user) => userObject(members.get(user.id)) }, channels: { _add: (channel) => channelObject(String(channel.id)) || channel } };
  return new ModalSubmitFields(components.map((component) => ModalSubmitInteraction.transformComponent(component, resolved, { client: transformClient, guild: null })), resolved);
}

// What Discord itself checks before it sends a form (required answers, lengths, how many picks).
function answerProblems(json, answers) {
  const out = [];
  for (const part of json.components || []) {
    const component = part.component || {};
    const answer = answers[component.custom_id];
    const required = component.required !== false;
    const count = Array.isArray(answer) ? answer.length : 0;
    if (component.type === 4) {
      const text = String(answer ?? '');
      if (required && !text.trim()) out.push(`"${part.label}" is required.`);
      if (text && component.min_length && text.length < component.min_length) out.push(`"${part.label}" needs at least ${component.min_length} characters.`);
      if (component.max_length && text.length > component.max_length) out.push(`"${part.label}" allows ${component.max_length} characters.`);
    } else if (component.type === 22) {
      const min = component.min_values ?? (required ? 1 : 0);
      if (count < min) out.push(`Tick ${min === 1 ? 'a box' : `${min} boxes`} in "${part.label}".`);
      if (count > (component.max_values ?? 99)) out.push(`Too many boxes ticked in "${part.label}".`);
    } else if ([3, 5, 8, 19].includes(component.type)) {
      const min = required ? Math.max(1, component.min_values ?? 1) : (component.min_values ?? 0);
      if (count < min) out.push(`"${part.label}" is required.`);
      if (count > (component.max_values ?? 1)) out.push(`"${part.label}" takes ${component.max_values ?? 1} at most.`);
    }
  }
  return out;
}

const actions = {
  async reset() {
    resetWorld();
    await postRegisterMessage();
  },
  // /cf registration (staff only: Discord hides /cf from everyone else).
  async command(body) {
    const person = personFor(body.as);
    const channel = CHANNELS.find((entry) => entry.key === body.channel) || CHANNELS[0];
    label = `${person.name} ran /cf registration in #${channel.name}`;
    if (!person.staff) {
      ephemerals.push({ id: nextId('e'), userId: person.id, channelId: channel.id, payload: { content: 'Only staff can use /cf. (In Discord, players do not see the command at all.)' }, at: Date.now(), edits: 0, seq, label, dismissed: false });
      return;
    }
    const interaction = makeInteraction({ kind: 'command', who: person.id, channelId: channel.id });
    await run(interaction, (it) => bot.handleCommand(it));
  },
  // A button or menu on a channel message or on an "only you can see this" reply.
  async click(body) {
    const person = personFor(body.as);
    const record = findRef(body.ref);
    if (!record || record.deleted || record.dismissed || (body.ref.kind === 'ephemeral' && record.userId !== person.id)) throw new Error('That message is gone.');
    const component = findComponent(record.payload, body.customId);
    if (!component) throw new Error('That button is no longer on the message.');
    if (component.disabled) throw new Error('That button is turned off.');
    const values = component.type === 3 || component.type === 8 ? (body.values || []).map(String) : null;
    const choices = component.type === 8 ? CHANNELS.map((channel) => channel.id) : (component.options || []).map((option) => option.value);
    if (values && !values.every((value) => choices.includes(value))) throw new Error('That choice is not in the menu.');
    label = `${person.name} ${values ? `picked "${body.label}" in the menu` : `pressed "${body.label}"`}`;
    const interaction = makeInteraction({ kind: 'component', who: person.id, customId: body.customId, values, source: body.ref, channelId: record.channelId });
    await run(interaction, (it) => bot.handleComponent(it));
  },
  async submitModal(body) {
    const person = personFor(body.as);
    const open = modals[person.id];
    if (!open || open.token !== body.token) throw new Error('That form is closed.');
    const answers = body.values || {};
    const missing = answerProblems(open.json, answers);
    if (missing.length) throw new Error(`Discord would not send the form yet: ${missing.join(' ')}`);
    delete modals[person.id];
    label = `${person.name} submitted the form "${open.json.title}"`;
    const fields = modalFields(open.json, answers);
    const interaction = makeInteraction({ kind: 'modal', who: person.id, customId: open.json.custom_id, fields, source: open.source, channelId: open.channelId });
    await run(interaction, (it) => bot.handleComponent(it));
  },
  // Closing a form sends Discord nothing; the bot never hears about it.
  async closeModal(body) {
    delete modals[personFor(body.as).id];
  },
  async dismiss(body) {
    const entry = ephemerals.find((item) => item.id === body.id && item.userId === personFor(body.as).id);
    if (entry) entry.dismissed = true;
  },
  // Moving the clock runs the bot's once-a-minute check, which turns the Register button on at the
  // opening time and off after the close date.
  async skip(body) {
    clockOffset += Math.max(0, Math.min(60 * 86_400_000, Number(body.ms) || 0));
    label = 'The bot checked the Register panel (it does this once a minute)';
    await bot.tick();
  },
  async trouble(body) {
    for (const key of ['faceitDown', 'driveDenied', 'roleTooLow']) if (key in body) trouble[key] = Boolean(body[key]);
    if (['ok', 'outdated', 'off'].includes(body.sheetMode)) trouble.sheetMode = body.sheetMode;
    if (body.dmsClosed && typeof body.dmsClosed === 'object') {
      for (const [id, closed] of Object.entries(body.dmsClosed)) if (members.has(id)) trouble.dmsClosed[id] = Boolean(closed);
    }
  }
};
// These change nothing on the bot's side, so what the last click changed stays highlighted.
const QUIET = new Set(['closeModal', 'dismiss', 'trouble']);

// ---------- the page ----------

function plainPayload(payload = {}) {
  return {
    content: payload.content || '',
    embeds: (payload.embeds || []).map((embed) => ({
      title: embed.title || '',
      description: embed.description || '',
      color: embed.color ?? null,
      footer: embed.footer?.text || '',
      thumbnail: embed.thumbnail?.url || '',
      fields: embed.fields || []
    })),
    rows: (payload.components || []).map((row) => (row.components || []).map((part) => (part.type === 3
      ? { kind: 'select', customId: part.custom_id, placeholder: part.placeholder || '', disabled: Boolean(part.disabled), options: (part.options || []).map((option) => ({ label: option.label, value: option.value, description: option.description || '' })) }
      : part.type === 8
        // A channel menu: Discord lists the server's text channels.
        ? { kind: 'channelSelect', customId: part.custom_id, placeholder: part.placeholder || '', disabled: Boolean(part.disabled), picked: (part.default_values || []).map((entry) => entry.id) }
        : { kind: 'button', customId: part.custom_id || null, url: part.url || null, label: part.label || '', style: part.style, emoji: part.emoji?.name || '', disabled: Boolean(part.disabled) })))
  };
}

function sheetView(sheet, bookTitle) {
  let rows = 0;
  let columns = 0;
  sheet.cells.forEach((row, r) => (row || []).forEach((entry, c) => {
    if (entry && (displayValue(entry) || entry.style?.bg)) {
      rows = Math.max(rows, r);
      columns = Math.max(columns, c);
    }
  }));
  const grid = [];
  for (let r = 1; r <= rows; r += 1) {
    const line = [];
    for (let c = 1; c <= columns; c += 1) {
      const entry = sheet.cells[r]?.[c];
      line.push(entry ? { d: displayValue(entry), link: entry.link || null, style: entry.style || null, seq: entry.seq ?? -1, rounded: typeof entry.v === 'number' && Math.abs(entry.v) >= 1e15, num: typeof entry.v === 'number' } : null);
    }
    grid.push(line);
  }
  return { name: sheet.name, book: bookTitle, frozen: sheet.frozen, grid };
}

function samplesFor(person) {
  const team = TEAMS[person.team];
  return {
    team: { name: team.name, faceitUrl: teamUrl(team), twitter: team.twitter, vrs: 'N/A' },
    email: `${person.username.replace(/[^a-z0-9]/gi, '')}@example.com`,
    players: team.roster.map((nickname) => ({
      nickname,
      faceitUrl: `https://www.faceit.com/en/players/${nickname}`,
      discordId: memberByUsername(nickname)?.id || null,
      fullName: PLAYERS[nickname].fullName,
      hltv: PLAYERS[nickname].hltv || '',
      twitter: PLAYERS[nickname].twitter || '',
      steamId: steamIdOf(nickname),
      nationality: countryName(PLAYERS[nickname].country) || 'Canada',
      // Asked for when there's no HLTV: a made-up birthday from the name.
      dob: `${String(1 + (nickname.length % 12)).padStart(2, '0')}/${String(1 + ((nickname.charCodeAt(0) * 7) % 28)).padStart(2, '0')}/${2000 + (nickname.charCodeAt(1) % 8)}`
    }))
  };
}

async function view() {
  const settings = await store.getRegistrationSettings();
  const audit = (await store.listAuditLog({})).filter((entry) => String(entry.type).startsWith('registration_')).slice(-60).reverse();
  return {
    seq,
    clock: Date.now(),
    people: PEOPLE.map((person) => ({
      id: person.id,
      key: person.key,
      name: person.name,
      username: person.username,
      note: person.note,
      staff: Boolean(person.staff),
      roles: [...members.get(person.id).roles].map((id) => roleCache.get(id)?.name || id),
      dmsClosed: Boolean(trouble.dmsClosed[person.id])
    })),
    members: [...members.values()].map((member) => ({ id: member.id, name: member.name, username: member.username, bot: Boolean(member.bot), roles: [...member.roles].map((id) => roleCache.get(id)?.name || id) })),
    names: {
      users: Object.fromEntries([...members.values()].map((member) => [member.id, member.name])),
      roles: Object.fromEntries([...roleCache.values()].map((role) => [role.id, role.name])),
      channels: Object.fromEntries(CHANNELS.map((channel) => [channel.id, channel.name]))
    },
    channels: CHANNELS,
    publicSheetUrl: PUBLIC_URL,
    messages: messages.filter((message) => !message.deleted).map((message) => ({ id: message.id, channelId: message.channelId, at: message.at, edits: message.edits, seq: message.seq, label: message.label, replyTo: message.replyTo, pinged: message.pinged, ...plainPayload(message.payload) })),
    ephemerals: ephemerals.filter((entry) => !entry.dismissed).map((entry) => ({ id: entry.id, userId: entry.userId, channelId: entry.channelId, at: entry.at, edits: entry.edits, seq: entry.seq, label: entry.label, thinking: Boolean(entry.thinking), ...plainPayload(entry.payload) })),
    dms,
    modals: Object.fromEntries(Object.entries(modals).map(([who, modal]) => [who, { token: modal.token, json: modal.json, label: modal.label }])),
    sheet: allSheets().map(({ book, sheet }) => ({ ...sheetView(sheet, BOOK_TITLES[book.id] || book.id), bookId: book.id })),
    drive: drive.folders.map((folder) => ({ name: folder.name, files: drive.files.filter((file) => file.folder === folder.name).map((file) => ({ id: file.id, name: file.name, mimeType: file.mimeType, size: file.bytes.length, shared: file.shared, seq: file.seq })) })),
    sheetCalls: sheetCalls.slice(-60).reverse(),
    audit,
    problems: problems.slice(-60).reverse(),
    botLog: botLog.slice(-60).reverse(),
    trouble,
    registration: { season: settings.season || null, open: Boolean(settings.open), opensAt: settings.opensAt || null, closesOn: settings.closesOn || null },
    faceit: {
      teams: Object.values(TEAMS).map((team) => ({ name: team.name, url: teamUrl(team), roster: team.roster, onFaceit: team.onFaceit })),
      notes: [
        'drift has no Steam account linked on FACEIT (it makes no difference: the SteamID64 is always typed)',
        'onyx has no country on FACEIT (the form asks for their nationality)',
        'mako is not on the Alpha Wolves FACEIT team yet (staff see a note on the card)',
        'any other name is not on FACEIT'
      ]
    },
    samples: Object.fromEntries(PEOPLE.map((person) => [person.id, samplesFor(person)]))
  };
}

// Clicks and forms run one at a time, like events in the live bot.
let queue = Promise.resolve();
const serial = (task) => {
  const next = queue.then(task, task);
  queue = next.catch(() => null);
  return next;
};

async function handleRequest(request, response) {
  const url = new URL(request.url, 'http://localhost');
  if (request.method === 'GET' && url.pathname === '/') {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(fs.readFileSync(path.join(HERE, 'registration-sim.html'), 'utf8'));
    return;
  }
  // A pretend rules page, so the Rules link opens something. In Discord it opens the rules: link.
  if (request.method === 'GET' && url.pathname === '/rules') {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end('<!DOCTYPE html><meta charset="utf-8"><title>Rules (pretend)</title><body style="font:16px system-ui;max-width:640px;margin:48px auto;padding:0 16px;background:#313338;color:#dbdee1">'
      + '<h1>Crossfire rules (pretend page)</h1><p>The Rules link worked. In Discord this opens the link staff give in <code>/cf registration rules:</code>, or the bot\'s <code>CROSSFIRE_RULES_URL</code> if they never gave one.</p></body>');
    return;
  }
  // Uploaded files (Discord's CDN, which the bot downloads the logo from) and Drive files.
  const cdn = url.pathname.match(/^\/cdn\/attachments\/(\d+)\//);
  const driveFile = url.pathname.match(/^\/drive\/([\w-]+)$/);
  if (request.method === 'GET' && (cdn || driveFile)) {
    const file = cdn ? uploads.get(cdn[1]) : drive.files.find((entry) => entry.id === driveFile[1]);
    if (!file) {
      response.writeHead(404).end('Not found');
      return;
    }
    response.writeHead(200, { 'Content-Type': file.type || file.mimeType || 'application/octet-stream', 'Cache-Control': 'no-store' });
    response.end(file.bytes);
    return;
  }
  if (url.pathname !== '/api') {
    response.writeHead(404).end('Not found');
    return;
  }
  let raw = '';
  for await (const chunk of request) raw += chunk;
  let error = null;
  try {
    const body = raw ? JSON.parse(raw) : {};
    if (body.action) {
      const action = actions[body.action];
      if (!action) throw new Error('Unknown action.');
      await serial(() => {
        if (!QUIET.has(body.action)) seq += 1;
        return action(body);
      });
    }
  } catch (caught) {
    error = caught.message;
  }
  response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify({ error, ...(await view()) }));
}

// Take the port before starting over, so a second copy can't wipe a running one. Windows answers
// "localhost" with ::1 before 127.0.0.1, so listen on both (this computer only).
await new Promise((resolve) => {
  http.createServer(handleRequest)
    .on('error', (error) => {
      originalError(error.code === 'EADDRINUSE'
        ? `Port ${PORT} is already in use. Is the simulator already running in another terminal? Close it, or set REGISTRATION_SIM_PORT to another port.`
        : `Could not start the simulator: ${error.message}`);
      process.exit(1);
    })
    .listen(PORT, '127.0.0.1', resolve);
});
http.createServer(handleRequest).on('error', () => {}).listen(PORT, '::1');
resetWorld();
await postRegisterMessage();
console.log(`Registration simulator: http://localhost:${PORT}  (keep this terminal open; Ctrl+C to stop)`);
