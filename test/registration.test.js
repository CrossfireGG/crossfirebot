import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  SHEET_LOOK,
  ROSTER_HISTORY_COLUMN,
  rosterBlock,
  agreementOptions,
  birthDateText,
  buildRegistration,
  draftMissing,
  draftProblems,
  emptyDraft,
  logoFileName,
  logoFolder,
  gidFromUrl,
  logoProblem,
  panelCard,
  parseBirthDate,
  parseClosesAt,
  parseOpensAt,
  planRegistrationSettings,
  playerConflicts,
  playersMissingFromFaceitTeam,
  publicRegistrationBlock,
  publicRegistrationBlocks,
  registrationActions,
  registrationCard,
  registrationConflict,
  registrationBlock,
  registrationCounts,
  registrationLogLine,
  registrationSheetName,
  registrationState,
  rosterTeamFromRegistration,
  seasonTabNames,
  settingsChanges,
  settingsLines,
  setupFormValues,
  setupOptionsFromForm,
  spreadsheetIdFromUrl,
  teamListFields,
  teamProblems,
  validateTeam,
  wizardView
} from '../src/registration.js';
import { fakeSpreadsheetApp, makeBook } from '../tools/fakeSpreadsheet.js';

const TEAM_ID = '0a1b2c3d-0000-4000-8000-00000000000a';
const NOW = Date.parse('2026-12-05T17:00:00Z'); // Dec 5, noon ET

const player = (n, extra = {}) => ({
  alias: `p${n}`,
  fullName: `Player ${n}`,
  discord: `user${n}`,
  discordId: `10000000000000000${n}`,
  nationality: 'United States',
  faceit: `https://www.faceit.com/en/players/p${n}`,
  hltv: '',
  twitter: '',
  steamId: `7656119800000000${n}`,
  ...extra
});

function fullDraft() {
  const draft = emptyDraft('Crossfire Season 8', 'u1');
  draft.team = { name: 'Alpha', faceitTeamId: TEAM_ID, faceitUrl: `https://www.faceit.com/en/teams/${TEAM_ID}`, vrs: 'N/A', twitter: '', logo: 'https://drive.google.com/file/d/LOGO/view', logoId: 'LOGO' };
  for (let i = 0; i < 5; i += 1) draft.players[i] = player(i + 1);
  draft.contactEmail = 'cap@example.com';
  draft.paypalEmail = 'pay@example.com';
  return draft;
}

test('registration settings: first open needs a season and a review channel; later opens change only what is given', () => {
  const first = planRegistrationSettings({}, { fee: '$200' }, { now: NOW });
  assert.equal(first.ok, false);
  assert.equal(first.errors.length, 2);
  const opened = planRegistrationSettings({}, { season: '  Crossfire   Season 8 ', reviewChannelId: '123456789012345678', fee: '$200 per team + $8 PayPal fee', paymentLink: 'https://paypal.me/crossfire', closes: '1/15', cap: 48 }, { now: NOW });
  assert.equal(opened.ok, true);
  assert.deepEqual(
    [opened.settings.season, opened.settings.closesAt, opened.settings.cap, opened.settings.paymentLink],
    ['Crossfire Season 8', '2027-01-16T04:59:00.000Z', 48, 'https://paypal.me/crossfire'],
    'a January close date in December is next year, and a date alone closes at 11:59 PM Eastern'
  );
  const later = planRegistrationSettings(opened.settings, { paymentLink: 'none', cap: 0 }, { now: NOW });
  assert.deepEqual([later.settings.paymentLink, later.settings.cap, later.settings.fee, later.newSeason], ['', null, '$200 per team + $8 PayPal fee', false]);
  assert.equal(planRegistrationSettings(opened.settings, { season: 'Crossfire Season 9' }, { now: NOW }).newSeason, true);
  assert.match(planRegistrationSettings(opened.settings, { closes: '12/1/2026' }, { now: NOW }).errors[0], /in the past/);
  assert.match(planRegistrationSettings(opened.settings, { rules: 'not a link', rulesUrl: 'www.x.com' }, { now: NOW }).errors[0], /https/);
});

test('registration is open until the end of the close date, Eastern', () => {
  const settings = { season: 'S8', open: true, closesOn: '2026-12-05' };
  assert.equal(registrationState(settings, Date.parse('2026-12-06T04:30:00Z')).open, true, '11:30 PM ET on the 5th');
  assert.match(registrationState(settings, Date.parse('2026-12-06T05:30:00Z')).reason, /closed on December 5, 2026/);
  assert.match(registrationState({ season: 'S8', open: false }).reason, /closed/);
  assert.equal(registrationState({}).open, false);
});

test('registration opening time: read in Eastern time, daylight saving included', () => {
  const jan5at7pm = Date.parse('2027-01-06T00:00:00Z'); // 7 PM EST
  assert.equal(parseOpensAt('1/5 7pm', NOW), jan5at7pm, 'a January date in December is next year');
  assert.equal(parseOpensAt('Jan 5, 2027 at 7:00 PM ET', NOW), jan5at7pm);
  assert.equal(parseOpensAt('2027-01-05 19:00', NOW), jan5at7pm);
  assert.equal(parseOpensAt('1/5/2027 7:30 p.m.', NOW), jan5at7pm + 30 * 60_000);
  assert.equal(parseOpensAt('1/5', NOW), Date.parse('2027-01-05T05:00:00Z'), 'a date alone is midnight at its start');
  assert.equal(parseOpensAt('Jan 5', NOW), Date.parse('2027-01-05T05:00:00Z'));
  assert.equal(parseOpensAt('6/1 7pm', NOW), Date.parse('2027-06-01T23:00:00Z'), '7 PM EDT in summer');
  assert.equal(parseOpensAt('12/7 9am', NOW), Date.parse('2026-12-07T14:00:00Z'));
  for (const bad of ['', '7pm', 'soon', '13/40 7pm', '1/5 25:00']) assert.equal(parseOpensAt(bad, NOW), null, bad);
});

