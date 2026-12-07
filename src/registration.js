// Team registration for a Crossfire season: a captain presses Register on the panel, fills in the
// team (name, FACEIT team link, Twitter, VRS team, logo), each player (two forms: full name, IGN,
// nationality, date of birth; then Discord, HLTV, FACEIT, SteamID64, Twitter), then the emails and the agreements.
// The panel lists the registered teams and links the public team list. Sign-ups go on the waitlist;
// staff Accept (the captain is DMed the payment link), Decline, or Mark paid (the team is added to
// the Roster Tracking tab). Pure functions; registrationBot.js runs Discord and the sheet calls.

import { ROSTER_SLOT_LABELS, faceitNicknameFromUrl, faceitTeamIdFromUrl, twitterLink } from './rosterChange.js';
import { easternDateKey, easternTimeToMs, formatLongDate, parseSeasonDate, parseSeasonTime } from './season.js';

export const SLOT_LABELS = ROSTER_SLOT_LABELS; // Starter 1-5, Sub 1-2, Coach
export const STARTER_COUNT = 5;
// The slot names on the registrations tab, as the season's Google Form had them.
const SHEET_SLOT_NAMES = ['Starter #1', 'Starter #2', 'Starter #3', 'Starter #4', 'Starter #5', 'Substitute #1', 'Substitute #2', 'Coach'];

export const STATUS_INFO = {
  waitlist: { label: 'Waitlist', emoji: '🕒', color: 0xf1c40f },
  accepted: { label: 'Accepted', emoji: '✅', color: 0x3498db },
  paid: { label: 'Paid', emoji: '💰', color: 0x2ecc71 },
  declined: { label: 'Declined', emoji: '❌', color: 0xe74c3c },
  withdrawn: { label: 'Withdrawn', emoji: '↩️', color: 0x95a5a6 }
};
// A registration in one of these holds its team name, captain and players for the season.
export const ACTIVE_STATUSES = ['waitlist', 'accepted', 'paid'];
// What staff can do from each status (the review card's buttons), and the moves they make.
const STATUS_ACTIONS = { waitlist: ['accept', 'decline'], accepted: ['paid', 'decline'], paid: [], declined: ['reopen'], withdrawn: ['reopen'] };
export const STATUS_MOVES = {
  accept: { from: ['waitlist'], to: 'accepted' },
  paid: { from: ['waitlist', 'accepted'], to: 'paid' },
  decline: { from: ['waitlist', 'accepted'], to: 'declined' },
  reopen: { from: ['declined', 'withdrawn'], to: 'waitlist' },
  withdraw: { from: ['waitlist', 'accepted'], to: 'withdrawn' }
};

export const LOGO_MAX_BYTES = 8 * 1024 * 1024;
// Team logos: a PNG, exactly this many pixels each way, with a transparent background.
export const LOGO_MIN = 500;
export const LOGO_RULE = `PNG, at least ${LOGO_MIN} × ${LOGO_MIN} pixels, transparent background`;

const clearWord = (value) => /^(none|clear|off|-)$/i.test(String(value ?? '').trim());
const isLink = (value) => /^https?:\/\/\S+$/i.test(String(value || '').trim());
const teamKey = (name) => String(name || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '');

export const slotLabel = (index) => SLOT_LABELS[index] || null;
export const slotRequired = (index) => index >= 0 && index < STARTER_COUNT;

export function emptyDraft(season, userId) {
  return { season, userId, team: {}, players: SLOT_LABELS.map(() => null), pending: null, paypalEmail: '', captainId: null };
}

// Staff's "Fill with test answers" (live testing): a made-up team and 5 starters that pass every
// check, different each time (tag) so they never clash with each other. Every name says TEST.
// -> { team (no logo), players, paypalEmail, captainInput }.
export function testDraftAnswers(tag = String(Date.now()).slice(-4)) {
  const code = String(tag).replace(/[^0-9a-z]/gi, '').slice(-6) || '0000';
  const digits = String(code).replace(/\D/g, '').padStart(4, '0').slice(-4);
  const hex = Array.from(code.toLowerCase()).map((char) => char.charCodeAt(0).toString(16)).join('').padEnd(12, '0').slice(0, 12);
  const team = {
    name: `TEST Team ${code}`,
    faceitTeamId: `00000000-0000-4000-8000-${hex}`,
    faceitUrl: `https://www.faceit.com/en/teams/00000000-0000-4000-8000-${hex}`,
    twitter: '',
    vrs: 'N/A',
    faceitName: null
  };
  const players = SLOT_LABELS.map((label, index) => (index < STARTER_COUNT
    ? {
        twitter: '',
        alias: `test${code}_${index + 1}`,
        fullName: `Test Player ${index + 1}`,
        discord: `cftest_${code}_${index + 1}`.toLowerCase(),
        discordId: null,
        nationality: 'United States',
        faceit: `https://www.faceit.com/en/players/test${code}_${index + 1}`,
        hltv: '',
        steamId: `7656119${digits}${String(index + 1).padStart(6, '0')}`,
        faceitId: `00000000-0000-4000-8000-${digits}0000000${index + 1}`,
        dob: `200${index}-0${index + 1}-1${index}`
      }
    : null));
  return { team, players, paypalEmail: 'test-paypal@example.com', captainInput: '' };
}

// The questions a captain copies and sends to each player (📋 Questions for players), one per line
// as "Label: answer". The player fills them in and sends them back; the captain pastes the reply
// (📥 Paste player answers) and parsePlayerAnswers reads it. key: where the answer goes.
export const PLAYER_QUESTIONS = [
  { key: 'fullName', label: 'Full name', match: /^(full|real|legal)?\s*name$/i },
  { key: 'alias', label: 'IGN', match: /\b(ign|alias|in[\s-]?game|nick(name)?|gamertag)\b/i },
  { key: 'nationality', label: 'Nationality', match: /\b(nationality|country|nation)\b/i },
  { key: 'dob', label: 'Date of birth (MM/DD/YYYY)', match: /\b(birth|dob|birthday|born)\b/i },
  { key: 'discord', label: 'Discord username', match: /\bdiscord\b/i },
  { key: 'faceit', label: 'FACEIT profile link', match: /\bface\s*it\b/i },
  { key: 'hltv', label: 'HLTV profile link (or none)', match: /\bhltv\b/i },
  { key: 'steamId', label: 'SteamID64 (17 digits, from steamid.io)', match: /\bsteam/i },
  { key: 'twitter', label: 'Twitter / X (or none)', match: /\b(twitter|x)\b/i }
];

// The questions as one block to copy (a code block, so Discord shows a copy button).
export function playerQuestionsText(teamName = '', season = '') {
  const what = [season, teamName ? `registration for ${teamName}` : 'registration'].filter(Boolean).join(' ');
  return [
    `${what}: fill this in and send it back to your captain.`,
    '',
    ...PLAYER_QUESTIONS.map((question) => `${question.label}: `)
  ].join('\n');
}

// A player's filled-in questions, pasted -> { fullName, alias, nationality, dob, discord, faceit,
// hltv, steamId, twitter } (only the ones found). Reads "Label: answer" lines in any order, with an
// answer on the line under its label too; code blocks, bullets and bold are ignored.
export function parsePlayerAnswers(text = '') {
  const lines = String(text).split(/\r?\n/)
    .map((line) => line.replace(/`/g, '').replace(/\*\*|__/g, '').replace(/^\s*(?:[-*•>]|\d+[.)])\s*/, '').trim())
    .filter((line) => !/send it back to your captain/i.test(line));
  const answers = {};
  const questionOf = (label) => PLAYER_QUESTIONS.find((question) => question.match.test(label.replace(/\(.*?\)/g, '').trim()));
  for (let i = 0; i < lines.length; i += 1) {
    const found = lines[i].match(/^([^:]{1,60}?)\s*[:=\-–]\s*(.*)$/) || lines[i].match(/^([^:]{1,60}?):\s*$/);
    if (!found) continue;
    // "https://..." isn't a label.
    if (/^https?$/i.test(found[1].trim())) continue;
    const question = questionOf(found[1]);
    if (!question || question.key in answers) continue;
    let answer = String(found[2] || '').trim();
    if (!answer && lines[i + 1] && !(lines[i + 1].match(/^([^:]{1,60}?)\s*:/) && questionOf(lines[i + 1].split(':')[0]))) {
      answer = lines[i + 1];
      i += 1;
    }
    answers[question.key] = answer;
  }
  return answers;
}

// --- Settings (/cf registration) -----------------------------------------------------------------

// A time in Discord's own format: each person sees it in their time zone, with a countdown.
export const discordTime = (ms) => `<t:${Math.floor(ms / 1000)}:F> (<t:${Math.floor(ms / 1000)}:R>)`;
const opensMs = (settings) => Date.parse(settings?.opensAt || '');
// When sign-ups stop: closesAt (a date and time, Eastern), or the end of an older closesOn day.
export function closesMs(settings = {}) {
  const at = Date.parse(settings?.closesAt || '');
  if (Number.isFinite(at)) return at;
  return settings?.closesOn ? easternTimeToMs(settings.closesOn, '23:59') + 59_999 : NaN;
}
// "Dec 19, 2026, 11:59 PM ET": the closing time as staff and teams read it.
const closesText = (settings) => (settings?.closesAt ? formatEastern(settings.closesAt) : `end of ${formatLongDate(settings.closesOn)} ET`);

// Open or closed right now, and why not. Before the opening time (opensAt) it's `upcoming`: the
// panel is up but its button is off. After the closing time sign-ups stop.
export function registrationState(settings = {}, now = Date.now()) {
  if (!settings?.season) return { open: false, reason: "Registration isn't open." };
  if (!settings.open) return { open: false, reason: `${settings.season} registration is closed.` };
  if (now < opensMs(settings)) {
    return { open: false, upcoming: true, opensMs: opensMs(settings), reason: `${settings.season} registration opens ${discordTime(opensMs(settings))}.` };
  }
  if (now > closesMs(settings)) {
    return { open: false, reason: settings.closesAt ? `${settings.season} registration closed ${formatEastern(settings.closesAt)}.` : `${settings.season} registration closed on ${formatLongDate(settings.closesOn)}.` };
  }
  return { open: true, reason: null };
}

// When sign-ups stop, as staff type it (Eastern time): "1/15 11:59pm", or a date alone for the end
// of that day (11:59 PM). -> ms, or null.
export function parseClosesAt(text, now = Date.now()) {
  const value = String(text || '').trim();
  if (!value) return null;
  const today = easternDateKey(new Date(now));
  const dateOnly = parseSeasonDate(value.replace(/\s*\b(et|est|edt|eastern)\b\.?$/i, '').trim(), { defaultYear: Number(today.slice(0, 4)), after: today });
  if (dateOnly) return easternTimeToMs(dateOnly, '23:59');
  return parseOpensAt(value, now);
}

// When sign-ups start, as staff type it (Eastern time): "1/5 7pm", "Jan 5, 2027 at 7:30 PM ET",
// "2027-01-05 19:00". A date alone means midnight at its start. -> ms, or null.
export function parseOpensAt(text, now = Date.now()) {
  const value = String(text || '').trim().replace(/\s*\b(et|est|edt|eastern)\b\.?$/i, '').replace(/\s+at\s+/i, ' ').trim();
  const today = easternDateKey(new Date(now));
  const dateOf = (part) => parseSeasonDate(part, { defaultYear: Number(today.slice(0, 4)), after: today });
  const split = value.match(/^(.*?)[\s,]+(\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?)$/i);
  if (split) {
    const date = dateOf(split[1]);
    const time = parseSeasonTime(split[2]);
    if (date && time) return easternTimeToMs(date, time);
  }
  const date = dateOf(value);
  return date ? easternTimeToMs(date, '00:00') : null;
}

// The settings after the setup (or openSeason): only the options given change, "none" clears
// one. options: { season, fee, paymentLink, opens, closes, seasonStarts, sheetUrl, cap, reviewChannelId, rulesUrl, vrsUrl,
// vrsDate, teamListUrl, rosterUrl }.
export function planRegistrationSettings(existing = {}, options = {}, { now = Date.now() } = {}) {
  const next = { ...existing };
  const errors = [];
  if (options.season) next.season = String(options.season).trim().replace(/\s+/g, ' ').slice(0, 60);
  if (!next.season) errors.push('Give `season:` (e.g. Crossfire Season 8). It is kept for next time.');
  if (options.fee != null) next.fee = clearWord(options.fee) ? '' : String(options.fee).trim().slice(0, 100);
  for (const [key, label] of [['paymentLink', 'payment_link'], ['rulesUrl', 'rules'], ['vrsUrl', 'vrs_standings'], ['teamListUrl', 'team_list'], ['rosterUrl', 'roster_tab']]) {
    if (options[key] == null) continue;
    if (clearWord(options[key])) next[key] = '';
    else if (isLink(options[key])) next[key] = String(options[key]).trim();
    else errors.push(`\`${label}:\` must be a full link starting with https:// (or none to clear it).`);
  }
  if (options.closes != null) {
    if (clearWord(options.closes)) {
      next.closesAt = null;
      next.closesOn = null;
    } else {
      const ms = parseClosesAt(options.closes, now);
      if (ms == null) errors.push(`Couldn't read \`closes:\` "${options.closes}". Try 1/15 11:59pm (Eastern time), or 1/15 for the end of that day.`);
      else if (ms <= now) errors.push(`\`closes:\` ${formatEastern(new Date(ms).toISOString())} is in the past.`);
      else {
        next.closesAt = new Date(ms).toISOString();
        next.closesOn = null;
      }
    }
  }
  // When the season starts: the bot switches roster changes to the season's Roster Tracking tab.
  if (options.seasonStarts != null) {
    if (clearWord(options.seasonStarts)) {
      next.seasonStartsAt = null;
    } else {
      const ms = parseOpensAt(options.seasonStarts, now);
      if (ms == null) errors.push(`Couldn't read \`season_starts:\` "${options.seasonStarts}". Try 1/20 7pm (Eastern time).`);
      else if (ms <= now) errors.push(`\`season_starts:\` ${formatEastern(new Date(ms).toISOString())} has already passed.`);
      else next.seasonStartsAt = new Date(ms).toISOString();
    }
  }
  // The registration spreadsheet (the season's tabs go there); blank = the bot's REGISTRATION_SPREADSHEET_ID.
  if (options.sheetUrl != null) {
    if (clearWord(options.sheetUrl)) {
      next.sheetUrl = '';
      next.spreadsheetId = null;
    } else if (spreadsheetIdFromUrl(options.sheetUrl)) {
      next.sheetUrl = String(options.sheetUrl).trim();
      next.spreadsheetId = spreadsheetIdFromUrl(options.sheetUrl);
    } else {
      errors.push('`sheet:` must be a Google Sheet link (https://docs.google.com/spreadsheets/d/…), or none to use the default.');
    }
  }
  // The date the VRS standings are read at ("VRS team as of …").
  if (options.vrsDate != null) {
    if (clearWord(options.vrsDate)) {
      next.vrsDate = null;
    } else {
      const key = parseSeasonDate(options.vrsDate, { defaultYear: Number(easternDateKey(new Date(now)).slice(0, 4)) });
      if (!key) errors.push(`Couldn't read \`vrs_date:\` "${options.vrsDate}". Try 1/5 or 1/5/2027.`);
      else next.vrsDate = key;
    }
  }
  if (options.opens != null) {
    if (clearWord(options.opens) || /^now$/i.test(String(options.opens).trim())) {
      next.opensAt = null;
    } else {
      const ms = parseOpensAt(options.opens, now);
      if (ms == null) errors.push(`Couldn't read \`opens:\` "${options.opens}". Try 1/5 7pm (Eastern time), or now to open sign-ups right away.`);
      else if (ms <= now) errors.push(`\`opens:\` ${formatEastern(new Date(ms).toISOString())} has already passed. Use now to open sign-ups right away.`);
      else next.opensAt = new Date(ms).toISOString();
    }
  }
  if (next.opensAt && opensMs(next) > now && opensMs(next) >= closesMs(next)) {
    errors.push(`Registration would open (${formatEastern(next.opensAt)}) after it closes (${closesText(next)}). Change \`opens:\` or \`closes:\`.`);
  }
  if (options.cap != null) {
    if (!/^\d+$/.test(String(options.cap).trim())) errors.push(`The team cap must be a number (0 or blank = no cap), not "${options.cap}".`);
    else next.cap = Number(options.cap) > 0 ? Math.min(512, Number(options.cap)) : null;
  }
  if (options.reviewChannelId) next.reviewChannelId = options.reviewChannelId;
  if (!next.reviewChannelId) errors.push('Give `review_channel:`, where staff review sign-ups. It is kept for next time.');
  return { ok: errors.length === 0, errors, settings: next, newSeason: Boolean(existing.season) && next.season !== existing.season };
}