test('registration settings: opens: sets when sign-ups start; now clears it; it must be ahead and before the close date', () => {
  const base = { season: 'Crossfire Season 8', reviewChannelId: '1', closesOn: '2027-01-15' };
  const set = planRegistrationSettings(base, { opens: '12/7 7pm' }, { now: NOW });
  assert.equal(set.ok, true);
  assert.equal(set.settings.opensAt, '2026-12-08T00:00:00.000Z');
  assert.equal(planRegistrationSettings(set.settings, { fee: '$200' }, { now: NOW }).settings.opensAt, '2026-12-08T00:00:00.000Z', 'kept until changed');
  assert.equal(planRegistrationSettings(set.settings, { opens: 'now' }, { now: NOW }).settings.opensAt, null);
  assert.equal(planRegistrationSettings(set.settings, { opens: 'none' }, { now: NOW }).settings.opensAt, null);
  assert.match(planRegistrationSettings(base, { opens: '12/5 9am' }, { now: NOW }).errors[0], /`opens:` Dec 5, 2026, 9:00 AM ET has already passed/);
  assert.match(planRegistrationSettings(base, { opens: 'whenever' }, { now: NOW }).errors[0], /Couldn't read `opens:` "whenever"/);
  assert.match(planRegistrationSettings(base, { opens: '1/20 7pm' }, { now: NOW }).errors[0], /would open \(Jan 20, 2027, 7:00 PM ET\) after it closes \(end of January 15, 2027 ET\)/, 'an older close date (a day) still counts');
  assert.match(planRegistrationSettings(set.settings, { closes: '12/6' }, { now: NOW }).errors[0], /after it closes/, 'moving the close date before the opening is caught too');
  // Last season's opening time, long past, doesn't get in the way.
  assert.equal(planRegistrationSettings({ ...base, opensAt: '2025-01-01T00:00:00.000Z' }, { closes: '12/20' }, { now: NOW }).ok, true);
});

test('registration settings: a closing time, the season start, and the registration sheet', () => {
  const base = { season: 'Crossfire Season 8', reviewChannelId: '1' };
  // A date and time closes then; a date alone at 11:59 PM that day (Eastern).
  assert.equal(new Date(parseClosesAt('1/15 6pm', NOW)).toISOString(), '2027-01-15T23:00:00.000Z');
  assert.equal(new Date(parseClosesAt('1/15', NOW)).toISOString(), '2027-01-16T04:59:00.000Z');
  assert.equal(parseClosesAt('whenever', NOW), null);
  const timed = planRegistrationSettings(base, { closes: '1/15 6pm' }, { now: NOW }).settings;
  assert.equal(timed.closesAt, '2027-01-15T23:00:00.000Z');
  assert.ok(settingsLines(timed, NOW).includes('**Closes:** Jan 15, 2027, 6:00 PM ET'));
  assert.equal(registrationState({ ...timed, open: true }, Date.parse('2027-01-15T22:59:00Z')).open, true, 'open until the minute');
  assert.equal(registrationState({ ...timed, open: true }, Date.parse('2027-01-15T23:01:00Z')).reason, 'Crossfire Season 8 registration closed Jan 15, 2027, 6:00 PM ET.');
  assert.match(panelCard({ ...timed, open: true }, {}, NOW).description, /Registration closes \*\*Jan 15, 2027, 6:00 PM ET\*\*\./);
  assert.match(planRegistrationSettings(base, { closes: '12/5 9am' }, { now: NOW }).errors[0], /`closes:` Dec 5, 2026, 9:00 AM ET is in the past/);
  assert.equal(planRegistrationSettings(timed, { closes: 'none' }, { now: NOW }).settings.closesAt, null);
  // The season start: when roster changes move to the season's Roster Tracking tab.
  const starts = planRegistrationSettings(base, { seasonStarts: '1/20 7pm' }, { now: NOW });
  assert.deepEqual([starts.ok, starts.settings.seasonStartsAt], [true, '2027-01-21T00:00:00.000Z']);
  assert.match(settingsLines(starts.settings, NOW).find((line) => line.startsWith('**Season starts:**')), /<t:1800489600:F>.*roster changes then use this season's Roster Tracking tab/);
  assert.equal(setupFormValues(starts.settings, NOW).seasonStarts, '1/20/2027 7:00 PM');
  assert.match(planRegistrationSettings(base, { seasonStarts: 'soon' }, { now: NOW }).errors[0], /Couldn't read `season_starts:` "soon"/);
  assert.match(planRegistrationSettings(base, { seasonStarts: '12/1' }, { now: NOW }).errors[0], /`season_starts:` .* has already passed/);
  assert.equal(planRegistrationSettings(starts.settings, { seasonStarts: 'none' }, { now: NOW }).settings.seasonStartsAt, null);
  // The registration sheet: a Google Sheet link, or the default.
  const link = 'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit#gid=0';
  const sheet = planRegistrationSettings(base, { sheetUrl: link }, { now: NOW }).settings;
  assert.deepEqual([sheet.sheetUrl, sheet.spreadsheetId], [link, '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789']);
  assert.match(planRegistrationSettings(base, { sheetUrl: 'https://example.com/sheet' }, { now: NOW }).errors[0], /`sheet:` must be a Google Sheet link/);
  assert.deepEqual(Object.values(planRegistrationSettings(sheet, { sheetUrl: 'none' }, { now: NOW }).settings).slice(-2), ['', null]);
  assert.deepEqual(settingsChanges(base, { ...base, ...sheet, seasonStartsAt: 'x', closesAt: 'y' }), ['closing time', 'season start', 'registration sheet']);
});

test('setup forms: boxes start filled in, and only the boxes changed become options', () => {
  const settings = { season: 'S8', fee: '$200', cap: 32, opensAt: '2026-12-08T00:00:00.000Z', closesOn: '2027-01-15', rulesUrl: 'https://rules.example' };
  const before = setupFormValues(settings, NOW);
  assert.deepEqual(before, { season: 'S8', fee: '$200', paymentLink: '', cap: '32', opens: '12/7/2026 7:00 PM', closes: '1/15/2027 11:59 PM', seasonStarts: '', sheetUrl: '', rulesUrl: 'https://rules.example', vrsUrl: '', vrsDate: '', teamListUrl: '', rosterUrl: '' });
  assert.equal(parseOpensAt(before.opens, NOW), Date.parse(settings.opensAt), 'the shown time reads back the same');
  const past = setupFormValues(settings, Date.parse('2027-02-01T00:00:00Z'));
  assert.deepEqual([past.opens, past.closes], ['', ''], 'times already passed start empty');
  assert.deepEqual(setupOptionsFromForm(before, { ...before }), {});
  assert.deepEqual(setupOptionsFromForm(before, { ...before, fee: '$250', opens: '', cap: '', rulesUrl: ' ', season: '' }), { fee: '$250', opens: 'now', cap: '0', rulesUrl: 'none' });
  assert.deepEqual(settingsChanges({ fee: '$200', cap: 32 }, { fee: '$250', cap: 32, opensAt: 'x' }), ['fee', 'opening time']);
  assert.match(planRegistrationSettings({ season: 'S8', reviewChannelId: '1' }, { cap: 'lots' }, { now: NOW }).errors[0], /team cap must be a number/);
  assert.equal(planRegistrationSettings({ season: 'S8', reviewChannelId: '1', cap: 32 }, { cap: '0' }, { now: NOW }).settings.cap, null);
  // The VRS date: teams give their VRS team as of it.
  const dated = planRegistrationSettings({ season: 'S8', reviewChannelId: '1' }, { vrsDate: '1/5/2027' }, { now: NOW }).settings;
  assert.deepEqual([dated.vrsDate, setupFormValues(dated, NOW).vrsDate], ['2027-01-05', '1/5/2027']);
  assert.ok(settingsLines(dated, NOW).includes('**VRS date:** January 5, 2027 (teams give their VRS team as of this date)'));
  assert.match(panelCard({ ...dated, open: true }, {}, NOW).fields[0].value, /VRS team \(as of January 5, 2027\) and logo \(PNG, at least 500 × 500 pixels, transparent background\)/);
  assert.equal(planRegistrationSettings(dated, { vrsDate: 'none' }, { now: NOW }).settings.vrsDate, null);
  assert.match(planRegistrationSettings(dated, { vrsDate: 'soon' }, { now: NOW }).errors[0], /Couldn't read `vrs_date:` "soon"/);
});

test('registration before its opening time: the panel is up with a countdown, the button is off', () => {
  const opensAt = '2026-12-08T00:00:00.000Z'; // Dec 7, 7 PM ET
  const unix = Date.parse(opensAt) / 1000;
  const settings = { season: 'S8', open: true, opensAt, closesOn: '2027-01-15', cap: 32 };
  const before = registrationState(settings, NOW);
  assert.deepEqual([before.open, before.upcoming, before.opensMs], [false, true, Date.parse(opensAt)]);
  assert.equal(before.reason, `S8 registration opens <t:${unix}:F> (<t:${unix}:R>).`);
  assert.equal(registrationState(settings, Date.parse(opensAt)).open, true, 'open at the minute');
  assert.equal(registrationState({ ...settings, open: false }, NOW).upcoming, undefined, 'closed by staff is closed');

  const panel = panelCard(settings, {}, NOW);
  assert.deepEqual([panel.open, panel.upcoming, panel.buttonLabel, panel.color], [false, true, 'Opens Dec 7, 2026, 7:00 PM ET', 0xf1c40f]);
  assert.ok(panel.description.startsWith('Captains: the button below turns on when registration opens.'));
  assert.ok(panel.description.includes(`🗓️ Registration opens **<t:${unix}:F> (<t:${unix}:R>)**.\nRegistration closes **end of January 15, 2027 ET**.`));
  assert.doesNotMatch(panel.description, /🔒/);
  assert.deepEqual(panel.fields.map((field) => field.name).slice(0, 4), ['Team', 'Starting 5', 'Subs and coach', 'Good to know'], 'teams can see what the form asks for and get ready');
  const after = panelCard(settings, {}, Date.parse(opensAt));
  assert.deepEqual([after.open, after.upcoming, after.buttonLabel], [true, false, 'Register Your Team']);
  assert.doesNotMatch(after.description, /opens/);

  assert.ok(settingsLines(settings, NOW).includes(`**Opens:** <t:${unix}:F> (<t:${unix}:R>); the Register button is off until then`));
  assert.ok(settingsLines(settings, Date.parse(opensAt)).includes('**Opens:** right away'));
  assert.ok(settingsLines({}, NOW).includes('**Opens:** right away'));
});

test('team details: the FACEIT link must be a team page; VRS N/A spellings are tidied', () => {
  const ok = validateTeam({ name: ' Alpha  Squad ', faceit: `https://www.faceit.com/en/teams/${TEAM_ID}/leagues`, twitter: '@alpha', vrs: 'n/a' });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.team, { name: 'Alpha Squad', faceitTeamId: TEAM_ID, faceitUrl: `https://www.faceit.com/en/teams/${TEAM_ID}`, twitter: 'https://x.com/alpha', vrs: 'N/A' });
  const bad = validateTeam({ name: '', faceit: 'https://www.faceit.com/en/players/someone', vrs: '' });
  assert.equal(bad.errors.length, 3);
});

test('logos: PNGs up to 8 MB, named after the season and team', () => {
  assert.equal(logoProblem({ contentType: 'image/png', size: 1000 }), null);
  assert.match(logoProblem({ contentType: 'application/pdf', size: 10 }), /must be a PNG file/);
  assert.match(logoProblem({ contentType: 'image/png', size: 9 * 1024 * 1024 }), /too big/);
  assert.equal(logoFileName('Crossfire Season 8', 'A/B: Team?'), 'Crossfire Season 8 - A B Team.png');
});

test('logos: REGISTRATION_LOGO_FOLDER is a Drive folder link, its ID, or a folder name', () => {
  const id = '1NFrLdnMxWHI-MIYhUGjeQk-qmDxZD814';
  assert.deepEqual(logoFolder(`https://drive.google.com/drive/u/1/folders/${id}`), { folderId: id, folderName: 'Crossfire Registration Logos' });
  assert.deepEqual(logoFolder(`https://drive.google.com/drive/folders/${id}?usp=sharing`), { folderId: id, folderName: 'Crossfire Registration Logos' });
  assert.deepEqual(logoFolder(id), { folderId: id, folderName: 'Crossfire Registration Logos' });
  assert.deepEqual(logoFolder('Season 8 Logos'), { folderId: null, folderName: 'Season 8 Logos' });
  assert.deepEqual(logoFolder(''), { folderId: null, folderName: 'Crossfire Registration Logos' });
});

test('sheet script: a logo goes in the folder given by ID, else the one with the name', () => {
  const folders = [{ id: 'season8folder', name: 'Season 8 Logos', files: [] }];
  const folderApi = (folder) => ({
    createFile: (blob) => { folder.files.push(blob.name); return { getId: () => `file${folder.files.length}`, getUrl: () => `https://drive.google.com/file/d/file${folder.files.length}/view`, setSharing: () => {} }; }
  });
  globalThis.DriveApp = {
    Access: { ANYONE_WITH_LINK: 'A' },
    Permission: { VIEW: 'V' },
    getFolderById: (id) => { const folder = folders.find((entry) => entry.id === id); if (!folder) throw new Error('No item with the given ID could be found, or you do not have permission to access it.'); return folderApi(folder); },
    getFoldersByName: (name) => { const list = folders.filter((entry) => entry.name === name); let i = 0; return { hasNext: () => i < list.length, next: () => folderApi(list[i++]) }; },
    createFolder: (name) => { const folder = { id: `made${folders.length}`, name, files: [] }; folders.push(folder); return folderApi(folder); }
  };
  globalThis.Utilities = { base64Decode: (text) => [...Buffer.from(text, 'base64')], newBlob: (bytes, mime, name) => ({ bytes, mime, name }) };
  globalThis.ContentService = { createTextOutput: (text) => ({ setMimeType: () => ({ text }), text }), MimeType: { JSON: 'json' } };
  const source = fs.readFileSync(new URL('../docs/schedule-log-apps-script.gs', import.meta.url), 'utf8');
  const { saveRegistrationLogo } = new Function(`${source}; return { saveRegistrationLogo };`)();
  const save = (body) => JSON.parse(saveRegistrationLogo({ mimeType: 'image/png', base64: Buffer.from('png').toString('base64'), ...body }).text);

  assert.equal(save({ fileName: 'A.png', folderId: 'season8folder', folderName: 'Crossfire Registration Logos' }).ok, true);
  assert.deepEqual(folders.map((folder) => [folder.name, folder.files]), [['Season 8 Logos', ['A.png']]], 'no folder made by name');
  const missing = save({ fileName: 'B.png', folderId: 'gone' });
  assert.deepEqual([missing.ok, missing.status], [false, 404]);
  assert.match(missing.error, /logo folder can't be opened/);
  assert.equal(save({ fileName: 'C.png', folderName: 'Crossfire Registration Logos' }).ok, true);
  assert.deepEqual(folders.at(-1), { id: 'made1', name: 'Crossfire Registration Logos', files: ['C.png'] });
});

test('the form lists what is still needed; a logo that could not be saved does not block it', () => {
  const draft = emptyDraft('S8', 'u1');
  assert.deepEqual(draftMissing(draft), ['team details', 'team logo', 'Starter 1', 'Starter 2', 'Starter 3', 'Starter 4', 'Starter 5']);
  const full = fullDraft();
  assert.deepEqual(draftMissing(full), []);
  assert.deepEqual(draftMissing({ ...full, team: { ...full.team, logo: '', logoError: true } }), []);
  const view = wizardView(full, { season: 'S8', vrsUrl: 'https://vrs.example' });
  assert.equal(view.complete, true);
  assert.equal(view.slotOptions.length, 8);
  assert.deepEqual(view.slotOptions.map((option) => option.description).slice(4, 6), ['Edit this player', 'Optional']);
  assert.equal(view.removeOptions.length, 5);
  assert.match(view.description, /VRS standings: https:\/\/vrs\.example/);
  assert.equal(view.startersIn, true);
  assert.deepEqual(draftProblems(full), []);

  // Five starters in, but the team FACEIT link was typed wrong: Review & submit is on, and the form
  // shows what was typed and why it isn't accepted (not "Not filled in yet").
  const typo = { ...full, team: { ...full.team, faceitTeamId: null, faceitUrl: 'asd' } };
  const typoView = wizardView(typo, { season: 'S8' });
  assert.deepEqual([typoView.complete, typoView.startersIn], [false, true]);
  assert.match(typoView.description, /⚠️ Team FACEIT link `asd` isn't a FACEIT team page/);
  assert.doesNotMatch(typoView.description, /Not filled in yet/);
  assert.deepEqual(draftProblems(typo), ["Team FACEIT link `asd` isn't a FACEIT team page. Paste your team's page, like `https://www.faceit.com/en/teams/…`."]);
  const gone = { ...full.team, faceitTeamId: null, faceitUrl: 'https://www.faceit.com/en/teams/0a1b2c3d-0000-4000-8000-00000000000a' };
  assert.match(teamProblems(gone)[0], /There's no FACEIT team at/);
  assert.deepEqual(draftProblems({ ...draft, team: full.team, players: [full.players[0]] }), ['Starter 2, Starter 3, Starter 4, Starter 5 are still empty.']);
  assert.equal(wizardView({ ...full, players: [full.players[0]] }).startersIn, false);
  assert.match(wizardView(draft).description, /Not filled in yet/);
});

test('a player can only be on one roster: same slot twice, or another team this season', () => {
  const draft = fullDraft();
  const twin = player(9, { steamId: draft.players[0].steamId });
  assert.deepEqual(playerConflicts(twin, { draftPlayers: draft.players, index: 5 }).map((entry) => [entry.label, entry.matchedOn]), [['Starter 1', ['SteamID64']]]);
  assert.deepEqual(playerConflicts(draft.players[0], { draftPlayers: draft.players, index: 0 }), [], 'editing a player is not a clash with itself');
  const other = { id: 'reg1', season: 'Crossfire Season 8', status: 'waitlist', team: { name: 'Beta' }, players: [player(7, { discordId: draft.players[2].discordId })] };
  const declined = { ...other, id: 'reg2', status: 'declined' };
  const lastSeason = { ...other, id: 'reg3', season: 'Crossfire Season 7' };
  const clashes = playerConflicts(draft.players[2], { registrations: [other, declined, lastSeason], season: 'Crossfire Season 8' });
  assert.deepEqual(clashes.map((entry) => [entry.teamName, entry.matchedOn]), [['Beta', ['Discord']]], 'declined teams and other seasons do not count');
});

test('a registration is refused for a second sign-up, a taken team name or FACEIT team, or a taken player', () => {
  const fields = { ...buildRegistration(fullDraft(), { captainId: 'c1', captainName: 'cap', registrantId: 'c1', registrantName: 'cap', nowIso: '2026-12-05T17:00:00.000Z' }) };
  assert.equal(fields.status, 'waitlist');
  assert.equal(fields.players.filter(Boolean).length, 5);
  assert.equal('fromFaceit' in fields.players[0], false);
  const existing = (patch) => ({ id: 'reg1', number: 1, season: 'Crossfire Season 8', status: 'waitlist', captainId: 'x', registrantId: 'x', team: { name: 'Other', faceitTeamId: 'other' }, players: [], ...patch });
  assert.equal(registrationConflict([existing({})], fields), null);
  assert.match(registrationConflict([existing({ captainId: 'c1', team: { name: 'Old' } })], fields), /already registered \*\*Old\*\* \(#1\)/);
  assert.match(registrationConflict([existing({ team: { name: 'ALPHA!' } })], fields), /team called \*\*ALPHA!\*\*/);
  assert.match(registrationConflict([existing({ team: { name: 'Renamed', faceitTeamId: TEAM_ID } })], fields), /FACEIT team is already registered/);
  assert.match(registrationConflict([existing({ players: [player(3)] })], fields), /\*\*p3\*\* is already on \*\*Other\*\*/);
  assert.equal(registrationConflict([existing({ captainId: 'c1', status: 'withdrawn' })], fields), null, 'a withdrawn sign-up frees everything');
});

// A sheet cell's text: a link cell is { text, url }.
const cellText = (cell) => (cell && typeof cell === 'object' ? cell.text : cell);

test("the registrations tab block: Roster Tracking's columns, then the registration's own with the times", () => {
  const registration = {
    ...buildRegistration(fullDraft(), { captainId: '200000000000000001', captainName: 'cap', registrantId: '200000000000000001', registrantName: 'cap', nowIso: '2026-12-05T17:00:00.000Z' }),
    id: 'reg1',
    number: 4,
    status: 'paid',
    acceptedAt: '2026-12-06T02:30:00.000Z',
    paidAt: '2026-12-07T15:05:00.000Z',
    statusChangedAt: '2026-12-07T15:05:00.000Z',
    statusChangedByName: 'staffer'
  };
  const block = registrationBlock(registration, { linkLabel: '…' });
  assert.equal(block.rows.length, 11, 'a Roster Tracking block');
  assert.ok(block.rows.every((row) => row.length === 12), 'A-L');
  const [header, team, players] = block.rows;
  assert.deepEqual(header, ['Team #4', 'Team', 'Captain', 'Twitter', 'FACEIT', 'HLTV', 'VRS', 'Logo', 'Status', 'Applied EST', 'PayPal Email', 'FACEIT ID'], 'Team # in A1, Roster Tracking\'s columns without Abbreviation, then the registration\'s');
  assert.deepEqual(players, ['Player Info', 'IGN', 'Discord', 'Twitter', 'FACEIT', 'HLTV', 'Nationality', 'SteamID64', 'Full Name', 'Discord ID', 'DOB', 'FACEIT ID']);
  assert.equal(team[11], TEAM_ID, "the team's FACEIT ID in L");
  assert.equal(registrationBlock({ ...registration, players: [{ ...registration.players[0], faceitId: '5ea07280-2399-4c7e-88ab-f2f7db0c449f' }] }).rows[3][11], '5ea07280-2399-4c7e-88ab-f2f7db0c449f', "a player's FACEIT ID in L");
  const at = (name) => cellText(team[header.indexOf(name)]);
  assert.deepEqual([team[0], at('Team'), at('Captain'), at('VRS')], ['Team Info', 'Alpha', 'cap', 'N/A']);
  assert.deepEqual(team[header.indexOf('FACEIT')], { text: 'faceit.com/...', url: `https://www.faceit.com/en/teams/${TEAM_ID}` });
  assert.deepEqual(team[header.indexOf('Logo')], { text: 'Logo', url: 'https://drive.google.com/file/d/LOGO/view' });
  assert.equal(at('Status'), 'PAID');
  assert.deepEqual([block.statusColumn, block.statusColor], [9, '#b7e1cd'], 'the Status cell (I) turns green once paid');
  assert.equal(registrationBlock({ ...registration, status: 'accepted' }).statusColor, null);
  assert.equal(at('Applied EST'), '12/05/2026 12:00 PM', 'when the team applied, Eastern');
  assert.deepEqual(team[header.indexOf('PayPal Email')], { text: 'PAYPAL', url: 'mailto:pay@example.com' }, 'a link that says PAYPAL');
  assert.ok(!JSON.stringify(block.rows).includes('cap@example.com'), 'no contact email column');
  assert.deepEqual([block.key, block.keyColumn, block.keyOnHeader], ['Team #4', 1, true], 'found again by Team #4 in A1');
  assert.equal(registrationBlock(null).rows[0][0], 'Team #', 'a blank block');
  const starter3 = block.rows[5];
  assert.deepEqual(starter3.slice(0, 3), ['Starter 3:', 'p3', 'user3']);
  assert.deepEqual(starter3[4], { text: '…', url: 'https://www.faceit.com/en/players/p3' });
  assert.deepEqual(starter3.slice(6, 10), ['United States', '76561198000000003', 'Player 3', '100000000000000003']);
  assert.deepEqual(block.rows[10].slice(0, 3), ['Coach:', '', ''], 'an empty slot');
  const blank = registrationBlock(null);
  assert.deepEqual(blank.rows.map((row) => row[0]), ['Team #', 'Team Info', 'Player Info', 'Starter 1:', 'Starter 2:', 'Starter 3:', 'Starter 4:', 'Starter 5:', 'Sub 1:', 'Sub 2:', 'Coach:'], 'labels only, for a new tab');
  assert.ok(blank.rows[1].slice(1).every((cell) => cell === ''));
  assert.equal(registrationSheetName('Crossfire: Season 8'), 'Crossfire Season 8 Registrations');
  assert.deepEqual(seasonTabNames('Crossfire Season 8'), { registrations: 'Crossfire Season 8 Registrations', public: 'Crossfire Season 8 Registrations (Public)', roster: 'Crossfire Season 8 Roster Tracking' });
});

test('the public tab: every team once it submits, in sign-up order, nothing private on it', () => {
  const signUp = (number, status, name, extra = {}) => ({
    ...buildRegistration({ ...fullDraft(), team: { ...fullDraft().team, name } }, { captainId: '100000000000000002', captainName: 'cap', registrantId: 'r', registrantName: 'cap', nowIso: '2026-12-05T17:00:00.000Z' }),
    id: `reg${number}`,
    number,
    status,
    ...extra
  });
  const all = [signUp(3, 'paid', 'Gamma'), signUp(1, 'paid', 'Alpha'), signUp(6, 'waitlist', 'Foxtrot'), signUp(2, 'declined', 'Beta', { declineReason: 'full' }), signUp(4, 'withdrawn', 'Delta'), signUp(5, 'accepted', 'Echo')];
  const blocks = publicRegistrationBlocks(all, { linkLabel: '…' });
  assert.deepEqual(blocks.map((block) => block[1][1]), ['Alpha', 'Gamma', 'Echo', 'Foxtrot'], 'waitlist, accepted and paid: not declined or withdrawn');
  const [header, team, players, starter1] = blocks[0];
  assert.deepEqual(header, ['Team #1', 'Team', 'Captain', 'Twitter', 'FACEIT', 'VRS', 'Logo', 'Status', 'Applied EST']);
  assert.deepEqual(blocks.map((block) => block[0][0]), ['Team #1', 'Team #3', 'Team #5', 'Team #6'], 'each team number in A1');
  assert.deepEqual([team[2], team[7], team[8]], ['p2', 'Paid', '12/05/2026 12:00 PM'], "the captain by their IGN, the status and when they applied");
  assert.deepEqual(players, ['Player Info', 'IGN', 'Twitter', 'FACEIT', 'HLTV', 'Nationality', '', '', '']);
  assert.deepEqual([starter1[0], starter1[1], starter1[5]], ['Starter 1:', 'p1', 'United States']);
  const text = JSON.stringify(blocks);
  for (const secret of ['user1', '100000000000000001', '76561198000000001', 'Player 1', 'cap@example.com', 'pay@example.com', 'full']) {
    assert.ok(!text.includes(secret), `${secret} isn't on the public tab`);
  }
  assert.equal(publicRegistrationBlock({ ...all[1], captainId: 'manager' })[1][2], '', "a captain who isn't playing has no IGN to show");
  assert.deepEqual(publicRegistrationBlocks([]).map((block) => block[1][0]), ['Team Info'], 'no teams yet: a block of labels');
});

test('the REGISTRATION LOG line: when, which team, what happened, who', () => {
  const registration = {
    number: 3,
    team: { name: 'Alpha Wolves' },
    registrantName: 'alexcap',
    submittedAt: '2026-12-07T02:30:00.000Z',
    statusChangedAt: '2026-12-08T18:00:00.000Z',
    statusChangedByName: 'staffer',
    declineReason: 'Roster is incomplete'
  };
  assert.equal(registrationLogLine(registration, 'submitted'), 'Dec 6, 2026, 9:30 PM ET · #3 Alpha Wolves · Applied · by alexcap');
  assert.equal(registrationLogLine(registration, 'accept'), 'Dec 8, 2026, 1:00 PM ET · #3 Alpha Wolves · Accepted · by staffer');
  assert.equal(registrationLogLine(registration, 'decline'), 'Dec 8, 2026, 1:00 PM ET · #3 Alpha Wolves · Declined: Roster is incomplete · by staffer');
  assert.equal(registrationLogLine(registration, 'reopen'), 'Dec 8, 2026, 1:00 PM ET · #3 Alpha Wolves · Moved back to the waitlist · by staffer');
  assert.equal(registrationLogLine(registration, 'edit'), '');
});

test('date of birth: typed many ways, saved one way; nonsense, the future and two-digit years refused', () => {
  for (const typed of ['03/14/2007', '3/14/2007', '3-14-2007', '03.14.2007', '2007-03-14', 'March 14, 2007', 'Mar 14 2007', '14 March 2007', '14/03/2007', ' 3 / 14 / 2007 ']) {
    assert.deepEqual(parseBirthDate(typed, NOW), { ok: true, iso: '2007-03-14' }, typed);
  }
  assert.equal(parseBirthDate('03/04/2007', NOW).iso, '2007-03-04', 'month first when either way works');
  assert.equal(parseBirthDate('', NOW).error, 'Date of birth is missing. Type it as MM/DD/YYYY, like 03/14/2007.');
  assert.match(parseBirthDate('03/14/07', NOW).error, /`03\/14\/07` isn't a date the bot can read\. Type it as MM\/DD\/YYYY/);
  assert.match(parseBirthDate('yesterday', NOW).error, /isn't a date the bot can read/);
  assert.match(parseBirthDate('02/30/2007', NOW).error, /`02\/30\/2007` isn't a real date/);
  assert.match(parseBirthDate('13/13/2007', NOW).error, /isn't a real date/);
  assert.match(parseBirthDate('01/01/2030', NOW).error, /is in the future/);
  assert.match(parseBirthDate('01/01/1900', NOW).error, /too long ago/);
  assert.equal(birthDateText('2007-03-14'), '03/14/2007');
  assert.equal(birthDateText('3/14'), '3/14', 'what was typed, when it is not a date');
  assert.equal(birthDateText(undefined), '');
});

test('dates of birth: on the form and the staff sheet, never on the staff card or the public tab', () => {
  const draft = fullDraft();
  draft.players[1] = player(2, { dob: '2007-03-14' });
  draft.players[2] = player(3, { hltv: 'https://www.hltv.org/player/3/p3', dob: '2006-01-02' });
  assert.match(wizardView(draft, {}).description, /\*\*Starter 2\*\* · p2 \(Player 2\) · [^\n]* · born 03\/14\/2007 · SteamID64 76561198000000002 · no HLTV\n/);
  const registration = { ...buildRegistration(draft, { captainId: 'c1', captainName: 'cap', registrantId: 'c1', registrantName: 'cap' }), id: 'reg1', number: 5 };
  const { rows } = registrationBlock(registration);
  const dobColumn = rows[2].indexOf('DOB');
  assert.equal(rows[4][dobColumn], '03/14/2007', 'Starter 2, on the registrations tab');
  assert.equal(rows[5][dobColumn], '01/02/2006', 'with an HLTV profile too');
  assert.ok(!JSON.stringify(publicRegistrationBlock(registration)).includes('2007'), 'never on the public tab');
  const card = registrationCard(registration).description;
  assert.match(card, /\*\*Starter 2\*\* · [^\n]* · no HLTV/);
  assert.match(card, /\*\*Starter 3\*\* · [^\n]* · \[HLTV\]\(https:\/\/www\.hltv\.org\/player\/3\/p3\)/);
  assert.doesNotMatch(card, /2007|03\/14|2006/, 'not in Discord');
  assert.match(card, /Emails, dates of birth, Discord IDs and SteamID64s are on the registrations tab/);
  assert.equal(rosterTeamFromRegistration(registration).players[1].dob, undefined, 'not on the roster tab');
});

test('the roster tab block: captain by Discord username, N/A VRS left empty, all eight slots', () => {
  const registration = buildRegistration(fullDraft(), { captainId: 'c1', captainName: 'capname', registrantId: 'c1', registrantName: 'capname' });
  const team = rosterTeamFromRegistration(registration);
  assert.deepEqual([team.teamName, team.captain, team.vrs, team.players.length], ['Alpha', 'capname', '', 8]);
  assert.deepEqual(team.players[0], { alias: 'p1', discord: 'user1', twitter: '', faceit: 'https://www.faceit.com/en/players/p1', hltv: '', nationality: 'United States', steamId: '76561198000000001', fullName: 'Player 1' });
  assert.deepEqual(team.players[7], {});
});

test('cards: buttons follow the status; the panel counts paid teams against the cap', () => {
  assert.deepEqual(registrationActions('waitlist'), ['accept', 'decline']);
  assert.deepEqual(registrationActions('accepted'), ['paid', 'decline']);
  assert.deepEqual(registrationActions('paid'), []);
  assert.deepEqual(registrationActions('withdrawn'), ['reopen']);
  const registration = { ...buildRegistration(fullDraft(), { captainId: 'c1', captainName: 'cap', registrantId: 'r1', registrantName: 'manager', nowIso: '2026-12-05T17:00:00.000Z' }), id: 'reg1', number: 4, notes: ['Not on the FACEIT team yet: p2'] };
  const card = registrationCard(registration);
  assert.equal(card.title, '📝 #4 · Alpha');
  assert.match(card.description, /Submitted by:\*\* <@r1> \(manager\)/);
  assert.match(card.description, /⚠️ Not on the FACEIT team yet: p2/);
  assert.doesNotMatch(card.description, /pay@example\.com|cap@example\.com/, 'emails stay on the sheet');
  assert.equal(card.thumbnail, 'https://drive.google.com/thumbnail?id=LOGO&sz=w256');
  const counts = registrationCounts([{ season: 'S8', status: 'paid' }, { season: 'S8', status: 'waitlist' }, { season: 'S8', status: 'declined' }, { season: 'S7', status: 'paid' }], 'S8');
  assert.deepEqual([counts.total, counts.paid, counts.waitlist], [2, 1, 1]);
  const panel = panelCard({ season: 'S8', open: true, cap: 48, fee: '$200', closesOn: '2027-01-15' }, counts, NOW);
  assert.equal(panel.footer, 'Teams paid: 1/48');
  assert.match(panel.description, /closes \*\*end of January 15, 2027 ET\*\*/);
  assert.ok(panel.description.includes('Entry is **$200**.') && panel.description.includes('Spots are limited to **48 teams**.'));
  assert.equal(panel.fields.length, 5, 'what the form asks for, and the registered teams');
  assert.ok(panel.fields.every((field) => field.name.length <= 256 && field.value.length <= 1024));
  assert.deepEqual(panelCard({ season: 'S8', open: false }, counts, NOW).fields.map((field) => field.name), ['Registered teams (0) · 💰 paid · ✅ accepted · 🕒 waitlist'], 'once closed, only the list');
  assert.equal(panelCard({ season: 'S8', open: false }, counts, NOW).open, false);
  for (const option of agreementOptions({ season: 'S'.repeat(120), fee: 'F'.repeat(120), rulesUrl: 'https://rules.example' })) {
    assert.ok(option.label.length <= 100 && (!option.description || option.description.length <= 100));
  }
});

test('the panel lists registered teams: status and name, in sign-up order, in columns', () => {
  const team = (number, status, name = `Team ${number}`) => ({ season: 'S8', number, status, team: { name } });
  const fields = teamListFields([team(2, 'paid', 'Bravo_Six'), team(1, 'waitlist', 'Alpha'), team(3, 'declined'), team(4, 'withdrawn'), team(5, 'accepted'), { ...team(6, 'paid'), season: 'S7' }], 'S8');
  assert.deepEqual(fields, [{ name: 'Registered teams (3) · 💰 paid · ✅ accepted · 🕒 waitlist', value: '🕒 Alpha\n💰 Bravo\\_Six\n✅ Team 5', inline: false }], 'declined, withdrawn and other seasons are left out');
  const many = teamListFields(Array.from({ length: 50 }, (_, i) => team(i + 1, 'waitlist')), 'S8');
  assert.equal(many.length, 3);
  assert.ok(many.every((field) => field.inline && field.value.split('\n').length <= 15 && field.value.length <= 1024));
  assert.equal(many[2].value.split('\n').at(-1), '…and 6 more');
  assert.equal(many[1].name, '​');
  assert.equal(spreadsheetIdFromUrl('https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/edit#gid=0'), '1AbCdEfGhIjKlMnOpQrStUvWxYz012345');
  assert.equal(spreadsheetIdFromUrl('https://docs.google.com/spreadsheets/d/e/2PACX-1vSomething/pubhtml'), null, 'a Publish to web link');
  assert.equal(spreadsheetIdFromUrl('https://example.com'), null);
});

test('players not on the FACEIT team yet', () => {
  const players = [player(1), player(2), null];
  assert.deepEqual(playersMissingFromFaceitTeam(players, { members: [{ nickname: 'P1' }] }), ['p2']);
  assert.deepEqual(playersMissingFromFaceitTeam(players, null), []);
});

// --- The sheet script's season tabs, on pretend spreadsheets ---------------------------------

const LOOK = { head: '#073763', info: '#cfe2f3', divider: '#434343' };
const SEASON = 'Crossfire Season 8';
const TABS = seasonTabNames(SEASON);

// The real script against two pretend spreadsheets: "tracking" with Roster Tracking as it is now
// (two teams, dividers, the ROSTER CHANGE HISTORY box in K-P), and an empty "rnr" (2027 RnR).
function seasonScript({ template = true } = {}) {
  const books = { tracking: makeBook('tracking'), rnr: makeBook('rnr') };
  globalThis.SpreadsheetApp = fakeSpreadsheetApp(books);
  globalThis.ContentService = { createTextOutput: (text) => ({ setMimeType: () => ({ text }), text }), MimeType: { JSON: 'json' } };
  const source = fs.readFileSync(new URL('../docs/schedule-log-apps-script.gs', import.meta.url), 'utf8');
  const fns = new Function(`${source}; return { setupRegistrationSeason, syncRegistration, addRosterTeam, rosterBlockRows_, rosterTabSetup, appendRosterHistory, findRosterPlayer };`)();
  const roster = books.tracking.insertSheet('Roster Tracking');
  ['Old Guard', 'Night Owls'].forEach((teamName, index) => {
    const start = 1 + index * 12;
    roster.getRange(start, 1, 11, 9).setValues(fns.rosterBlockRows_({ teamName, captain: `cap${index}`, players: [{ alias: `old${index}`, steamId: '76561198000000099', fullName: 'Old Player' }] }));
    roster.getRange(start, 1, 1, 9).setBackground(LOOK.head);
    roster.getRange(start + 1, 1, 1, 9).setBackground(LOOK.info);
    roster.getRange(start + 2, 1, 1, 9).setBackground(LOOK.head);
    roster.getRange(start + 11, 1, 1, 9).setBackground(LOOK.divider);
  });
  roster.getRange(1, 11).setValue('ROSTER CHANGE HISTORY');
  roster.getRange(1, 11, 1, 6).merge().setBackground(LOOK.head);
  for (let row = 2; row <= 24; row += 1) roster.getRange(row, 11, 1, 6).merge().setBackground(LOOK.info);
  roster.getRange(2, 11).setValue('Nov 16, 2026 · Old Guard · Added · old0 · Starter 1 · by cap0');
  const target = {
    spreadsheetId: 'rnr',
    templateSpreadsheetId: template ? 'tracking' : 'nowhere',
    templateSheetName: 'Roster Tracking',
    linkLabel: '…'
  };
  const call = (name, body) => JSON.parse(fns[name]({ ...target, ...body }).text);
  const setup = () => call('setupRegistrationSeason', {
    tabs: TABS,
    blank: { registrations: registrationBlock(null).rows, public: publicRegistrationBlocks([])[0] }
  });
  return { books, call, setup, fns, target };
}

const bg = (books, tab, r, c) => books.rnr.cell(tab, r, c)?.style?.bg || null;

test('sheet script: a new season gets its three tabs, copied from Roster Tracking and emptied', () => {
  const { books, setup } = seasonScript();
  const made = setup();
  assert.deepEqual(made.created, [TABS.registrations, TABS.public, TABS.roster]);
  assert.deepEqual(setup().existing, [TABS.registrations, TABS.public, TABS.roster], 'made once');
  assert.equal(books.tracking.text('Roster Tracking')[1][1], 'Old Guard', 'Roster Tracking itself is untouched');

  // The season's roster tab: one empty block, its look and the history box kept, its lines cleared.
  const roster = books.rnr.text(TABS.roster);
  assert.deepEqual(roster.map((row) => row[0]), ['', 'Team Info', 'Player Info', 'Starter 1:', 'Starter 2:', 'Starter 3:', 'Starter 4:', 'Starter 5:', 'Sub 1:', 'Sub 2:', 'Coach:']);
  assert.ok(roster.slice(3).every((row) => row.slice(1, 9).every((cell) => cell === '')), 'no players left');
  assert.equal(roster[1][1], '', 'no team');
  assert.equal(roster[0][10], 'ROSTER CHANGE HISTORY');
  assert.ok(roster.slice(1).every((row) => !row[10]), 'last season\'s lines are gone');
  assert.equal(books.rnr.getSheetByName(TABS.roster).getMaxRows(), 12, 'one block and its divider');
  assert.deepEqual([bg(books, TABS.roster, 1, 2), bg(books, TABS.roster, 12, 1)], [LOOK.head, LOOK.divider], 'the same look');

  // The registrations tab: the registration's columns J-K look like column I; the box moved to M.
  const regs = books.rnr.text(TABS.registrations);
  assert.deepEqual(regs[0].slice(7, 11), ['Logo', 'Status', 'Applied EST', 'PayPal Email']);
  assert.deepEqual(regs[2].slice(8, 11), ['Full Name', 'Discord ID', 'DOB']);
  assert.equal(regs[0][12], 'REGISTRATION LOG', 'where Roster Tracking has its history box (now M)');
  assert.deepEqual([bg(books, TABS.registrations, 1, 10), bg(books, TABS.registrations, 1, 11), bg(books, TABS.registrations, 2, 11)], [LOOK.head, LOOK.head, LOOK.info]);

  // The public tab: its own headers, no history box.
  const pub = books.rnr.text(TABS.public);
  assert.deepEqual(pub[0].slice(0, 9), ['Team #', 'Team', 'Captain', 'Twitter', 'FACEIT', 'VRS', 'Logo', 'Status', 'Applied EST']);
  assert.ok(pub.every((row) => row.slice(9).every((cell) => cell === '')), 'nothing after I');
  assert.equal(books.rnr.getSheetByName(TABS.public).getRange(1, 11).getMergedRanges().length, 0);
});

test('sheet script: sign-ups go in blocks with their times, the log gets a line, the public tab follows', () => {
  const { books, call, setup } = seasonScript();
  setup();
  const signUp = (number, name, status = 'waitlist', extra = {}) => ({
    ...buildRegistration({ ...fullDraft(), team: { ...fullDraft().team, name } }, { captainId: '100000000000000001', captainName: 'cap', registrantId: 'r', registrantName: `${name.toLowerCase()}cap`, nowIso: `2026-12-0${4 + number}T17:00:00.000Z` }),
    id: `reg${number}`,
    number,
    status,
    ...extra
  });
  const sync = (registration, all, event) => {
    const block = registrationBlock(registration);
    return call('syncRegistration', {
      sheetName: TABS.registrations,
      key: block.key,
      keyColumn: block.keyColumn,
      keyOnHeader: block.keyOnHeader,
      rows: block.rows,
      statusColumn: block.statusColumn,
      statusColor: block.statusColor,
      logLine: registrationLogLine(registration, event),
      publicSheetName: TABS.public,
      publicBlocks: publicRegistrationBlocks(all)
    });
  };
  const alpha = signUp(1, 'Alpha');
  const bravo = signUp(2, 'Bravo');
  assert.deepEqual([sync(alpha, [alpha], 'submitted').row, sync(bravo, [alpha, bravo], 'submitted').row], [2, 14], 'the first empty block, then a new one');
  let regs = books.rnr.text(TABS.registrations);
  assert.deepEqual([regs[0][0], regs[1][1], regs[1][8], regs[1][9]], ['Team #1', 'Alpha', 'WAITLIST', '12/05/2026 12:00 PM'], 'Team #, Team, Status, Applied EST');
  assert.deepEqual([regs[12][0], regs[13][1], regs[13][9]], ['Team #2', 'Bravo', '12/06/2026 12:00 PM']);
  assert.equal(books.rnr.cell(TABS.registrations, 4, 8).v, '76561198000000001', 'SteamID64 kept as text, every digit');
  assert.equal(books.rnr.cell(TABS.registrations, 4, 10).v, '100000000000000001', 'Discord ID too');
  assert.equal(books.rnr.link(TABS.registrations, 4, 5), 'https://www.faceit.com/en/players/p1');
  assert.deepEqual([bg(books, TABS.registrations, 13, 2), bg(books, TABS.registrations, 12, 1)], [LOOK.head, LOOK.divider], 'the new block and its divider look like the first');
  assert.deepEqual(regs.slice(1, 3).map((row) => row[12]), ['Dec 5, 2026, 12:00 PM ET · #1 Alpha · Applied · by alphacap', 'Dec 6, 2026, 12:00 PM ET · #2 Bravo · Applied · by bravocap'], 'REGISTRATION LOG');

  // Alpha is accepted, then Bravo declined: Alpha's own block is updated; Bravo drops off the public tab.
  const accepted = { ...alpha, status: 'accepted', acceptedAt: '2026-12-08T15:00:00.000Z', statusChangedAt: '2026-12-08T15:00:00.000Z', statusChangedByName: 'staffer' };
  assert.equal(sync(accepted, [accepted, bravo], 'accept').row, 2, 'found again by Team #1');
  const declined = { ...bravo, status: 'declined', declineReason: 'Full', statusChangedAt: '2026-12-08T16:00:00.000Z', statusChangedByName: 'staffer' };
  const last = sync(declined, [accepted, declined], 'decline');
  assert.deepEqual([last.row, last.logged], [14, true]);
  regs = books.rnr.text(TABS.registrations);
  assert.deepEqual([regs[1][8], regs[13][8]], ['ACCEPTED', 'DECLINED']);
  assert.equal(regs[4][12], 'Dec 8, 2026, 11:00 AM ET · #2 Bravo · Declined: Full · by staffer', 'the reason and who declined are in the log');
  assert.deepEqual(books.rnr.text(TABS.public).filter((row) => row[0] === 'Team Info').map((row) => row[1]), ['Alpha'], 'Bravo dropped off the public tab (its old block is cleared)');

  // Alpha pays: PAID in green on the registrations tab, and Paid on the public tab.
  const paid = { ...accepted, status: 'paid', paidAt: '2026-12-09T15:00:00.000Z', statusChangedAt: '2026-12-09T15:00:00.000Z' };
  assert.equal(sync(paid, [paid, declined], 'paid').row, 2);
  assert.deepEqual([books.rnr.text(TABS.registrations)[1][8], bg(books, TABS.registrations, 2, 9)], ['PAID', '#b7e1cd']);
  const pub = books.rnr.text(TABS.public);
  assert.deepEqual([pub[1][1], pub[1][2], pub[1][7], pub[1][8]], ['Alpha', 'p1', 'Paid', '12/05/2026 12:00 PM']);
  assert.equal(pub.length, 11, 'one team');
  assert.ok(!JSON.stringify(pub).includes('76561198000000001') && !JSON.stringify(pub).includes('cap@example.com'));
});

test('sheet script: a paid team goes on the season\'s roster tab, made from Roster Tracking if missing', () => {
  const { books, call } = seasonScript();
  const team = rosterTeamFromRegistration({ ...buildRegistration(fullDraft(), { captainId: 'c1', captainName: 'alphacap', registrantId: 'c1', registrantName: 'alphacap' }) });
  const added = call('addRosterTeam', { sheetName: TABS.roster, team });
  assert.deepEqual([added.ok, added.existing, added.headerRow], [true, false, 2], 'into the empty first block');
  const roster = books.rnr.text(TABS.roster);
  assert.deepEqual([roster[1][1], roster[1][2], roster[3][1]], ['Alpha', 'alphacap', 'p1']);
  assert.equal(roster[0][10], 'ROSTER CHANGE HISTORY', 'ready for roster changes');
  assert.equal(call('addRosterTeam', { sheetName: TABS.roster, team }).existing, true);
});

test('sheet script: a tab staff emptied completely starts again at the top', () => {
  const { books, call, setup } = seasonScript();
  setup();
  for (const name of [TABS.registrations, TABS.public]) {
    const tab = books.rnr.getSheetByName(name);
    tab.getRange(1, 1, tab.getMaxRows(), tab.getMaxColumns()).clear();
  }
  const registration = { ...buildRegistration(fullDraft(), { captainId: 'c1', captainName: 'cap', registrantId: 'c1', registrantName: 'cap' }), id: 'reg1', number: 1, status: 'paid' };
  const block = registrationBlock(registration);
  const result = call('syncRegistration', { sheetName: TABS.registrations, key: block.key, keyColumn: block.keyColumn, keyOnHeader: block.keyOnHeader, rows: block.rows, publicSheetName: TABS.public, publicBlocks: publicRegistrationBlocks([registration]) });
  assert.deepEqual([result.ok, result.row, result.publicError], [true, 2, undefined]);
  assert.deepEqual([books.rnr.text(TABS.registrations)[1][1], books.rnr.text(TABS.public)[1][1]], ['Alpha', 'Alpha']);
});

test('sheet script: tabs staff made, linked by their gid, are used as they are', () => {
  const { books, call } = seasonScript();
  const regTab = books.rnr.insertSheet('S8 Registration');
  const pubTab = books.rnr.insertSheet('Public Record');
  const signUp = (number, name, status) => ({ ...buildRegistration({ ...fullDraft(), team: { ...fullDraft().team, name } }, { captainId: 'c1', captainName: 'cap', registrantId: 'c1', registrantName: 'cap' }), id: `reg${number}`, number, status });
  const sync = (registration, all) => {
    const block = registrationBlock(registration);
    return call('syncRegistration', { sheetGid: regTab.getSheetId(), key: block.key, keyColumn: block.keyColumn, keyOnHeader: block.keyOnHeader, rows: block.rows, statusColumn: block.statusColumn, statusColor: block.statusColor, logLine: 'x', publicSheetGid: pubTab.getSheetId(), publicBlocks: publicRegistrationBlocks(all), look: SHEET_LOOK, publicLook: SHEET_LOOK });
  };
  const alpha = signUp(1, 'Alpha', 'waitlist');
  const bravo = signUp(2, 'Bravo', 'paid');
  assert.deepEqual([sync(alpha, [alpha]).row, sync(bravo, [alpha, bravo]).row], [2, 14], 'block after block on the empty tab');
  assert.deepEqual(books.rnr.sheets.map((sheet) => sheet.name), ['S8 Registration', 'Public Record'], 'no season tabs made');
  const regs = books.rnr.text('S8 Registration');
  assert.deepEqual([regs[0][0], regs[1][1], regs[1][8], regs[12][0], regs[13][1], regs[13][8]], ['Team #1', 'Alpha', 'WAITLIST', 'Team #2', 'Bravo', 'PAID']);
  assert.deepEqual([bg(books, 'S8 Registration', 2, 9), bg(books, 'S8 Registration', 14, 9)], [null, '#b7e1cd'], 'only the paid team is green');
  assert.deepEqual(books.rnr.text('Public Record').filter((row) => row[0] === 'Team Info').map((row) => row[1]), ['Alpha', 'Bravo'], 'every team that submitted');
  // Alpha pays later: green too, and on the public record in sign-up order.
  const alphaPaid = { ...alpha, status: 'paid' };
  assert.equal(sync(alphaPaid, [alphaPaid, bravo]).row, 2);
  assert.equal(bg(books, 'S8 Registration', 2, 9), '#b7e1cd');
  // Painted like staff's S8 sheet: blue labels, orange player header, white cells, black row and column after each block.
  const look = (tab, r, c) => bg(books, tab, r, c);
  assert.deepEqual([look('S8 Registration', 1, 1), look('S8 Registration', 1, 2), look('S8 Registration', 3, 1), look('S8 Registration', 3, 2), look('S8 Registration', 3, 12), look('S8 Registration', 5, 3)], ['#4a86e8', '#ffffff', '#4a86e8', '#ff9900', '#ff9900', '#ffffff']);
  assert.deepEqual([look('S8 Registration', 12, 1), look('S8 Registration', 12, 13), look('S8 Registration', 1, 13), look('S8 Registration', 24, 5), look('S8 Registration', 15, 2)], ['#000000', '#000000', '#000000', '#000000', '#ff9900'], 'the second block too');
  assert.equal(books.rnr.cell('S8 Registration', 14, 2).style.bold, true);
  assert.deepEqual([look('Public Record', 1, 1), look('Public Record', 3, 2), look('Public Record', 12, 10), look('Public Record', 13, 1)], ['#4a86e8', '#ff9900', '#000000', '#4a86e8']);
  assert.deepEqual(books.rnr.text('Public Record').filter((row) => row[0] === 'Team Info').map((row) => row[1]), ['Alpha', 'Bravo']);
  // A tab that was deleted: says so.
  const gone = call('syncRegistration', { sheetGid: 4242, key: '1', keyColumn: 9, rows: registrationBlock(alpha).rows });
  assert.equal(gone.ok, false);
  assert.match(gone.error, /registration tab \(gid 4242\) is not on the sheet any more/);
});

test('the roster changes block: the registration layout, with the columns roster changes read', () => {
  const registration = { ...buildRegistration(fullDraft(), { captainId: 'c1', captainName: 'alphacap', registrantId: 'c1', registrantName: 'alphacap' }), id: 'reg3', number: 3, status: 'paid' };
  const block = rosterBlock(registration);
  assert.deepEqual([block.key, block.keyColumn, block.keyOnHeader, block.rows.length], ['Team #3', 1, true, 11]);
  assert.deepEqual(block.rows[0], ['Team #3', 'Team', 'Captain', 'Twitter', 'FACEIT', 'HLTV', 'VRS', 'Logo', '']);
  assert.deepEqual([block.rows[1][0], block.rows[1][1], block.rows[1][2]], ['Team Info', 'Alpha', 'alphacap'], 'team in B, captain in C, like Roster Tracking');
  assert.deepEqual(block.rows[2], ['Player Info', 'IGN', 'Discord', 'Twitter', 'FACEIT', 'HLTV', 'Nationality', 'SteamID64', 'Full Name']);
  assert.deepEqual([block.rows[3][0], block.rows[3][1], block.rows[3][7]], ['Starter 1:', 'p1', fullDraft().players[0].steamId]);
  assert.ok(block.rows.every((row) => row.length === 9), 'A to I: the history box goes at L');
  assert.ok(!JSON.stringify(block).includes('paypal') && !JSON.stringify(block).includes('Status'), 'nothing from registration only');
  assert.equal(ROSTER_HISTORY_COLUMN, 12);
});

test('sheet script: the roster changes tab staff made gets the history box, paid teams, and roster change lines', () => {
  const { books, call, fns, target } = seasonScript();
  const tab = books.rnr.insertSheet('S8 Roster changes');
  const setup = (body = {}) => { const { status, ...result } = call('rosterTabSetup', { sheetGid: tab.getSheetId(), column: ROSTER_HISTORY_COLUMN, look: SHEET_LOOK, ...body }); return result; };
  assert.deepEqual(setup(), { ok: true, sheetName: 'S8 Roster changes', created: true });
  assert.equal(books.rnr.text('S8 Roster changes')[0][11], 'ROSTER CHANGE HISTORY', 'at L1');
  assert.deepEqual([bg(books, 'S8 Roster changes', 1, 12), bg(books, 'S8 Roster changes', 2, 12)], ['#4a86e8', '#ffffff']);
  assert.equal(books.rnr.cell('S8 Roster changes', 1, 12).style.bold, true);
  assert.deepEqual(setup(), { ok: true, sheetName: 'S8 Roster changes', created: false }, 'drawn once');
  // Paid teams: block after block, painted like the registration tab.
  const team = (number, name, cap) => ({ ...buildRegistration({ ...fullDraft(), team: { ...fullDraft().team, name } }, { captainId: 'c1', captainName: cap, registrantId: 'c1', registrantName: cap }), id: `reg${number}`, number, status: 'paid' });
  const add = (registration) => call('syncRegistration', { sheetGid: tab.getSheetId(), ...rosterBlock(registration), look: SHEET_LOOK });
  assert.deepEqual([add(team(2, 'Bravo', 'bravocap')).row, add(team(5, 'Echo', 'echocap')).row, add(team(2, 'Bravo', 'bravocap')).row], [2, 14, 2], 'the Team Info rows; the same block again when marked paid twice');
  const text = books.rnr.text('S8 Roster changes');
  assert.deepEqual([text[0][0], text[1][1], text[12][0], text[13][1]], ['Team #2', 'Bravo', 'Team #5', 'Echo']);
  assert.deepEqual([bg(books, 'S8 Roster changes', 1, 1), bg(books, 'S8 Roster changes', 3, 2), bg(books, 'S8 Roster changes', 12, 1)], ['#4a86e8', '#ff9900', '#000000']);
  assert.equal(text[0][11], 'ROSTER CHANGE HISTORY', 'the box is left alone');
  // Roster changes read it like Roster Tracking, and log in its box.
  const found = call('findRosterPlayer', { sheetName: 'S8 Roster changes', steamId: fullDraft().players[0].steamId });
  assert.deepEqual(found.matches.map((match) => [match.teamName, match.label, match.headerRow]), [['Bravo', 'Starter 1', 2], ['Echo', 'Starter 1', 14]]);
  for (const player of ['p6', 'p7']) {
    fns.appendRosterHistory({ ...target, sheetName: 'S8 Roster changes', whenText: 'Jan 21, 7:00 PM', requestedBy: 'bravocap' }, 'Bravo', [{ action: 'Added', player, spot: 'Sub 2' }]);
  }
  const lines = books.rnr.text('S8 Roster changes').slice(1, 4).map((row) => row[11]);
  assert.deepEqual(lines, ['Jan 21, 7:00 PM · Bravo · Added · p6 · Sub 2 · by bravocap', 'Jan 21, 7:00 PM · Bravo · Added · p7 · Sub 2 · by bravocap', '']);
  assert.equal(bg(books, 'S8 Roster changes', 3, 12), '#ffffff', 'the next line looks like the first');
  // A tab that was deleted: says so.
  const gone = setup({ sheetGid: 4242 });
  assert.equal(gone.ok, false);
  assert.match(gone.error, /roster changes tab \(gid 4242\) is not on the sheet any more/);
});

test('sheet links: a link to one tab carries its gid', () => {
  assert.equal(gidFromUrl('https://docs.google.com/spreadsheets/d/1uHrhvN_ezcWWQA7rBaE0t2AyFn5Ji5mzsrx9KKAP2-M/edit?gid=0#gid=0'), 0);
  assert.equal(gidFromUrl('https://docs.google.com/spreadsheets/d/1uHrhvN_ezcWWQA7rBaE0t2AyFn5Ji5mzsrx9KKAP2-M/edit#gid=123456789'), 123456789);
  assert.equal(gidFromUrl('https://docs.google.com/spreadsheets/d/1uHrhvN_ezcWWQA7rBaE0t2AyFn5Ji5mzsrx9KKAP2-M/edit'), null, 'the whole spreadsheet');
  assert.equal(gidFromUrl('https://example.com/?gid=4'), null, 'not a Google Sheet');
});

test('sheet script: without access to Roster Tracking the season tabs are made plain', () => {
  const { books, setup } = seasonScript({ template: false });
  assert.equal(setup().created.length, 3);
  assert.deepEqual(books.rnr.text(TABS.registrations)[0].slice(0, 11), ['Team #', 'Team', 'Captain', 'Twitter', 'FACEIT', 'HLTV', 'VRS', 'Logo', 'Status', 'Applied EST', 'PayPal Email']);
  assert.equal(books.rnr.text(TABS.registrations)[0][12], 'REGISTRATION LOG');
  assert.equal(books.rnr.text(TABS.roster)[1][0], 'Team Info');
});