export function settingsLines(settings = {}, now = Date.now()) {
  return [
    `**Season:** ${settings.season || 'not set'}`,
    `**Entry fee:** ${settings.fee || 'not shown'}`,
    `**Payment link:** ${settings.paymentLink || '⚠️ not set (needed to accept teams)'}`,
    `**Opens:** ${now < opensMs(settings) ? `${discordTime(opensMs(settings))}; the Register button is off until then` : 'right away'}`,
    `**Closes:** ${settings.closesAt || settings.closesOn ? closesText(settings) : 'no end date'}`,
    `**Season starts:** ${!settings.seasonStartsAt ? 'not set (roster changes stay on the current tab)' : gidFromUrl(settings.sheetUrl) === null ? `${discordTime(Date.parse(settings.seasonStartsAt))}; roster changes then use this season's Roster Tracking tab` : gidFromUrl(settings.rosterUrl) !== null ? `${discordTime(Date.parse(settings.seasonStartsAt))}; roster changes then use the roster changes tab you linked` : `${discordTime(Date.parse(settings.seasonStartsAt))} (nothing switches: link a roster changes tab in step 3)`}`,
    gidFromUrl(settings.sheetUrl) !== null
      ? `**Registration tab:** ${settings.sheetUrl} (every sign-up is written on this tab)`
      : `**Registration sheet:** ${settings.sheetUrl || 'the default one (REGISTRATION_SPREADSHEET_ID)'}`,
    `**Cap:** ${settings.cap ? `${settings.cap} teams` : 'none'}`,
    `**Review channel:** ${settings.reviewChannelId ? `<#${settings.reviewChannelId}>` : 'not set'}`,
    `**Rules:** ${settings.rulesUrl || 'not linked'}`,
    `**VRS standings:** ${settings.vrsUrl || 'not linked'}`,
    `**VRS date:** ${settings.vrsDate ? `${formatLongDate(settings.vrsDate)} (teams give their VRS team as of this date)` : 'not set'}`,
    ...(gidFromUrl(settings.sheetUrl) !== null || settings.rosterUrl ? [`**Roster changes tab:** ${settings.rosterUrl ? `${settings.rosterUrl}${gidFromUrl(settings.rosterUrl) !== null ? ' (paid teams are added here, with a ROSTER CHANGE HISTORY box)' : ' (link one tab: open it and copy the address bar, it ends in #gid=…)'}` : 'not linked (paid teams go on no roster tab)'}`] : []),
    `**Public team list:** ${settings.teamListUrl ? `${settings.teamListUrl}${gidFromUrl(settings.teamListUrl) !== null ? ' (every team is listed on this tab once it submits)' : spreadsheetIdFromUrl(settings.teamListUrl) ? ' (the public tab is written there)' : ''}` : 'not linked (the public tab goes on the registration sheet)'}`
  ];
}

// The spreadsheet in a Google Sheets link (…/spreadsheets/d/<id>/…), or null. A "Publish to web"
// link (…/d/e/2PACX…) has no spreadsheet id: it's only shown as a link.
export function spreadsheetIdFromUrl(url) {
  return String(url || '').match(/docs\.google\.com\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/)?.[1] || null;
}

// The tab a Google Sheet link points at ("…/edit?gid=0#gid=0" -> 0), or null for a link to the
// whole spreadsheet. A link to a tab means "use this tab as it is".
export function gidFromUrl(url) {
  if (!spreadsheetIdFromUrl(url)) return null;
  const gid = String(url).match(/[#?&]gid=(\d+)/)?.[1];
  return gid === undefined ? null : Number(gid);
}

// --- The setup panel (/cf registration on its own) ----------------------------------------------
// Staff set registration up with buttons and forms instead of typing options. The forms' boxes
// start filled in, and only the boxes staff change become options for planRegistrationSettings.

const easternInput = (ms) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'numeric', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true })
    .formatToParts(new Date(ms)).map((part) => [part.type, part.value]));
  return `${parts.month}/${parts.day}/${parts.year} ${parts.hour}:${parts.minute} ${parts.dayPeriod}`;
};
const slashDate = (key) => {
  const [year, month, day] = String(key).split('-').map(Number);
  return `${month}/${day}/${year}`;
};

// What the setup forms' boxes start with. A time already passed starts empty (nothing to keep).
export function setupFormValues(settings = {}, now = Date.now()) {
  return {
    season: settings.season || '',
    fee: settings.fee || '',
    paymentLink: settings.paymentLink || '',
    cap: settings.cap ? String(settings.cap) : '',
    opens: now < opensMs(settings) ? easternInput(opensMs(settings)) : '',
    closes: closesMs(settings) > now ? easternInput(closesMs(settings)) : '',
    seasonStarts: Date.parse(settings.seasonStartsAt || '') > now ? easternInput(Date.parse(settings.seasonStartsAt)) : '',
    sheetUrl: settings.sheetUrl || '',
    rulesUrl: settings.rulesUrl || '',
    vrsUrl: settings.vrsUrl || '',
    vrsDate: settings.vrsDate ? slashDate(settings.vrsDate) : '',
    teamListUrl: settings.teamListUrl || '',
    rosterUrl: settings.rosterUrl || ''
  };
}

// A setup form as sent -> options: only the boxes that changed. An emptied box clears its setting
// (an empty opening time means right away; the season can't be emptied).
export function setupOptionsFromForm(before = {}, typed = {}) {
  const options = {};
  for (const [key, value] of Object.entries(typed)) {
    const text = String(value ?? '').trim();
    if (text === String(before[key] ?? '').trim() || (key === 'season' && !text)) continue;
    options[key] = text || ({ opens: 'now', cap: '0' }[key] ?? 'none');
  }
  return options;
}

const SETTING_NAMES = {
  season: 'season', fee: 'fee', paymentLink: 'payment link', cap: 'cap', opensAt: 'opening time',
  closesOn: 'close date', closesAt: 'closing time', seasonStartsAt: 'season start', sheetUrl: 'registration sheet', reviewChannelId: 'review channel', rulesUrl: 'rules link', vrsUrl: 'VRS link', vrsDate: 'VRS date', teamListUrl: 'public team list', rosterUrl: 'roster changes tab'
};

// "VRS team (as of Jan 5, 2027)": the team form's VRS question, with the date set during setup.
export const vrsLabel = (settings = {}) => `VRS team${settings.vrsDate ? ` (as of ${formatLongDate(settings.vrsDate)})` : ''}`;
// What differs between two sets of settings, as words for staff: ['fee', 'opening time'].
export function settingsChanges(before = {}, after = {}) {
  return Object.entries(SETTING_NAMES).filter(([key]) => (before[key] || null) !== (after[key] || null)).map(([, name]) => name);
}

// --- The captain's form -------------------------------------------------------------------------

// The team details from the team form. The FACEIT link must be the team's page (it holds its ID).
export function validateTeam(input = {}) {
  const name = String(input.name || '').trim().replace(/\s+/g, ' ');
  const faceitTeamId = faceitTeamIdFromUrl(input.faceit);
  const vrsText = String(input.vrs || '').trim();
  const team = {
    name,
    faceitTeamId,
    faceitUrl: faceitTeamId ? `https://www.faceit.com/en/teams/${faceitTeamId}` : String(input.faceit || '').trim(),
    twitter: twitterLink(input.twitter),
    vrs: /^(n\/?a|none|no|-)$/i.test(vrsText) ? 'N/A' : vrsText
  };
  const errors = [];
  if (!name) errors.push('Team name is required.');
  else if (name.length > 60) errors.push('Team name is too long (60 characters at most).');
  if (!faceitTeamId) errors.push("Team FACEIT link must be your team's page, like `https://www.faceit.com/en/teams/…`.");
  if (!team.vrs) errors.push('VRS team is required: your team name in the VRS standings, or N/A if you are not ranked.');
  return { ok: errors.length === 0, errors, team };
}

export function validateEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(value || '').trim());
}

// A date of birth, as typed -> { ok: true, iso: '2007-03-14' }
// or { ok: false, error }. Month first like 03/14/2007 (or 3-14-2007, March 14 2007, 2007-03-14);
// day first only when that's the only way it makes sense (14/03/2007). Two-digit years are refused.
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
export function parseBirthDate(text, now = Date.now()) {
  const typed = String(text || '').trim();
  const shown = typed.replace(/`/g, "'").slice(0, 30);
  if (!typed) return { ok: false, error: "Date of birth is missing. Type it as MM/DD/YYYY, like 03/14/2007." };
  const month = (word) => MONTHS.indexOf(word.slice(0, 3).toLowerCase()) + 1;
  let parts = null;
  let m;
  if ((m = typed.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/))) parts = [+m[1], +m[2], +m[3]];
  else if ((m = typed.match(/^(\d{1,2})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{4})$/))) {
    const [a, b] = [+m[1], +m[2]];
    parts = a > 12 && b <= 12 ? [+m[3], b, a] : [+m[3], a, b];
  } else if ((m = typed.match(/^([a-z]{3,})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/i))) parts = [+m[3], month(m[1]), +m[2]];
  else if ((m = typed.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3,})\.?,?\s+(\d{4})$/i))) parts = [+m[3], month(m[2]), +m[1]];
  if (!parts) return { ok: false, error: `Date of birth \`${shown}\` isn't a date the bot can read. Type it as MM/DD/YYYY, like 03/14/2007.` };
  const [year, mon, day] = parts;
  const date = new Date(Date.UTC(year, mon - 1, day));
  if (!mon || date.getUTCFullYear() !== year || date.getUTCMonth() !== mon - 1 || date.getUTCDate() !== day) {
    return { ok: false, error: `Date of birth \`${shown}\` isn't a real date. Type it as MM/DD/YYYY, like 03/14/2007.` };
  }
  if (date.getTime() > now) return { ok: false, error: `Date of birth \`${shown}\` is in the future. Check the year.` };
  if (year < 1920) return { ok: false, error: `Date of birth \`${shown}\` is too long ago. Check the year.` };
  const pad = (n) => String(n).padStart(2, '0');
  return { ok: true, iso: `${year}-${pad(mon)}-${pad(day)}` };
}

// '2007-03-14' -> '03/14/2007' (what was typed, when it isn't a date).
export function birthDateText(value) {
  const m = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[2]}/${m[3]}/${m[1]}` : String(value || '');
}

// What a logo upload can't be, before it's downloaded: not a PNG, or too big. null when it's fine.
export function logoProblem(file = {}) {
  const type = String(file.contentType || '').split(';')[0].trim().toLowerCase();
  const name = String(file.name || '').toLowerCase();
  if (type ? type !== 'image/png' : !name.endsWith('.png')) return `The logo must be a PNG file (${LOGO_RULE}).`;
  if (Number(file.size) > LOGO_MAX_BYTES) return 'The logo is too big (8 MB at most).';
  return null;
}

// What's wrong with the downloaded logo (from readPng: { ok, width, height, corners }), as lines; []
// when it's fine. "Transparent background" means all four corners are see-through.
export function logoImageProblems(image = {}) {
  if (!image.ok) return [`The logo isn't a PNG the bot can read (${image.error || 'unknown problem'}). Export it again as a PNG (${LOGO_RULE}).`];
  const problems = [];
  if (image.width < LOGO_MIN || image.height < LOGO_MIN) {
    problems.push(`The logo is ${image.width} × ${image.height} pixels. It must be at least ${LOGO_MIN} × ${LOGO_MIN}.`);
  }
  if (image.corners && image.corners.some((alpha) => alpha > 25)) {
    problems.push("The logo's background isn't transparent: its corners are filled in. Remove the background and export it as a PNG with transparency.");
  }
  return problems;
}

// REGISTRATION_LOGO_FOLDER: a Drive folder link (or its ID), or a folder name the sheet script
// finds (or makes) in its account's Drive. -> { folderId, folderName }.
export const DEFAULT_LOGO_FOLDER = 'Crossfire Registration Logos';
export function logoFolder(setting) {
  const text = String(setting || '').trim();
  const id = text.match(/\/folders\/([A-Za-z0-9_-]{10,})/)?.[1] || (/^[A-Za-z0-9_-]{25,}$/.test(text) ? text : null);
  if (id) return { folderId: id, folderName: DEFAULT_LOGO_FOLDER };
  return { folderId: null, folderName: text || DEFAULT_LOGO_FOLDER };
}

// "Crossfire Season 8 - Team Name.png"
export function logoFileName(season, teamName) {
  const safe = (text) => String(text || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();
  return `${safe(season) || 'Registration'} - ${safe(teamName) || 'Team'}.png`;
}

export function teamDetailsDone(team = {}) {
  return Boolean(team.name && team.faceitTeamId && team.vrs);
}

// What's still needed before the draft can be submitted. A logo that couldn't be saved (the sheet
// script failed) doesn't hold anyone up: staff ask for it.
export function draftMissing(draft = {}) {
  const missing = [];
  const team = draft.team || {};
  if (!teamDetailsDone(team)) missing.push('team details');
  if (!team.logo && !team.logoError) missing.push('team logo');
  for (let index = 0; index < STARTER_COUNT; index += 1) {
    if (!draft.players?.[index]) missing.push(slotLabel(index));
  }
  return missing;
}

// What's wrong with the saved team details, in words a captain can act on (empty when nothing is).
// It stays on the form after they move on to the players, not just in the message after the form.
export function teamProblems(team = {}) {
  const problems = [];
  const typed = String(team.faceitUrl || '').replace(/`/g, "'").slice(0, 80);
  if (!team.name) problems.push('Team name is missing.');
  if (!team.faceitTeamId) {
    if (!typed) problems.push('Team FACEIT link is missing.');
    else if (faceitTeamIdFromUrl(typed)) problems.push(`There's no FACEIT team at \`${typed}\`. Check the link (open it in a browser to be sure).`);
    else problems.push(`Team FACEIT link \`${typed}\` isn't a FACEIT team page. Paste your team's page, like \`https://www.faceit.com/en/teams/…\`.`);
  }
  if (!team.vrs) problems.push('VRS team is missing: your team name in the VRS standings, or N/A if you are not ranked.');
  if (!team.logo && !team.logoError) problems.push('Team logo is missing.');
  return problems;
}

// Everything still in the way of submitting, in words (the team's problems, then empty starters).
export function draftProblems(draft = {}) {
  const problems = teamProblems(draft.team || {});
  const empty = [];
  for (let index = 0; index < STARTER_COUNT; index += 1) if (!draft.players?.[index]) empty.push(slotLabel(index));
  if (empty.length) problems.push(`${empty.join(', ')} ${empty.length === 1 ? 'is' : 'are'} still empty.`);
  return problems;
}

const discordKey = (player) => String(player?.discord || '').replace(/^@/, '').trim().toLowerCase();
const faceitKey =(player) => String(faceitNicknameFromUrl(player?.faceit) || '').toLowerCase();

// How two players are the same person: SteamID64, FACEIT account or Discord account.
export function samePlayerOn(a, b) {
  if (!a || !b) return [];
  const on = [];
  if (a.steamId && a.steamId === b.steamId) on.push('SteamID64');
  if (faceitKey(a) && faceitKey(a) === faceitKey(b)) on.push('FACEIT');
  if (a.discordId && b.discordId ? a.discordId === b.discordId : discordKey(a) && discordKey(a) === discordKey(b)) on.push('Discord');
  return on;
}

// The Discord box on a player's form: a username ("@BignTallMatt" -> bigntallmatt), or an ID or
// mention for someone already in the server. { ok, id } | { ok, username } | { ok: false, error }.
export function parseDiscordName(text) {
  const typed = String(text || '').trim();
  const shown = typed.replace(/`/g, "'").slice(0, 40);
  if (!typed) return { ok: false, error: 'Discord username is missing.' };
  const id = typed.match(/^(?:<@!?)?(\d{17,20})>?$/)?.[1];
  if (id) return { ok: true, id };
  const username = typed.replace(/^@/, '').replace(/#\d{1,4}$/, '').toLowerCase();
  if (!/^[a-z0-9_.]{2,32}$/.test(username)) {
    return { ok: false, error: `\`${shown}\` isn't a Discord username. Usernames have only letters, numbers, _ and . (it's under their name on their Discord profile, not their display name).` };
  }
  return { ok: true, username };
}

// A player in Discord text: a mention, or their username while they haven't joined the server.
export const playerMention = (player = {}) => (player.discordId ? `<@${player.discordId}>` : `@${player.discord || 'unknown'} (not in the Discord yet)`);

// The players of a registration who haven't joined the server yet (no Discord ID).
// The captain in Discord text: a mention, or their username while they haven't joined the server.
export const captainMention = (registration = {}) => (registration.captainId ? `<@${registration.captainId}>` : `@${registration.captainName || 'unknown'} (not in the Discord yet)`);

export const playersNotJoined = (registration = {}) => (registration.players || []).filter((player) => player && !player.discordId);

// Where else this player already is: another slot of the same draft, or another team's active
// registration this season. [{ teamName, label, alias, matchedOn, own }]
export function playerConflicts(player, { draftPlayers = [], index = -1, registrations = [], season = null, excludeId = null } = {}) {
  const found = [];
  draftPlayers.forEach((other, otherIndex) => {
    if (otherIndex === index) return;
    const on = samePlayerOn(player, other);
    if (on.length) found.push({ teamName: null, label: slotLabel(otherIndex), alias: other.alias, matchedOn: on, own: true });
  });
  for (const registration of registrations) {
    if (registration.id === excludeId || (season && registration.season !== season) || !ACTIVE_STATUSES.includes(registration.status)) continue;
    (registration.players || []).forEach((other, otherIndex) => {
      const on = samePlayerOn(player, other);
      if (on.length) found.push({ teamName: registration.team?.name, label: slotLabel(otherIndex), alias: other.alias, matchedOn: on, own: false });
    });
  }
  return found;
}

export function conflictLines(conflicts = []) {
  return conflicts.map((entry) => (entry.own
    ? `• Already on this roster as **${entry.label}** (${entry.alias}), same ${entry.matchedOn.join(' and ')}.`
    : `• Already on **${entry.teamName}**'s registration as ${entry.label} (${entry.alias}), same ${entry.matchedOn.join(' and ')}.`));
}

// Why this registration can't be added next to the season's others, or null.
export function registrationConflict(registrations = [], candidate) {
  const active = registrations.filter((entry) => entry.season === candidate.season && ACTIVE_STATUSES.includes(entry.status) && entry.id !== candidate.id);
  const mine = active.find((entry) => [entry.captainId, entry.registrantId].some((id) => id && (id === candidate.captainId || id === candidate.registrantId)));
  if (mine) return `${mine.captainId && mine.captainId === candidate.captainId ? 'That captain' : 'You'} already registered **${mine.team?.name}** (#${mine.number}) for ${candidate.season}.`;
  const sameName = active.find((entry) => teamKey(entry.team?.name) === teamKey(candidate.team?.name));
  if (sameName) return `A team called **${sameName.team.name}** is already registered for ${candidate.season}.`;
  const sameFaceit = candidate.team?.faceitTeamId && active.find((entry) => entry.team?.faceitTeamId === candidate.team.faceitTeamId);
  if (sameFaceit) return `That FACEIT team is already registered as **${sameFaceit.team.name}**.`;
  for (const player of (candidate.players || []).filter(Boolean)) {
    const clash = playerConflicts(player, { registrations: active, season: candidate.season })[0];
    if (clash) return `**${player.alias}** is already on **${clash.teamName}**'s registration (same ${clash.matchedOn.join(' and ')}).`;
  }
  return null;
}

// The registration made from a finished draft.
export function buildRegistration(draft, { captainId, captainName, registrantId, registrantName, guildId = null, nowIso = new Date().toISOString() }) {
  const team = draft.team || {};
  return {
    season: draft.season,
    status: 'waitlist',
    guildId,
    captainId,
    captainName,
    registrantId,
    registrantName,
    team: {
      name: team.name,
      faceitUrl: team.faceitUrl,
      faceitTeamId: team.faceitTeamId,
      faceitName: team.faceitName || null,
      twitter: team.twitter || '',
      vrs: team.vrs,
      logo: team.logo || '',
      logoId: team.logoId || null,
      logoError: Boolean(!team.logo && team.logoError)
    },
    players: SLOT_LABELS.map((_, index) => {
      const player = draft.players?.[index];
      if (!player) return null;
      const { fromFaceit, ...rest } = player;
      return rest;
    }),
    paypalEmail: String(draft.paypalEmail || '').trim(),
    agreements: { rules: true, fee: true },
    submittedAt: nowIso
  };
}

const playerName = (player) => `${player.alias}${player.fullName ? ` (${player.fullName})` : ''}`;

// The captain's form: everything filled in so far, and what's still needed.
export function wizardView(draft = {}, settings = {}) {
  const team = draft.team || {};
  const missing = draftMissing(draft);
  const teamLines = teamDetailsDone(team)
    ? [
        `**${team.name}**${team.faceitName && teamKey(team.faceitName) !== teamKey(team.name) ? ` (FACEIT: ${team.faceitName})` : ''}`,
        `FACEIT: ${team.faceitUrl}`,
        `VRS: ${team.vrs}${team.twitter ? ` · Twitter: ${team.twitter}` : ''}`,
        team.logo ? 'Logo: ✅ uploaded' : team.logoError ? "Logo: ⚠️ couldn't be saved (you can still submit; staff will ask for it)" : 'Logo: not uploaded yet'
      ]
    : team.name || team.faceitUrl || team.vrs
      ? [
          `**${team.name || 'No name yet'}**`,
          ...teamProblems(team).map((problem) => `⚠️ ${problem}`),
          'Press **Team details** to fix it.'
        ]
      : ['Not filled in yet. Press **Team details**.'];
  const slotLines = SLOT_LABELS.map((label, index) => {
    const player = draft.players?.[index];
    // What was saved is shown, so the captain can check it before submitting.
    if (player) return `**${label}** · ${playerName(player)} · ${playerMention(player)} · ${player.nationality || 'no nationality'}${player.dob ? ` · born ${birthDateText(player.dob)}` : ''} · SteamID64 ${player.steamId || 'missing'}${player.hltv ? '' : ' · no HLTV'}`;
    return `**${label}** · —${slotRequired(index) ? '' : ' (optional)'}`;
  });
  const anyPlayer = SLOT_LABELS.some((label, index) => draft.players?.[index]);
  const description = [
    '**Team**',
    ...teamLines,
    '',
    '**Roster** (5 starters; subs and coach are optional)',
    ...slotLines,
    '',
    settings.vrsUrl ? `VRS standings: ${settings.vrsUrl}` : null,
    "A player who isn't in this Discord yet can still be added by username: they get their roles when they join.",
    anyPlayer ? 'Something wrong with a player? Pick them again under **Add or edit a player**: both pages open filled in.' : null,
    missing.length ? `**Still needed:** ${missing.join(', ')}` : '✅ Everything is in. Press **Review & submit**.',
    '-# Your answers are saved as you go. Close this and press Register again any time to carry on.'
  ].filter((line) => line !== null).join('\n');
  return {
    title: `📝 ${settings.season || 'Team'} registration`,
    description: description.slice(0, 4096),
    complete: missing.length === 0,
    // Review & submit turns on once the starters are in; pressing it says what else is missing.
    startersIn: Array.from({ length: STARTER_COUNT }, (_, index) => draft.players?.[index]).every(Boolean),
    teamDone: teamDetailsDone(team),
    slotOptions: SLOT_LABELS.map((label, index) => {
      const player = draft.players?.[index];
      return {
        label: (player ? `${label} · ${player.alias}` : `${label} · empty`).slice(0, 100),
        description: player ? 'Edit this player' : slotRequired(index) ? 'Required' : 'Optional',
        value: String(index)
      };
    }),
    removeOptions: SLOT_LABELS
      .map((label, index) => ({ label, index, player: draft.players?.[index] }))
      .filter((entry) => entry.player)
      .map((entry) => ({ label: `${entry.label} · ${entry.player.alias}`.slice(0, 100), value: String(entry.index) }))
  };
}

// The links captains need, as buttons (text inside Discord's pop-up forms can't be clicked). The
// panel also links the public team list (`panel`); the captain's form has no room for it.
export function registrationLinks(settings = {}, { panel = false } = {}) {
  return [['Rules', settings.rulesUrl], ['VRS standings', settings.vrsUrl], ...(panel ? [['Registered teams', settings.teamListUrl]] : [])]
    .filter(([, url]) => isLink(url))
    .map(([label, url]) => ({ label, url: String(url).trim() }));
}

// --- Sheet tabs -------------------------------------------------------------------------------

// Each season has three tabs on the registration spreadsheet: every sign-up for staff, the public
// list (no Discord, SteamID64, full names, emails or dates of birth), and the season's Roster
// Tracking tab (paid teams, then roster changes).
export function seasonTabNames(season) {
  const base = String(season || 'Season').replace(/[[\]*?/\\:]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 70);
  return { registrations: `${base} Registrations`, public: `${base} Registrations (Public)`, roster: `${base} Roster Tracking` };
}

export const registrationSheetName = (season) => seasonTabNames(season).registrations;

// "Dec 6, 2026, 9:30 PM ET".
export function formatEastern(iso) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return '';
  return `${new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(iso))} ET`;
}

// A time as the sheet shows it, Eastern: "12/07/2026 12:59 PM" (the header says EST).
export function formatEasternShort(iso) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return '';
  return new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: '2-digit', day: '2-digit', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(iso)).replace(',', '');
}

// A link for the sheet: { text, url } (the script writes the text hyperlinked), or what was typed
// when it isn't a link.
function sheetLink(value, text) {
  const typed = String(value || '').trim();
  const url = /^https?:\/\/\S+$/i.test(typed) ? typed : /^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+\/\S*$/i.test(typed) ? `https://${typed}` : '';
  return url ? { text: text || url.replace(/^https?:\/\/(www\.)?/i, ''), url } : typed;
}

// An email address as a link showing `text` (EMAIL, PAYPAL): { text, url: 'mailto:…' }, or '' for none.
function emailLink(address, text) {
  const email = String(address || '').trim();
  return /^[^\s@]+@[^\s@]+$/.test(email) ? { text, url: `mailto:${email}` } : email;
}

// The slot labels in column A, as on Roster Tracking ("Starter 1:").
const BLOCK_SLOT_LABELS = SLOT_LABELS.map((label) => `${label}:`);
// The registrations tab (A-L): "Team #4" in A1, the team's columns B-H (Roster Tracking's, without
// Abbreviation), then Status, Applied EST, PayPal Email and the team's FACEIT ID; the player rows are
// Roster Tracking's A-I, then Discord ID, DOB and the player's FACEIT ID.
export const REGISTRATION_TEAM_COLUMNS = ['Status', 'Applied EST', 'PayPal Email', 'FACEIT ID'];
const REGISTRATION_PLAYER_COLUMNS = ['Discord ID', 'DOB', 'FACEIT ID'];
const REGISTRATION_WIDTH = 8 + REGISTRATION_TEAM_COLUMNS.length;
const statusLabel = (registration) => (registration.status ? STATUS_INFO[registration.status]?.label || registration.status : '');

// One team's block on the registrations tab (staff only): 11 rows like a Roster Tracking block,
// with the registration's own columns after H. Each cell is text or { text, url }. key is "Team #4"
// in A1 of the block (keyOnHeader: the row above Team Info), which is how the script finds the
// block again. With no registration: the labels only (a new tab's first block).
export function registrationBlock(registration, { linkLabel = '…' } = {}) {
  const r = registration || {};
  const team = r.team || {};
  const pad = (row) => [...row, ...Array(REGISTRATION_WIDTH - row.length).fill('')];
  const logo = team.logo ? sheetLink(team.logo, 'Logo') : team.logoError ? 'Not saved: ask the captain' : '';
  const rows = [
    pad([`Team #${r.number === undefined || r.number === null ? '' : r.number}`, 'Team', 'Captain', 'Twitter', 'FACEIT', 'HLTV', 'VRS', 'Logo', ...REGISTRATION_TEAM_COLUMNS]),
    pad([
      'Team Info', team.name || '', r.captainName || '', sheetLink(team.twitter), sheetLink(team.faceitUrl, 'faceit.com/...'), '', team.vrs || '', logo,
      statusLabel(r).toUpperCase(),
      formatEasternShort(r.submittedAt),
      emailLink(r.paypalEmail, 'PAYPAL'),
      team.faceitTeamId || ''
    ]),
    pad(['Player Info', 'IGN', 'Discord', 'Twitter', 'FACEIT', 'HLTV', 'Nationality', 'SteamID64', 'Full Name', ...REGISTRATION_PLAYER_COLUMNS]),
    ...BLOCK_SLOT_LABELS.map((label, index) => {
      const p = r.players?.[index] || {};
      return pad([label, p.alias || '', p.discord || '', sheetLink(p.twitter, linkLabel), sheetLink(p.faceit, linkLabel), sheetLink(p.hltv, linkLabel), p.nationality || '', p.steamId || '', p.fullName || '', p.discordId || '', birthDateText(p.dob), p.faceitId || '']);
    })
  ];
  // The Status cell (I on the Team Info row) turns green once the team has paid.
  return { key: rows[0][0], keyColumn: 1, keyOnHeader: true, rows, statusColumn: 9, statusColor: r.status === 'paid' ? PAID_GREEN : null };
}

// One paid team's block on the season's roster tab staff made (S8 Roster changes), in the new
// look: "Team #4" in A1, then a Roster Tracking block, so roster changes work on it (team in B,
// captain's Discord username in C, team FACEIT in E; the players in B-I). No private registration
// columns: only what roster changes edit. key: "Team #4", found again like the registrations tab.
export function rosterBlock(registration, { linkLabel = '…' } = {}) {
  const r = registration || {};
  const team = r.team || {};
  const rows = [
    [`Team #${r.number === undefined || r.number === null ? '' : r.number}`, 'Team', 'Captain', 'Twitter', 'FACEIT', 'HLTV', 'VRS', 'Logo', ''],
    ['Team Info', team.name || '', r.captainName || '', sheetLink(team.twitter), sheetLink(team.faceitUrl, 'faceit.com/...'), '', team.vrs || '', team.logo ? sheetLink(team.logo, 'Logo') : '', ''],
    ['Player Info', 'IGN', 'Discord', 'Twitter', 'FACEIT', 'HLTV', 'Nationality', 'SteamID64', 'Full Name'],
    ...BLOCK_SLOT_LABELS.map((label, index) => {
      const p = r.players?.[index] || {};
      return [label, p.alias || '', p.discord || '', sheetLink(p.twitter, linkLabel), sheetLink(p.faceit, linkLabel), sheetLink(p.hltv, linkLabel), p.nationality || '', p.steamId || '', p.fullName || ''];
    })
  ];
  return { key: rows[0][0], keyColumn: 1, keyOnHeader: true, rows };
}

// Where the ROSTER CHANGE HISTORY box goes on that tab: column L (the blocks are A-I, then the black
// column J and an empty K), 6 columns wide like Roster Tracking's.
export const ROSTER_HISTORY_COLUMN = 12;

// Google Sheets' "light green 2".
export const PAID_GREEN = '#b7e1cd';

// The look of every team block on tabs staff made (S8 Registration, Season 8 Public Record): white,
// bold, centred cells with black borders; column A (the labels) blue; the player header row orange;
// a black row under each block and a black column after it.
export const SHEET_LOOK = { cell: '#ffffff', label: '#4a86e8', playerHeader: '#ff9900', divider: '#000000', border: '#000000' };

// Shown on the public tab: everyone who signed up and hasn't been declined or withdrawn.
export const PUBLIC_STATUSES = ['waitlist', 'accepted', 'paid'];

// One team's block on the public tab (columns A-I): no Discord, SteamID64, full names, emails or
// dates of birth. The captain is shown by their IGN when they're on the roster.
export function publicRegistrationBlock(registration, { linkLabel = '…' } = {}) {
  const r = registration || {};
  const team = r.team || {};
  const captain = (r.players || []).find((player) => player && (player.discordId && r.captainId ? player.discordId === r.captainId : discordKey(player) && discordKey(player) === discordKey({ discord: r.captainName })));
  return [
    [`Team #${r.number === undefined || r.number === null ? '' : r.number}`, 'Team', 'Captain', 'Twitter', 'FACEIT', 'VRS', 'Logo', 'Status', 'Applied EST'],
    ['Team Info', team.name || '', captain?.alias || '', sheetLink(team.twitter), sheetLink(team.faceitUrl, 'faceit.com/...'), team.vrs || '', team.logo ? sheetLink(team.logo, 'Logo') : '', statusLabel(r), formatEasternShort(r.submittedAt)],
    ['Player Info', 'IGN', 'Twitter', 'FACEIT', 'HLTV', 'Nationality', '', '', ''],
    ...BLOCK_SLOT_LABELS.map((label, index) => {
      const p = r.players?.[index] || {};
      return [label, p.alias || '', sheetLink(p.twitter, linkLabel), sheetLink(p.faceit, linkLabel), sheetLink(p.hltv, linkLabel), p.nationality || '', '', '', ''];
    })
  ];
}

// The public tab (the public record) lists every team once it submits (waitlist, accepted, paid);
// a team that's declined or withdraws drops off.
export const PUBLIC_RECORD_STATUSES = PUBLIC_STATUSES;

// Every block on the public tab, in sign-up order (a block of labels when there are none yet).
export function publicRegistrationBlocks(registrations = [], options = {}) {
  const shown = registrations
    .filter((registration) => PUBLIC_RECORD_STATUSES.includes(registration.status))
    .sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
  return shown.length ? shown.map((registration) => publicRegistrationBlock(registration, options)) : [publicRegistrationBlock(null, options)];
}

// One line in the registrations tab's REGISTRATION LOG, e.g.
// "Dec 6, 2026, 9:30 PM ET · #3 Alpha Wolves · Applied · by alexcap".
const LOG_EVENTS = { submitted: 'Applied', accept: 'Accepted', paid: 'Paid', decline: 'Declined', withdraw: 'Withdrawn', reopen: 'Moved back to the waitlist' };
export function registrationLogLine(registration, event) {
  const what = LOG_EVENTS[event];
  if (!what || !registration) return '';
  const applied = event === 'submitted';
  const by = applied ? registration.registrantName : registration.statusChangedByName;
  return [
    formatEastern(applied ? registration.submittedAt : registration.statusChangedAt),
    `#${registration.number} ${registration.team?.name || ''}`.trim(),
    event === 'decline' && registration.declineReason ? `${what}: ${registration.declineReason}` : what,
    by ? `by ${by}` : ''
  ].filter(Boolean).join(' · ');
}

// The team's block for the Roster Tracking tab (once paid). The Captain cell holds the captain's
// Discord username, which is how Roster Change tickets find the captain's team.
export function rosterTeamFromRegistration(registration) {
  return {
    teamName: registration.team?.name || '',
    captain: registration.captainName || '',
    twitter: registration.team?.twitter || '',
    faceitUrl: registration.team?.faceitUrl || '',
    vrs: registration.team?.vrs === 'N/A' ? '' : registration.team?.vrs || '',
    logo: registration.team?.logo || '',
    players: SLOT_LABELS.map((_, index) => {
      const player = registration.players?.[index];
      if (!player) return {};
      return {
        alias: player.alias || '',
        discord: player.discord || '',
        twitter: player.twitter || '',
        faceit: player.faceit || '',
        hltv: player.hltv || '',
        nationality: player.nationality || '',
        steamId: player.steamId || '',
        fullName: player.fullName || ''
      };
    })
  };
}

// Players on the registration who aren't on the FACEIT team (Data API /teams/{id}) yet.
export function playersMissingFromFaceitTeam(players = [], faceitTeam = null) {
  if (!Array.isArray(faceitTeam?.members)) return [];
  const members = new Set(faceitTeam.members.map((member) => String(member.nickname || '').toLowerCase()));
  return players.filter(Boolean).filter((player) => faceitKey(player) && !members.has(faceitKey(player))).map((player) => player.alias);
}

// --- Cards and messages -----------------------------------------------------------------------

export function registrationCounts(registrations = [], season = null) {
  const counts = { total: 0, waitlist: 0, accepted: 0, paid: 0, declined: 0, withdrawn: 0 };
  for (const registration of registrations) {
    if (season && registration.season !== season) continue;
    if (counts[registration.status] !== undefined) counts[registration.status] += 1;
    if (ACTIVE_STATUSES.includes(registration.status)) counts.total += 1;
  }
  return counts;
}

export function registrationActions(status) {
  return STATUS_ACTIONS[status] || [];
}

const unix = (iso) => Math.floor(Date.parse(iso) / 1000);

function statusDetail(registration) {
  const by = registration.statusChangedBy ? ` by <@${registration.statusChangedBy}>` : '';
  const when = registration.statusChangedAt ? ` <t:${unix(registration.statusChangedAt)}:R>` : '';
  switch (registration.status) {
    case 'waitlist': return registration.statusChangedAt ? ` · moved back${by}${when}` : ` · submitted <t:${unix(registration.submittedAt)}:R>`;
    case 'accepted': return `${by}${when} · payment link sent`;
    case 'paid': return ` · marked${by}${when}`;
    case 'declined': return `${by}${when}${registration.declineReason ? ` · ${registration.declineReason}` : ''}`;
    case 'withdrawn': return ` by the captain${when}`;
    default: return '';
  }
}

// The staff review card. Emails and dates of birth stay on the sheet, never in Discord.
export function registrationCard(registration) {
  const info = STATUS_INFO[registration.status] || STATUS_INFO.waitlist;
  const team = registration.team || {};
  const link = (label, url) => (url ? `[${label}](${url})` : null);
  const rosterLines = SLOT_LABELS.map((label, index) => {
    const player = registration.players?.[index];
    if (!player) return slotRequired(index) ? `**${label}** · ⚠️ missing` : null;
    return [`**${label}** · ${link(player.alias, player.faceit) || player.alias}`, playerMention(player), player.fullName, player.nationality, link('HLTV', player.hltv) || 'no HLTV', link('Twitter', player.twitter)].filter(Boolean).join(' · ');
  }).filter(Boolean);
  const description = [
    `${info.emoji} **${info.label}**${statusDetail(registration)}`,
    '',
    `**Captain:** ${registration.captainId ? `<@${registration.captainId}> (${registration.captainName})` : captainMention(registration)}`,
    registration.registrantId ? `**Submitted by:** <@${registration.registrantId}> (${registration.registrantName})${registration.registrantId === registration.captainId ? ' · the captain' : ''}` : null,
    `**FACEIT team:** ${team.faceitUrl}${team.faceitName && teamKey(team.faceitName) !== teamKey(team.name) ? ` (named **${team.faceitName}** there)` : ''}`,
    `**VRS:** ${team.vrs || 'N/A'}${team.twitter ? ` · ${link('Twitter', team.twitter)}` : ''}`,
    team.logo ? `**Logo:** ${link('open', team.logo)}` : "**Logo:** ⚠️ couldn't be saved; ask the captain for it.",
    // Accepted: the captain was asked to write this in the PayPal note.
    registration.status === 'accepted' ? `**PayPal note to look for:** \`${paymentNote(registration)}\`` : null,
    '',
    '**Roster**',
    ...rosterLines,
    ...(registration.notes || []).map((note) => `\n⚠️ ${note}`),
    registration.sheet && !registration.sheet.ok ? `\n⚠️ Not on the registrations tab: ${registration.sheet.error || 'unknown error'}` : null,
    registration.sheet?.ok && registration.sheet.publicError ? `\n⚠️ The public registrations tab wasn't updated: ${registration.sheet.publicError}` : null,
    registration.status === 'paid' && registration.roster
      ? registration.roster.ok
        ? `\n📋 On the roster tab (row ${registration.roster.headerRow})${registration.roster.existing ? ', already there before' : ''}.`
        : `\n⚠️ Not added to the roster tab: ${registration.roster.error}. Add it by hand.`
      : null,
    '',
    '-# Emails, dates of birth, Discord IDs and SteamID64s are on the registrations tab.'
  ].filter((line) => line !== null).join('\n');
  return {
    title: `📝 #${registration.number} · ${team.name}`.slice(0, 256),
    description: description.slice(0, 4096),
    color: info.color,
    footer: `${registration.season} · ${registration.id}`,
    thumbnail: team.logoId ? `https://drive.google.com/thumbnail?id=${encodeURIComponent(team.logoId)}&sz=w256` : null
  };
}

// The registered teams on the panel (the Discord side of the public list): each team's status and
// name, in sign-up order, in up to three columns of 15. Declined and withdrawn teams aren't shown.
const TEAM_LIST_COLUMN = 15;
export function teamListFields(registrations = [], season = null) {
  const teams = registrations
    .filter((entry) => (!season || entry.season === season) && PUBLIC_STATUSES.includes(entry.status))
    .sort((a, b) => a.number - b.number);
  const title = `Registered teams (${teams.length}) · 💰 paid · ✅ accepted · 🕒 waitlist`;
  if (!teams.length) return [{ name: title, value: 'None yet.', inline: false }];
  const lines = teams.map((entry) => `${STATUS_INFO[entry.status].emoji} ${String(entry.team?.name || '?').replace(/([*_`~|>\\])/g, '\\$1')}`);
  const room = TEAM_LIST_COLUMN * 3;
  const shown = lines.length > room ? [...lines.slice(0, room - 1), `…and ${lines.length - room + 1} more`] : lines;
  const columns = [];
  for (let i = 0; i < shown.length; i += TEAM_LIST_COLUMN) columns.push(shown.slice(i, i + TEAM_LIST_COLUMN));
  return columns.map((column, i) => ({ name: i === 0 ? title : '​', value: column.join('\n').slice(0, 1024), inline: columns.length > 1 }));
}

// The public panel with the Register button. Before the opening time it says when sign-ups start
// (with a countdown) and the button is off, labelled with the time. `registrations` (the season's)
// make the list of registered teams under it.
export function panelCard(settings = {}, counts = {}, now = Date.now(), registrations = []) {
  const state = registrationState(settings, now);
  const showForm = state.open || Boolean(state.upcoming);
  const intro = [
    state.upcoming ? 'Captains: the button below turns on when registration opens. Then click it and fill out the form.' : 'Captains: click the button below and fill out the form.',
    settings.fee ? `Entry is **${settings.fee}**.` : null,
    'Staff review every sign-up; once your team is accepted you get the payment link by DM, and your spot is confirmed once payment is received.',
    settings.cap ? `Spots are limited to **${settings.cap} teams**.` : 'Spots are limited.'
  ].filter(Boolean).join(' ');
  const description = [
    intro,
    state.upcoming ? `\n🗓️ Registration opens **${discordTime(opensMs(settings))}**.` : null,
    showForm && (settings.closesAt || settings.closesOn) ? `${state.upcoming ? '' : '\n'}Registration closes **${closesText(settings)}**.` : null,
    settings.rulesUrl ? `**Rules:** ${settings.rulesUrl}` : null,
    showForm ? null : `\n🔒 ${state.reason}`
  ].filter((line) => line !== null).join('\n');
  // What the form asks for, like a sign-up sheet's questions (shown early so teams can get ready).
  const fields = [
    ...(showForm
      ? [
        { name: 'Team', value: `Name, FACEIT team link, Twitter / X, ${vrsLabel(settings)} and logo (${LOGO_RULE})`, inline: true },
        { name: 'Starting 5', value: 'For each: full name, IGN, nationality, date of birth, Discord, HLTV, FACEIT, SteamID64 and Twitter / X', inline: true },
        { name: 'Subs and coach', value: 'Up to 2 subs and a coach, or none', inline: true },
        { name: 'Good to know', value: "Players not in this Discord yet can still be added by their Discord username; they get their roles when they join. Each player is two short forms. Dates of birth and full names are only seen by staff, and your answers are saved as you go.", inline: false }
      ]
      : []),
    ...(settings.season ? teamListFields(registrations, settings.season) : [])
  ];
  return {
    title: `${settings.season || 'Team'} Registration`.slice(0, 256),
    description: description.slice(0, 4096),
    fields,
    color: state.open ? 0x5865f2 : state.upcoming ? 0xf1c40f : 0x95a5a6,
    footer: settings.cap ? `Teams paid: ${counts.paid || 0}/${settings.cap}` : `Teams paid: ${counts.paid || 0}`,
    open: state.open,
    upcoming: Boolean(state.upcoming),
    buttonLabel: state.upcoming ? `Opens ${formatEastern(settings.opensAt)}` : 'Register Your Team'
  };
}

// What the captain sees when they press Register again after submitting.
// What the captain writes in the PayPal note, so staff know whose payment it is: the team name and
// the captain's Discord ID (the submitter's while the captain isn't in the server).
// "Alpha Wolves - 200000000000000001"
export function paymentNote(registration = {}) {
  return `${String(registration.team?.name || '').replace(/`/g, "'")} - ${registration.captainId || registration.registrantId || ''}`;
}

// The line asking for it, ready to copy.
export function paymentNoteLine(registration = {}) {
  return `**In the PayPal note, write your team name and your Discord ID** so we know the payment is yours. Copy this: \`${paymentNote(registration)}\``;
}

export function captainStatusText(registration, settings = {}) {
  const team = `**${registration.team?.name}**`;
  const lines = {
    waitlist: `🕒 ${team} is on the waitlist for **${registration.season}** (#${registration.number}, submitted <t:${unix(registration.submittedAt)}:R>). Staff will review it; you'll get the payment link by DM when your team is accepted.`,
    accepted: `✅ ${team} is accepted into **${registration.season}**.${settings.paymentLink ? ` Pay the entry fee${settings.fee ? ` (${settings.fee})` : ''} here: ${settings.paymentLink}\n${paymentNoteLine(registration)}` : ''}\nYour spot is confirmed once payment is received.`,
    paid: `💰 ${team} is confirmed for **${registration.season}**.`
  };
  return [lines[registration.status] || `${team}: ${STATUS_INFO[registration.status]?.label || registration.status}.`, '', 'To change your roster or details, open a ticket.'].join('\n');
}

export function captainMessage(kind, registration, settings = {}) {
  const team = `**${registration.team?.name}**`;
  const season = `**${registration.season}**`;
  switch (kind) {
    case 'submitted':
      return `📝 ${team} is registered for ${season} (#${registration.number}) and is on the waitlist. Staff will review it, and when your team is accepted you'll get the payment link here.`;
    case 'accepted':
      return [
        `✅ ${team} has been accepted into ${season}!`,
        `Pay the entry fee${settings.fee ? ` (${settings.fee})` : ''} here: ${settings.paymentLink}`,
        paymentNoteLine(registration),
        'Your spot is confirmed once payment is received.'
      ].join('\n');
    case 'declined':
      return [`❌ ${team}'s registration for ${season} was declined.`, registration.declineReason ? `Reason: ${registration.declineReason}` : null, 'Questions? Open a ticket.'].filter(Boolean).join('\n');
    case 'paid':
      return `💰 Payment received: ${team} is confirmed for ${season}. See you in the server!`;
    default:
      return '';
  }
}

export function agreementOptions(settings = {}) {
  return [
    {
      value: 'rules',
      label: `My team and I understand the rules and guidelines of ${settings.season || 'the season'}`.slice(0, 100),
      description: settings.rulesUrl && settings.rulesUrl.length <= 100 ? settings.rulesUrl : undefined
    },
    {
      value: 'fee',
      label: `My team will pay the entry fee${settings.fee ? ` (${settings.fee})` : ''}`.slice(0, 100),
      description: "You're signing up for a waitlist spot; the payment link comes once you're accepted."
    }
  ].map(({ description, ...option }) => (description ? { ...option, description } : option));
}
