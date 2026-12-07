/**
 * CROSSFIRE schedule log — Google Apps Script web app.
 *
 * Writes confirmed match schedules into the "Game Schedules" tab of the
 * "CF Game and Staff Schedule" spreadsheet:
 *
 *   A DATE & TIME | B TEAM 1 | C VS | D TEAM 2 | E MATCH (FACEIT link) | F ROUND | G GROUP:
 *   H STREAM | I Stats Collected? | J–M staff checkboxes
 *
 * Column A holds a real date-and-time value (Eastern), shown as "Thu, Nov 12 · 9:30 PM ET", so the
 * tab sorts by it directly. Staff adding a row by hand can type e.g. "11/12/2026 9:30 PM" there.
 * Sheets set up with separate Date and TIME columns are converted once with combineDateAndTime()
 * (run it from the editor; it makes a backup copy of the tab first). Until then the web app
 * refuses to write, so the old layout is never written in the new shape.
 *
 * Actions, picked by `action` in the POST body:
 *   "schedule" (default)  fills columns A–G for a match. One row per match: a
 *                         reschedule updates the row whose FACEIT LINK matches. The FACEIT
 *                         LINK cell shows the word "Link", hyperlinked to the match page.
 *   "streamLink"          appends an approved caster's stream to the STREAM cell of
 *                         the row whose FACEIT LINK matches, one per line, shown as the channel
 *                         name hyperlinked to the stream. The column is found by
 *                         its header text, so it may be moved. Casters can only request
 *                         confirmed matches, so a missing row is reported as an error.
 *   "removeStreamLink"    takes one stream URL back out of that cell (caster withdrew or
 *                         staff revoked). Other links in the cell are kept.
 *                         Both stream link actions take an optional `row.highlight`:
 *                         "main" colours the row (A–M) as a main stream game, "community" as a
 *                         community cast, "none" clears the colour. The bot works out which.
 *   "matchResult"         writes the finished match's result (e.g. "Team won 13-7 (Mirage)")
 *                         into the "Result" column of the row whose FACEIT LINK matches. The
 *                         column is found by header and created after the last column if missing.
 *   "statsCollected"      ticks the "Stats Collected?" cell of that row (a checkbox if the
 *                         cell has one, otherwise ✅) once a caster's post-cast form is in.
 *   "availability"        reads the crew availability tabs (PROD SCHEDULE, Admin Schedule) and
 *                         returns each tab's cell text and background colours (read-only). The
 *                         bot works out who is free from the legend colours and cell text.
 *   "teamInfo"            reads the "Team Info" tab (read-only): every cell's text and the link
 *                         behind it (the HLTV / Liquipedia labels are links). Used in prep packs.
 *   "teamInfoUpdate"      writes one team's row on the "Team Info" tab (/crossfire teamnotes):
 *                         finds the row by team name (or adds one) and sets the given columns,
 *                         adding a column header if it is missing. Links are written as a label
 *                         ("HLTV") hyperlinked to the URL, like the rest of the tab.
 *   "postCastForms"       looks up which stream request IDs have a response in the
 *                         post-cast stats form's response sheet (read-only). The bot uses
 *                         this to block casters who skipped the form for their last cast.
 *   "casterApplications"  reads the Streaming Application form's response tab (read-only):
 *                         the header row and every row after `afterRow`. Without `afterRow`
 *                         it only returns where the tab ends, so the bot starts from there.
 *                         The bot posts each new application in the stream request channel.
 *   "rosterTeam"          reads one team's block on the roster tab (read-only): the
 *                         spreadsheet and tab come from the bot (`spreadsheetId`, `sheetName`).
 *                         Finds the team by FACEIT team ID (its Team Info FACEIT link), name, or
 *                         its captain (Discord username or IGN in the Captain cell).
 *   One-time (run from the editor, not called by the bot): previewRosterMigration() and
 *                         migrateRosterTracking() copy this season's teams from the old
 *                         "HLTV Tracking" tab into the new "Roster Tracking" layout.
 *   "rosterFindPlayer"    every roster slot (any team) holding a player, by SteamID64 / FACEIT / Discord
 *   "rosterApply"         applies a roster change from a Roster Change ticket as steps (write a
 *                         new player, clear, copy, swap rows), plus a line in a "CHANGES" column
 *                         if the tab has one, and one line per player in the "ROSTER CHANGE HISTORY"
 *                         box on the roster tab (or a "Roster History" tab if there's no box):
 *                         date · team · action · player (linked to FACEIT) · spot · by who.
 *                         Refuses if any row changed since it was read.
 *   "registrationSeason"  makes a season's three tabs on the registration spreadsheet (the ones
 *                         missing), copied from Roster Tracking so they look like it:
 *                         "<season> Registrations" (staff), "<season> Registrations (Public)" and
 *                         "<season> Roster Tracking". See "Team registration" below.
 *   "registrationSync"    writes one registration's block on "<season> Registrations" (found by its
 *                         Registration #, or the next empty block), a line in that tab's
 *                         REGISTRATION LOG (applied, accepted, paid ... with the time), and
 *                         rewrites the public tab. Discord IDs and SteamID64s are written as text.
 *   "registrationLogo"    saves a team's logo (sent as base64) in a Drive folder, viewable by link:
 *                         the folder body.folderId (REGISTRATION_LOGO_FOLDER as a folder link), else
 *                         one called body.folderName ("Crossfire Registration Logos" by default).
 *                         Needs Drive access: Google asks once, when this version is deployed.
 *   "rosterTabSetup"      gets the season's roster tab staff made (linked by its gid) ready: draws
 *                         its ROSTER CHANGE HISTORY box the first time, and says the tab's name.
 *   "rosterAddTeam"       adds a paid team's block (Team Info, Player Info, Starter 1-5, Sub 1-2,
 *                         Coach) to the roster tab, formatted like the first block, in the first
 *                         empty block or below the last one. A team already there is left alone.
 *                         A season's roster tab that isn't there yet is made like "registrationSeason".
 *
 * Everything else in columns H–M is left for staff and is never touched.
 * After every write the tab is sorted by column A (date and time).
 *
 * Setup: paste into the Apps Script project, set SHARED_SECRET, then
 *   Deploy > New deployment > Web app, Execute as: Me, Who has access: Anyone.
 * Copy the /exec URL into Railway as SCHEDULE_SHEET_WEBHOOK_URL and the secret as
 * SCHEDULE_SHEET_SECRET. After any edit: Deploy > Manage deployments > Edit > New version.
 */

const SHARED_SECRET = 'change-me-to-a-long-random-string';
// From the spreadsheet URL: https://docs.google.com/spreadsheets/d/<THIS PART>/edit
const SPREADSHEET_ID = '1I4lcVFTOG9C1ju_50YJHVi3TCe_694_vkKCxzIXeIso';
const SHEET_NAME = 'Game Schedules';

// Post-cast stats form responses ("CF Streams & Streamers" spreadsheet). The form has a
// required "Request ID" question that the bot pre-fills; its column appears in the
// response tab after the first submission that includes it.
const POST_CAST_SPREADSHEET_ID = '1rQGdrdrrbh94ZR_EL12uCqcQwHR6A4VR9SBDbjXGJZY';
const POST_CAST_SHEET_NAME = 'Season 7';

// Streaming Application form responses: the same spreadsheet, the tab with this gid (the number
// after "gid=" in its URL), so renaming the tab doesn't break it.
const APPLICATION_SPREADSHEET_ID = '1rQGdrdrrbh94ZR_EL12uCqcQwHR6A4VR9SBDbjXGJZY';
const APPLICATION_SHEET_GID = 37125937;
const APPLICATION_MAX_ROWS = 25;
const POST_CAST_REQUEST_ID_HEADER = 'Request ID';

// Crew availability tabs in this spreadsheet, read by the "availability" action.
const AVAILABILITY_TABS = ['PROD SCHEDULE', 'Admin Schedule'];
// Team links and notes for caster prep packs.
const TEAM_INFO_TAB = 'Team Info';

const DATE_TIME_HEADER = 'DATE & TIME';
const HEADERS = [
  DATE_TIME_HEADER, 'TEAM 1', '', 'TEAM 2', 'MATCH', 'ROUND', 'GROUP:',
  'STREAM', 'Stats Collected?', '', '', '', ''
];
const BOT_COLUMNS = 7; // A–G
const DATE_TIME_COLUMN = 1; // A
// How column A shows the date and time, e.g. "Thu, Nov 12 · 9:30 PM ET".
const DATE_TIME_FORMAT = 'ddd, mmm d "·" h:mm AM/PM "ET"';
// Match times are Eastern.
const SCHEDULE_TIME_ZONE = 'America/New_York';
const FACEIT_LINK_COLUMN = 5; // E
// Column E shows the word "Link", hyperlinked to the FACEIT match page.
const FACEIT_LINK_LABEL = 'Link';
// The stream column's header. 'STREAM' is current; 'Stream Link/s' is the older name.
const STREAM_LINK_HEADERS = ['STREAM', 'Stream Link/s'];
const DEFAULT_STREAM_LINK_COLUMN = 8; // H, used only if the header cannot be found
const HIGHLIGHT_COLUMNS = 13; // A–M
const RESULT_HEADER = 'Result';
const STATS_COLLECTED_HEADER = 'Stats Collected?';
const DEFAULT_STATS_COLLECTED_COLUMN = 9; // I, used only if the header cannot be found
// Row colours (Google Sheets palette): CROSSFIRE main stream games cornflower blue, community
// casts orange.
const HIGHLIGHT_COLORS = { main: '#4a86e8', community: '#ff9900', none: null };

// Opening the /exec URL in a browser should show "ok". Handy for checking the deployment.
function doGet() {
  return ContentService.createTextOutput('ok');
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (!body.secret || body.secret !== SHARED_SECRET) {
      return reply(401, { ok: false, error: 'bad secret' });
    }
    const action = body.action || 'schedule';
    if (action === 'postCastForms') return lookupPostCastForms(body.requestIds || []);
    if (action === 'casterApplications') return readCasterApplications(body.afterRow);
    if (action === 'rosterTeam') return readRosterTeam(body);
    if (action === 'rosterApply') return applyRosterOps(body);
    if (action === 'rosterFindPlayer') return findRosterPlayer(body);
    if (action === 'rosterAddTeam') return addRosterTeam(body);
    if (action === 'rosterTabSetup') return rosterTabSetup(body);
    if (action === 'registrationSeason') return setupRegistrationSeason(body);
    if (action === 'registrationSync') return syncRegistration(body);
    if (action === 'registrationLogo') return saveRegistrationLogo(body);
    if (action === 'availability') return readAvailability();
    if (action === 'teamInfo') return readTeamInfo();
    if (action === 'teamInfoUpdate') return updateTeamInfo(body.team, body.fields || {});
    const sheet = getOrCreateSheet();
    if (hasSeparateTimeColumn(sheet)) {
      return reply(409, { ok: false, error: 'the ' + SHEET_NAME + ' tab still has separate Date and TIME columns: run combineDateAndTime once in the Apps Script editor' });
    }
    if (action === 'schedule') return writeSchedule(sheet, body.row || {});
    if (action === 'streamLink') return writeStreamLink(sheet, body.row || {});
    if (action === 'removeStreamLink') return removeStreamLink(sheet, body.row || {});
    if (action === 'matchResult') return writeMatchResult(sheet, body.row || {});
    if (action === 'statsCollected') return markStatsCollected(sheet, body.row || {});
    return reply(400, { ok: false, error: 'unknown action: ' + action });
  } catch (error) {
    return reply(500, { ok: false, error: String(error) });
  } finally {
    lock.releaseLock();
  }
}

function writeSchedule(sheet, row) {
  const values = [
    scheduleCellValue(sheet, row),
    row.team1 || '',
    'VS',
    row.team2 || '',
    row.faceitLink || '',
    row.round || '',
    row.group || ''
  ];

  const existingRow = row.faceitLink ? findRowByFaceitLink(sheet, row.faceitLink) : 0;
  const targetRow = existingRow || sheet.getLastRow() + 1;
  sheet.getRange(targetRow, 1, 1, BOT_COLUMNS).setValues([values]);
  sheet.getRange(targetRow, DATE_TIME_COLUMN).setNumberFormat(DATE_TIME_FORMAT);
  setFaceitLinkCell(sheet, targetRow, row.faceitLink);

  sortByDate(sheet);
  const finalRow = row.faceitLink ? findRowByFaceitLink(sheet, row.faceitLink) : targetRow;
  return reply(200, { ok: true, row: finalRow, updated: Boolean(existingRow) });
}

// Appends an approved stream URL to the match's STREAM cell, one link per line.
function writeStreamLink(sheet, row) {
  const streamUrl = String(row.streamUrl || '').trim();
  if (!streamUrl) return reply(400, { ok: false, error: 'streamUrl is required' });
  if (!row.faceitLink) return reply(400, { ok: false, error: 'faceitLink is required to find the match row' });

  const targetRow = findRowByFaceitLink(sheet, row.faceitLink);
  if (!targetRow) {
    return reply(404, { ok: false, error: 'no row on the ' + SHEET_NAME + ' tab has FACEIT link ' + row.faceitLink });
  }

  const cell = sheet.getRange(targetRow, findStreamLinkColumn(sheet));
  const entries = readStreamLinks(cell);
  const alreadyThere = entries.some((entry) => sameStreamUrl(entry.url, streamUrl));
  if (!alreadyThere) entries.push({ label: '', url: streamUrl });
  writeStreamLinks(cell, entries);
  applyHighlight(sheet, targetRow, row.highlight);
  return reply(200, { ok: true, row: targetRow, duplicate: alreadyThere, links: entries.length });
}

// Removes one stream URL from the match's STREAM cell, keeping any others.
// A missing row is not an error here: there is nothing left to remove.
function removeStreamLink(sheet, row) {
  const streamUrl = String(row.streamUrl || '').trim();
  if (!streamUrl) return reply(400, { ok: false, error: 'streamUrl is required' });
  if (!row.faceitLink) return reply(400, { ok: false, error: 'faceitLink is required to find the match row' });

  const targetRow = findRowByFaceitLink(sheet, row.faceitLink);
  if (!targetRow) return reply(200, { ok: true, row: 0, removed: false, links: 0 });

  const cell = sheet.getRange(targetRow, findStreamLinkColumn(sheet));
  const entries = readStreamLinks(cell);
  const kept = entries.filter((entry) => !sameStreamUrl(entry.url, streamUrl));
  const removed = kept.length !== entries.length;
  if (removed) writeStreamLinks(cell, kept);
  applyHighlight(sheet, targetRow, row.highlight);
  return reply(200, { ok: true, row: targetRow, removed: removed, links: kept.length });
}

// --- STREAM cell: one line per stream, showing the channel name hyperlinked to it. ---

// Reads the cell back as [{ label, url }]: lines with a hyperlink, plain URLs (older rows) and
// any notes staff typed (url null, kept as they are).
function readStreamLinks(cell) {
  const rich = cell.getRichTextValue();
  const text = rich ? rich.getText() : String(cell.getValue() || '');
  const runs = rich ? rich.getRuns() : [];
  const entries = [];
  let offset = 0;
  text.split(/\r?\n/).forEach((line) => {
    const start = offset;
    const end = offset + line.length;
    offset = end + 1;
    const trimmed = line.trim();
    if (!trimmed) return;
    const run = runs.find((part) => part.getLinkUrl() && part.getStartIndex() < end && part.getEndIndex() > start);
    let url = run ? run.getLinkUrl() : null;
    if (!url && /^https?:\/\//i.test(trimmed)) url = trimmed;
    if (!url && /^(www\.)?(twitch\.tv|youtube\.com|kick\.com)\//i.test(trimmed)) url = 'https://' + trimmed;
    entries.push({ label: trimmed, url: url });
  });
  return entries;
}

// Writes the entries back, one per line: links as the channel name, hyperlinked; notes as typed.
function writeStreamLinks(cell, entries) {
  if (!entries.length) {
    cell.clearContent();
    return;
  }
  const labels = entries.map((entry) => (entry.url ? streamChannelLabel(entry.url) : entry.label));
  const builder = SpreadsheetApp.newRichTextValue().setText(labels.join('\n'));
  let offset = 0;
  entries.forEach((entry, i) => {
    if (entry.url && labels[i].length) builder.setLinkUrl(offset, offset + labels[i].length, entry.url);
    offset += labels[i].length + 1;
  });
  cell.setRichTextValue(builder.build());
}

// "https://twitch.tv/playcrossfire" -> "playcrossfire"; YouTube "@handle" -> "handle".
function streamChannelLabel(url) {
  const match = String(url || '').match(/^https?:\/\/[^\/]+\/(?:c\/|channel\/|user\/)?@?([^\/?#]+)/i);
  return match ? decodeURIComponent(match[1]) : String(url || '');
}

function sameStreamUrl(a, b) {
  const key = (value) => String(value || '').trim().toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/\/+$/, '');
  return Boolean(a) && Boolean(b) && key(a) === key(b);
}

// Colours the match row: main stream, community cast, or clears it ("none"). No highlight sent
// (an older bot) leaves the row alone.
function applyHighlight(sheet, targetRow, highlight) {
  if (!highlight || !(highlight in HIGHLIGHT_COLORS)) return;
  sheet.getRange(targetRow, 1, 1, HIGHLIGHT_COLUMNS).setBackground(HIGHLIGHT_COLORS[highlight]);
}

// Writes the result text into the "Result" column (created after the last column if missing).
function writeMatchResult(sheet, row) {
  const result = String(row.result || '').trim();
  if (!result) return reply(400, { ok: false, error: 'result is required' });
  if (!row.faceitLink) return reply(400, { ok: false, error: 'faceitLink is required to find the match row' });
  const targetRow = findRowByFaceitLink(sheet, row.faceitLink);
  if (!targetRow) return reply(404, { ok: false, error: 'no row on the ' + SHEET_NAME + ' tab has FACEIT link ' + row.faceitLink });
  sheet.getRange(targetRow, findOrCreateColumn(sheet, RESULT_HEADER)).setValue(result);
  return reply(200, { ok: true, row: targetRow });
}

// Ticks "Stats Collected?": checks the checkbox if the cell has one, otherwise writes ✅.
function markStatsCollected(sheet, row) {
  if (!row.faceitLink) return reply(400, { ok: false, error: 'faceitLink is required to find the match row' });
  const targetRow = findRowByFaceitLink(sheet, row.faceitLink);
  if (!targetRow) return reply(404, { ok: false, error: 'no row on the ' + SHEET_NAME + ' tab has FACEIT link ' + row.faceitLink });
  const column = findColumnByHeader(sheet, STATS_COLLECTED_HEADER) || DEFAULT_STATS_COLLECTED_COLUMN;
  const cell = sheet.getRange(targetRow, column);
  const rule = cell.getDataValidation();
  const isCheckbox = rule && rule.getCriteriaType() === SpreadsheetApp.DataValidationCriteria.CHECKBOX;
  if (isCheckbox) {
    if (cell.isChecked()) return reply(200, { ok: true, row: targetRow, already: true });
    cell.check();
  } else {
    if (String(cell.getValue() || '').trim()) return reply(200, { ok: true, row: targetRow, already: true });
    cell.setValue('✅');
  }
  return reply(200, { ok: true, row: targetRow, already: false });
}

function findColumnByHeader(sheet, header) {
  const lastColumn = sheet.getLastColumn();
  if (lastColumn < 1) return 0;
  const headers = sheet.getRange(1, 1, 1, lastColumn).getValues()[0];
  const wanted = String(header).trim().toLowerCase();
  for (let i = 0; i < headers.length; i++) {
    if (String(headers[i]).trim().toLowerCase() === wanted) return i + 1;
  }
  return 0;
}

function findOrCreateColumn(sheet, header) {
  const found = findColumnByHeader(sheet, header);
  if (found) return found;
  const column = Math.max(sheet.getLastColumn(), HIGHLIGHT_COLUMNS) + 1;
  if (sheet.getMaxColumns() < column) sheet.insertColumnsAfter(sheet.getMaxColumns(), column - sheet.getMaxColumns());
  sheet.getRange(1, column).setValue(header).setFontWeight('bold');
  return column;
}

// The crew availability tabs as cell text plus background colours. Read-only. Merged cells
// (e.g. "Austin LAN" across several days) are filled in so every day carries the value.
function readAvailability() {
  const spreadsheet = SpreadsheetApp.openById(SPREADSHEET_ID);
  const tabs = [];
  AVAILABILITY_TABS.forEach(function (name) {
    const sheet = spreadsheet.getSheetByName(name);
    if (!sheet) return;
    const range = sheet.getDataRange();
    const values = range.getDisplayValues();
    const backgrounds = range.getBackgrounds();
    range.getMergedRanges().forEach(function (merged) {
      const top = merged.getRow() - 1;
      const left = merged.getColumn() - 1;
      if (!values[top] || left >= values[top].length) return;
      const value = values[top][left];
      const background = backgrounds[top][left];
      for (let r = top; r < top + merged.getNumRows() && r < values.length; r++) {
        for (let c = left; c < left + merged.getNumColumns() && c < values[r].length; c++) {
          values[r][c] = value;
          backgrounds[r][c] = background;
        }
      }
    });
    tabs.push({ name: name, values: values, backgrounds: backgrounds });
  });
  return reply(200, { ok: true, tabs: tabs });
}

// --- Team Info tab ---------------------------------------------------------------------

function teamInfoSheet(create) {
  const spreadsheet = SpreadsheetApp.openById(SPREADSHEET_ID);
  let sheet = spreadsheet.getSheets().filter(function (tab) {
    return tab.getName().trim().toLowerCase() === TEAM_INFO_TAB.toLowerCase();
  })[0] || null;
  if (!sheet && create) {
    sheet = spreadsheet.insertSheet(TEAM_INFO_TAB);
    sheet.getRange(1, 1, 1, 3).setValues([['Name', 'HLTV', 'Liquipedia']]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function cellLink(rich) {
  if (!rich) return null;
  const direct = rich.getLinkUrl();
  if (direct) return direct;
  const run = rich.getRuns().filter(function (part) { return part.getLinkUrl(); })[0];
  return run ? run.getLinkUrl() : null;
}

function readTeamInfo() {
  const sheet = teamInfoSheet(false);
  if (!sheet || sheet.getLastRow() < 1) return reply(200, { ok: true, rows: [] });
  const range = sheet.getDataRange();
  const values = range.getDisplayValues();
  const rich = range.getRichTextValues();
  const formulas = range.getFormulas();
  const rows = values.map(function (row, r) {
    return row.map(function (text, c) {
      // A link inserted on the text, or a =HYPERLINK("url", "label") formula.
      const fromFormula = String(formulas[r][c] || '').match(/HYPERLINK\(\s*"([^"]+)"/i);
      return { text: text, link: cellLink(rich[r][c]) || (fromFormula ? fromFormula[1] : null) };
    });
  });
  return reply(200, { ok: true, rows: rows });
}

// Same matching as the bot: "Celestial" matches "Celestial Esports".
function teamInfoKey(name) {
  return String(name || '').toLowerCase().replace(/\b(e-?sports?|gaming|team|club|gg|cs2?|org)\b/g, ' ').replace(/[^a-z0-9]+/g, '');
}

// fields: { "<Column header>": { text } | { link, label } | { clear: true } }
function updateTeamInfo(team, fields) {
  const name = String(team || '').trim();
  if (!name) return reply(400, { ok: false, error: 'team is required' });
  const sheet = teamInfoSheet(true);
  const headers = sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), 1)).getDisplayValues()[0].map(function (header) { return String(header).trim(); });
  let nameColumn = 0;
  headers.forEach(function (header, index) { if (!nameColumn && /^(name|team|team name)$/i.test(header)) nameColumn = index + 1; });
  if (!nameColumn) nameColumn = 1;
  const key = teamInfoKey(name);
  const lastRow = sheet.getLastRow();
  let targetRow = 0;
  let best = 0;
  if (lastRow >= 2) {
    sheet.getRange(2, nameColumn, lastRow - 1, 1).getDisplayValues().forEach(function (cells, index) {
      const other = teamInfoKey(cells[0]);
      if (!other) return;
      const score = other === key ? 1000
        : (other.length >= 4 && key.length >= 4 && (key.indexOf(other) === 0 || other.indexOf(key) === 0)) ? Math.min(other.length, key.length) : 0;
      if (score > best) { best = score; targetRow = index + 2; }
    });
  }
  const created = !targetRow;
  if (!targetRow) {
    targetRow = lastRow + 1;
    sheet.getRange(targetRow, nameColumn).setValue(name);
  }
  Object.keys(fields || {}).forEach(function (header) {
    const field = fields[header] || {};
    let column = 0;
    headers.forEach(function (existing, index) { if (!column && existing.toLowerCase() === header.toLowerCase()) column = index + 1; });
    if (!column) {
      column = sheet.getLastColumn() + 1;
      sheet.getRange(1, column).setValue(header).setFontWeight('bold');
      headers[column - 1] = header;
    }
    const cell = sheet.getRange(targetRow, column);
    if (field.clear) cell.clearContent();
    else if (field.link) cell.setRichTextValue(SpreadsheetApp.newRichTextValue().setText(field.label || header).setLinkUrl(field.link).build());
    else cell.setValue(String(field.text || ''));
  });
  return reply(200, { ok: true, row: targetRow, created: created });
}

// Which of the given request IDs have a post-cast form response. Read-only.
// Answers { found: { "<requestId>": { submittedAt, row } } } for the ones that do.
function readCasterApplications(afterRow) {
  const sheet = SpreadsheetApp.openById(APPLICATION_SPREADSHEET_ID).getSheets()
    .filter((tab) => tab.getSheetId() === APPLICATION_SHEET_GID)[0];
  if (!sheet) return reply(500, { ok: false, error: 'application tab with gid ' + APPLICATION_SHEET_GID + ' not found' });
  const lastRow = sheet.getLastRow();
  const lastColumn = sheet.getLastColumn();
  if (lastColumn < 1 || lastRow < 1) return reply(200, { ok: true, lastRow: lastRow, headers: [], rows: [] });
  const headers = sheet.getRange(1, 1, 1, lastColumn).getValues()[0].map((header) => String(header));
  const from = Number(afterRow);
  if (!Number.isInteger(from) || from < 1) return reply(200, { ok: true, lastRow: lastRow, headers: headers, rows: [] });
  const first = from + 1;
  const count = Math.min(lastRow - from, APPLICATION_MAX_ROWS);
  if (count <= 0) return reply(200, { ok: true, lastRow: lastRow, headers: headers, rows: [] });
  const values = sheet.getRange(first, 1, count, lastColumn).getValues();
  const rows = values.map((row, index) => ({
    row: first + index,
    values: row.map((cell) => (cell instanceof Date ? cell.toISOString() : String(cell)))
  }));
  return reply(200, { ok: true, lastRow: lastRow, headers: headers, rows: rows });
}

// ---- Roster tab (/roster-change) ----
// "Roster Tracking" tab: each team is an 11-row block.
//   row 1: (blank) | Team | Captian | Twitter | FACEIT | HLTV | VRS | Abbreviation | Logo
//   row 2: "Team Info" | team name | captain | X | FACEIT team link | HLTV | VRS | abbreviation | logo
//   row 3: "Player Info" | IGN | Discord | Twitter | FACEIT | HLTV | Nationality | SteamID64 | Full Name
//   rows 4-11: Starter 1-5, Sub 1-2, Coach, with the player columns of row 3 (B-I).
// The team is found by its FACEIT team link, its name, or its captain (Discord username or IGN).
// A change log line is only written if row 1 has a column headed "CHANGES".
const ROSTER_FIELDS = ['alias', 'discord', 'twitter', 'faceit', 'hltv', 'nationality', 'steamId', 'fullName'];
// Written as hyperlinks: the bot's label ("…" by default, like the tab) with the URL behind it.
const ROSTER_LINK_FIELDS = ['twitter', 'faceit', 'hltv'];
const ROSTER_FIRST_FIELD_COLUMN = 2; // B
const ROSTER_SLOT_ROWS = 8; // Starter 1-5, Sub 1-2, Coach

function rosterSheet(body) {
  if (!body.spreadsheetId || !body.sheetName) return null;
  return SpreadsheetApp.openById(body.spreadsheetId).getSheetByName(body.sheetName);
}

function rosterKey(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function rosterTeamId(url) {
  const match = String(url || '').match(/(?:team-home|teams)\/([0-9a-f-]{36})/i);
  return match ? match[1].toLowerCase() : '';
}

function readRosterBlocks(sheet) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 1) return [];
  const width = ROSTER_FIRST_FIELD_COLUMN + ROSTER_FIELDS.length - 1;
  const values = sheet.getRange(1, 1, lastRow, width).getValues();
  // The team FACEIT cell shows "faceit.com/..." with the real link behind it: read the link.
  const linkRange = sheet.getRange(1, 5, lastRow, 1);
  const links = typeof linkRange.getRichTextValues === 'function' ? linkRange.getRichTextValues() : [];
  const linkAt = (i) => {
    const rich = links[i] && links[i][0];
    return (rich && typeof rich.getLinkUrl === 'function' && rich.getLinkUrl()) || '';
  };
  const blocks = [];
  for (let i = 0; i < values.length; i++) {
    if (String(values[i][0]).trim().toLowerCase() !== 'team info') continue;
    const slots = [];
    for (let k = 2; k < 2 + ROSTER_SLOT_ROWS && i + k < values.length; k++) {
      const row = values[i + k];
      const label = String(row[0]).trim().replace(/:$/, '');
      if (!/^(starter|sub|coach)/i.test(label)) continue;
      const slot = { label: label, row: i + k + 1 };
      ROSTER_FIELDS.forEach((field, index) => { slot[field] = String(row[ROSTER_FIRST_FIELD_COLUMN - 1 + index]).trim(); });
      slot.faceitLink = linkAt(i + k);
      slots.push(slot);
    }
    blocks.push({
      teamName: String(values[i][1]).trim(),
      captain: String(values[i][2]).trim(),
      faceitUrl: linkAt(i) || String(values[i][4]).trim(),
      headerRow: i + 1, // the "Team Info" row
      slots: slots
    });
  }
  return blocks;
}

// The captain cell may hold a Discord username or an IGN.
function isRosterCaptain(block, username) {
  const who = String(username || '').replace(/^@/, '').trim().toLowerCase();
  const captain = String(block.captain || '').replace(/^@/, '').trim().toLowerCase();
  if (!who || !captain) return false;
  if (captain === who) return true;
  return block.slots.some((slot) => String(slot.discord).replace(/^@/, '').trim().toLowerCase() === who
    && String(slot.alias).trim().toLowerCase() === captain);
}

function readRosterTeam(body) {
  const sheet = rosterSheet(body);
  if (!sheet) return reply(500, { ok: false, error: 'roster tab "' + body.sheetName + '" not found' });
  const blocks = readRosterBlocks(sheet);
  const id = String(body.faceitTeamId || '').toLowerCase();
  const name = rosterKey(body.teamName);
  let team = null;
  if (id) team = blocks.filter((block) => rosterTeamId(block.faceitUrl) === id)[0] || null;
  if (!team && name) team = blocks.filter((block) => rosterKey(block.teamName) === name)[0] || null;
  if (!team && body.captainDiscord) team = blocks.filter((block) => isRosterCaptain(block, body.captainDiscord))[0] || null;
  if (team) team.isCaptain = Boolean(body.captainDiscord) && isRosterCaptain(team, body.captainDiscord);
  return reply(200, { ok: true, team: team });
}

// Applies a roster change as steps, after checking every row it reads still holds the expected
// player (alias). body: { teamName, headerRow, expect: [{ row, alias }], ops: [...], linkLabel, logLine }
//   { op: 'write', row, player }  the new player into B-I (Twitter/FACEIT/HLTV as hyperlinks)
//   { op: 'clear', row }          empties B-I
//   { op: 'copy', from, to }      copies B-I with links (copyTo keeps them)
//   { op: 'swap', a, b }          swaps two rows' B-I through a temporary row below the data
//   { op: 'captain', value }      the team's Captain cell (checked against body.expectCaptain)
//   { op: 'restore', row, values, links }  puts a row back as it was (an undo): B-I text, and the
//                                 link behind each cell ('' for none)
// The reply has a snapshot for undoing the change: { rows: [{ row, values, links }] (the changed
// rows before), after: [{ row, alias }] (changed and checked rows after), captainBefore, captainAfter }.
function applyRosterOps(body) {
  const sheet = rosterSheet(body);
  if (!sheet) return reply(500, { ok: false, error: 'roster tab "' + body.sheetName + '" not found' });
  const headerRow = Number(body.headerRow);
  if (!Number.isInteger(headerRow)) return reply(400, { ok: false, error: 'headerRow is required' });
  const block = readRosterBlocks(sheet).filter((entry) => entry.headerRow === headerRow)[0];
  if (!block || rosterKey(block.teamName) !== rosterKey(body.teamName)) {
    return reply(409, { ok: false, error: 'the team block moved on the sheet; start the roster change again' });
  }
  const rosterRows = {};
  block.slots.forEach((slot) => { rosterRows[slot.row] = slot; });
  const ops = Array.isArray(body.ops) ? body.ops : [];
  const touched = [];
  ops.forEach((op) => { [op.row, op.from, op.to, op.a, op.b].forEach((row) => { if (row !== undefined) touched.push(Number(row)); }); });
  const unique = (rows) => rows.filter((row, index) => rows.indexOf(row) === index);
  for (let i = 0; i < touched.length; i++) {
    if (!rosterRows[touched[i]]) return reply(409, { ok: false, error: 'row ' + touched[i] + ' is not a starter, sub or coach slot of ' + block.teamName });
  }
  const expect = Array.isArray(body.expect) ? body.expect : [];
  for (let i = 0; i < expect.length; i++) {
    const slot = rosterRows[Number(expect[i].row)];
    if (!slot || rosterKey(slot.alias) !== rosterKey(expect[i].alias)) {
      return reply(409, { ok: false, error: (slot ? slot.label : 'a slot') + ' changed on the sheet since the roster was loaded; start the roster change again' });
    }
  }
  // A captain change: the Captain cell must still be what the bot read.
  if (ops.some((op) => op.op === 'captain') && rosterKey(block.captain) !== rosterKey(body.expectCaptain)) {
    return reply(409, { ok: false, error: 'the captain changed on the sheet since the roster was loaded; start the roster change again' });
  }
  const width = ROSTER_FIELDS.length;
  const range = (row) => sheet.getRange(Number(row), ROSTER_FIRST_FIELD_COLUMN, 1, width);
  const linkLabel = String(body.linkLabel || '…');
  // For undo: the changed rows as they are now (text and links), before any step runs.
  const snapshotRow = (row) => {
    const cells = range(row);
    const shown = (typeof cells.getDisplayValues === 'function' ? cells.getDisplayValues() : cells.getValues())[0].map((value) => String(value));
    const rich = typeof cells.getRichTextValues === 'function' ? cells.getRichTextValues()[0] : [];
    return { row: Number(row), values: shown, links: shown.map((_, index) => (rich[index] && typeof rich[index].getLinkUrl === 'function' && rich[index].getLinkUrl()) || '') };
  };
  const changedRows = unique(touched);
  const before = changedRows.map(snapshotRow);
  const captainBefore = String(sheet.getRange(block.headerRow, 3).getValues()[0][0]).trim();
  // Roster History: existing players' FACEIT links are read now, before any row moves (the roster
  // shows them as "…" with the link behind).
  const history = (Array.isArray(body.history) ? body.history : []).map((entry) => {
    let faceit = String(entry.faceit || '');
    if (!faceit && entry.faceitRow && rosterRows[Number(entry.faceitRow)]) {
      const cell = sheet.getRange(Number(entry.faceitRow), ROSTER_FIRST_FIELD_COLUMN + ROSTER_FIELDS.indexOf('faceit'));
      const rich = typeof cell.getRichTextValue === 'function' ? cell.getRichTextValue() : null;
      faceit = (rich && typeof rich.getLinkUrl === 'function' && rich.getLinkUrl()) || '';
      if (!faceit && /^https?:\/\//i.test(String(rosterRows[Number(entry.faceitRow)].faceit || ''))) faceit = rosterRows[Number(entry.faceitRow)].faceit;
    }
    return { action: String(entry.action || ''), player: String(entry.player || ''), spot: String(entry.spot || ''), faceit: faceit };
  });
  ops.forEach((op) => {
    if (op.op === 'captain') {
      // The Captain cell: column C of the Team Info row.
      sheet.getRange(block.headerRow, 3).setValue(String(op.value || ''));
    } else if (op.op === 'restore') {
      const values = ROSTER_FIELDS.map((_, index) => String((op.values || [])[index] || ''));
      sheet.getRange(Number(op.row), ROSTER_FIRST_FIELD_COLUMN + ROSTER_FIELDS.indexOf('steamId')).setNumberFormat('@');
      range(op.row).setValues([values]);
      (op.links || []).forEach((url, index) => {
        if (!/^https?:\/\//i.test(String(url || '')) || index >= width) return;
        const link = SpreadsheetApp.newRichTextValue().setText(values[index] || linkLabel).setLinkUrl(String(url)).build();
        sheet.getRange(Number(op.row), ROSTER_FIRST_FIELD_COLUMN + index).setRichTextValue(link);
      });
    } else if (op.op === 'clear') {
      range(op.row).clearContent();
    } else if (op.op === 'copy') {
      range(op.from).copyTo(range(op.to));
    } else if (op.op === 'swap') {
      let temp = sheet.getLastRow() + 2;
      if (temp > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), temp - sheet.getMaxRows());
      range(op.a).copyTo(range(temp));
      range(op.b).copyTo(range(op.a));
      range(temp).copyTo(range(op.b));
      range(temp).clear();
    } else if (op.op === 'write') {
      const player = op.player || {};
      // SteamID64 is 17 digits: plain text, or Sheets rounds the last digits away.
      sheet.getRange(Number(op.row), ROSTER_FIRST_FIELD_COLUMN + ROSTER_FIELDS.indexOf('steamId')).setNumberFormat('@');
      range(op.row).setValues([ROSTER_FIELDS.map((field) => String(player[field] || ''))]);
      ROSTER_LINK_FIELDS.forEach((field) => {
        const url = String(player[field] || '').trim();
        if (!/^https?:\/\//i.test(url)) return;
        const link = SpreadsheetApp.newRichTextValue().setText(linkLabel).setLinkUrl(url).build();
        sheet.getRange(Number(op.row), ROSTER_FIRST_FIELD_COLUMN + ROSTER_FIELDS.indexOf(field)).setRichTextValue(link);
      });
    }
  });
  const changesColumn = body.logLine ? findColumnByHeaderContaining(sheet, 'changes') : 0;
  if (changesColumn) {
    const last = Math.max(sheet.getLastRow(), 2);
    const log = sheet.getRange(2, changesColumn, last - 1, 1).getValues();
    let at = 2;
    for (let i = log.length - 1; i >= 0; i--) {
      if (String(log[i][0]).trim()) { at = i + 3; break; }
    }
    sheet.getRange(at, changesColumn).setValue(String(body.logLine));
  }
  const historyRows = history.length ? appendRosterHistory(body, block.teamName, history) : 0;
  const after = unique(changedRows.concat(expect.map((entry) => Number(entry.row)))).map((row) => ({
    row: row,
    alias: String(sheet.getRange(row, ROSTER_FIRST_FIELD_COLUMN).getValues()[0][0]).trim()
  }));
  const snapshot = {
    rows: before,
    after: after,
    captainBefore: captainBefore,
    captainAfter: String(sheet.getRange(block.headerRow, 3).getValues()[0][0]).trim()
  };
  return reply(200, { ok: true, applied: ops.length, logged: Boolean(changesColumn), historyRows: historyRows, snapshot: snapshot });
}

// Every roster slot (any team) holding this player, by SteamID64, FACEIT profile or Discord.
// body: { steamId, faceit, discord } -> { matches: [{ teamName, label, alias, row, headerRow, matchedOn }] }
function findRosterPlayer(body) {
  const sheet = rosterSheet(body);
  if (!sheet) return reply(500, { ok: false, error: 'roster tab "' + body.sheetName + '" not found' });
  const digits = (value) => String(value || '').replace(/\D/g, '');
  const key = (value) => String(value || '').replace(/^@/, '').trim().toLowerCase();
  const nickname = (url) => {
    const match = String(url || '').match(/players(?:-modal)?\/([^\/?#\s]+)/i);
    if (!match) return '';
    try { return decodeURIComponent(match[1]).toLowerCase(); } catch (error) { return match[1].toLowerCase(); }
  };
  const want = { steamId: digits(body.steamId), faceit: nickname(body.faceit), discord: key(body.discord) };
  const matches = [];
  readRosterBlocks(sheet).forEach((block) => {
    block.slots.forEach((slot) => {
      const on = [];
      if (want.steamId.length >= 17 && digits(slot.steamId) === want.steamId) on.push('SteamID64');
      if (want.faceit && nickname(slot.faceitLink || slot.faceit) === want.faceit) on.push('FACEIT');
      if (want.discord && key(slot.discord) === want.discord) on.push('Discord');
      if (on.length) matches.push({ teamName: block.teamName, label: slot.label, alias: slot.alias, row: slot.row, headerRow: block.headerRow, matchedOn: on });
    });
  });
  return reply(200, { ok: true, matches: matches });
}

// Roster history, one entry per player a change affects.
// In the "ROSTER CHANGE HISTORY" box on the roster tab (found by its title, wherever it is): each
// entry is one line in the box's next empty row (the rows under the title are merged across the box),
// e.g. "Nov 11, 9:42 PM EST · Addice · Moved to sub · AJaxz · Starter 2 → Sub 1 · by krakenshort",
// with the player's name linked to their FACEIT profile. Rows past the drawn box get its look.
// With no such box, it goes on a "Roster History" tab instead (one column per field, made the first
// time): Date | Team | Action | Player | Role/Spot | Requested by.
const ROSTER_HISTORY_HEADERS = ['Date', 'Team', 'Action', 'Player', 'Role/Spot', 'Requested by'];
const ROSTER_HISTORY_TITLE = /roster\s*change\s*hist/i;

// A box found by its title (in the first 10 rows): { row, column, width (the title's merge) }.
function findRosterHistoryBox(sheet, title) {
  const pattern = title || ROSTER_HISTORY_TITLE;
  const lastColumn = sheet.getLastColumn();
  if (lastColumn < 1) return null;
  const rows = Math.min(sheet.getLastRow(), 10);
  if (rows < 1) return null;
  const values = sheet.getRange(1, 1, rows, lastColumn).getValues();
  for (let r = 0; r < values.length; r++) {
    for (let c = 0; c < values[r].length; c++) {
      if (!pattern.test(String(values[r][c]))) continue;
      const title = sheet.getRange(r + 1, c + 1);
      const merged = typeof title.getMergedRanges === 'function' ? title.getMergedRanges() : [];
      return { row: r + 1, column: c + 1, width: merged.length ? merged[0].getNumColumns() : ROSTER_HISTORY_HEADERS.length };
    }
  }
  return null;
}

function rosterHistoryLine(body, teamName, entry) {
  const when = String(body.whenText || '') || Utilities.formatDate(body.when ? new Date(body.when) : new Date(), Session.getScriptTimeZone(), 'MMM d, h:mm a');
  const parts = [when, teamName, entry.action, entry.player, entry.spot, body.requestedBy ? 'by ' + body.requestedBy : ''].filter((part) => String(part || '').trim());
  return parts.join(' · ');
}

function appendRosterHistory(body, teamName, entries) {
  const book = SpreadsheetApp.openById(body.spreadsheetId);
  const roster = book.getSheetByName(body.sheetName);
  const box = roster ? findRosterHistoryBox(roster) : null;
  if (box) {
    appendBoxLines_(roster, box, entries.map((entry) => {
      const line = rosterHistoryLine(body, teamName, entry);
      const at = entry.player ? line.indexOf(' · ' + entry.player + ' · ') : -1;
      const link = at >= 0 && /^https?:\/\//i.test(entry.faceit) ? { start: at + 3, end: at + 3 + entry.player.length, url: entry.faceit } : null;
      return { text: line, link: link };
    }));
    return entries.length;
  }

  const width = ROSTER_HISTORY_HEADERS.length;
  const name = String(body.historySheetName || 'Roster History');
  let sheet = book.getSheetByName(name);
  if (!sheet) {
    sheet = book.insertSheet(name);
    sheet.getRange(1, 1, 1, width).setValues([ROSTER_HISTORY_HEADERS]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  const start = Math.max(sheet.getLastRow(), 1) + 1;
  const when = body.when ? new Date(body.when) : new Date();
  const requestedBy = String(body.requestedBy || '');
  const rows = entries.map((entry) => [when, teamName, entry.action, entry.player, entry.spot, requestedBy]);
  sheet.getRange(start, 1, rows.length, width).setValues(rows);
  sheet.getRange(start, 1, rows.length, 1).setNumberFormat('mmm d, yyyy h:mm am/pm');
  entries.forEach((entry, index) => {
    if (!entry.player || !/^https?:\/\//i.test(entry.faceit)) return;
    sheet.getRange(start + index, 4).setRichTextValue(SpreadsheetApp.newRichTextValue().setText(entry.player).setLinkUrl(entry.faceit).build());
  });
  return rows.length;
}

// The next empty row under a box's title (in its first column) gets each line, merged across the
// box; rows past the drawn box get the look of its first row. lines: [{ text, link: { start, end, url } | null }]
function appendBoxLines_(sheet, box, lines) {
  const scan = Math.max(sheet.getLastRow() - box.row, 0);
  let start = box.row + 1;
  if (scan > 0) {
    const existing = sheet.getRange(box.row + 1, box.column, scan, 1).getValues();
    for (let i = existing.length - 1; i >= 0; i--) {
      if (String(existing[i][0]).trim()) { start = box.row + 2 + i; break; }
    }
  }
  const last = start + lines.length - 1;
  if (last > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), last - sheet.getMaxRows());
  lines.forEach((line, index) => {
    const row = start + index;
    const cell = sheet.getRange(row, box.column, 1, box.width);
    const merged = typeof cell.getMergedRanges === 'function' ? cell.getMergedRanges() : [];
    if (!merged.length) {
      sheet.getRange(box.row + 1, box.column, 1, box.width).copyTo(cell, SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
      cell.merge();
    }
    const builder = SpreadsheetApp.newRichTextValue().setText(String(line.text));
    if (line.link) builder.setLinkUrl(line.link.start, line.link.end, line.link.url);
    sheet.getRange(row, box.column).setRichTextValue(builder.build());
  });
}

// ---- Team registration (/cf registration) ----
// Each season has three tabs on the registration spreadsheet, made the first time they're needed
// as copies of the roster tab (body.templateSpreadsheetId / templateSheetName: Roster Tracking), so
// they look like it. Every tab is team blocks like Roster Tracking's: 11 rows (headers, Team Info,
// Player Info, Starter 1-5, Sub 1-2, Coach) and a divider row, block after block.
//   "<season> Registrations"           every sign-up, for staff: the Roster Tracking block, then the
//                                      registration's own columns (Registration #, Status, Applied,
//                                      Accepted, Paid, ... and each player's Discord ID and date of
//                                      birth), and a REGISTRATION LOG box where Roster Tracking has
//                                      its history box: one timestamped line per sign-up or status change.
//   "<season> Registrations (Public)"  the teams on the waitlist, accepted or paid, with no Discord,
//                                      SteamID64, full names, emails or dates of birth.
//   "<season> Roster Tracking"         an empty copy of Roster Tracking: paid teams are added here.
// The bot sends every cell of a block (text, or { text, url } for a link); the script only places it.
const REGISTRATION_EXTRA_COLUMNS = 2; // J-K on the registrations tab (the bot's block is A-K)
const REGISTRATION_LOG_TITLE = 'REGISTRATION LOG';
const REGISTRATION_LOG_PATTERN = /registration\s*log/i;
const PUBLIC_BLOCK_WIDTH = 9; // A-I

function registrationTemplate_(body) {
  if (!body.templateSpreadsheetId || !body.templateSheetName) return null;
  try {
    const sheet = SpreadsheetApp.openById(body.templateSpreadsheetId).getSheetByName(body.templateSheetName);
    return sheet && readRosterBlocks(sheet).length ? sheet : null;
  } catch (error) {
    return null; // no access: the tab is made plain instead
  }
}

// The season tab called `name` in `book`, made the first time. kind: 'registrations', 'public' or
// 'roster'. Returns { sheet, created }.
function seasonTab_(book, name, kind, body) {
  const existing = book.getSheetByName(name);
  if (existing) return { sheet: existing, created: false };
  const template = registrationTemplate_(body);
  let sheet;
  if (template) {
    sheet = template.copyTo(book);
    sheet.setName(name);
    emptyRosterTab_(sheet);
  } else {
    sheet = plainRosterTab_(book, name);
  }
  if (kind === 'registrations') widenForRegistrations_(sheet);
  if (kind === 'public') dropHistoryBox_(sheet);
  return { sheet: sheet, created: true };
}

// A copy of Roster Tracking with no teams: its first block (labels and look) and the divider after
// it stay, the rows below go, and the history box's lines are cleared.
function emptyRosterTab_(sheet) {
  const first = readRosterBlocks(sheet)[0].headerRow - 1;
  const keep = first + ROSTER_BLOCK_HEIGHT_; // the divider row after the first block
  const box = findRosterHistoryBox(sheet);
  if (box && keep > box.row) sheet.getRange(box.row + 1, box.column, keep - box.row, box.width).clearContent();
  if (sheet.getMaxRows() > keep) sheet.deleteRows(keep + 1, sheet.getMaxRows() - keep);
  sheet.getRange(first + 1, 2, 1, 8).clearContent();
  sheet.getRange(first + 3, 2, ROSTER_SLOT_ROWS, 8).clearContent();
}

// With no Roster Tracking to copy: one block of labels, bold headers, and the history box's title.
function plainRosterTab_(book, name) {
  const sheet = book.insertSheet(name);
  sheet.getRange(1, 1, ROSTER_BLOCK_HEIGHT_, 9).setValues(rosterBlockRows_({}));
  sheet.getRange(1, 1, 1, 9).setFontWeight('bold');
  sheet.getRange(3, 1, 1, 9).setFontWeight('bold');
  sheet.getRange(2, 1, ROSTER_BLOCK_HEIGHT_ - 1, 1).setFontWeight('bold');
  sheet.getRange(1, 11).setValue('ROSTER CHANGE HISTORY');
  sheet.getRange(1, 11, 1, ROSTER_HISTORY_HEADERS.length).merge().setFontWeight('bold');
  return sheet;
}

// The registrations tab: 2 columns after I for the registration's own cells, looking like column
// I; the history box moves right with them and becomes the REGISTRATION LOG.
function widenForRegistrations_(sheet) {
  const first = readRosterBlocks(sheet)[0].headerRow - 1;
  sheet.insertColumnsAfter(9, REGISTRATION_EXTRA_COLUMNS);
  const look = sheet.getRange(first, 9, ROSTER_BLOCK_HEIGHT_ + 1, 1);
  for (let c = 10; c < 10 + REGISTRATION_EXTRA_COLUMNS; c++) {
    look.copyTo(sheet.getRange(first, c, ROSTER_BLOCK_HEIGHT_ + 1, 1), SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
  }
  sheet.setColumnWidths(10, REGISTRATION_EXTRA_COLUMNS, sheet.getColumnWidth(9));
  const box = findRosterHistoryBox(sheet);
  if (box) sheet.getRange(box.row, box.column).setValue(REGISTRATION_LOG_TITLE);
}

// The public tab has no history box.
function dropHistoryBox_(sheet) {
  const box = findRosterHistoryBox(sheet);
  if (!box) return;
  const range = sheet.getRange(box.row, box.column, Math.max(sheet.getMaxRows() - box.row + 1, 1), box.width);
  range.breakApart();
  range.clear();
}

// Each block's first row (its header row), top to bottom.
function blockStarts_(sheet) {
  return readRosterBlocks(sheet).map((block) => block.headerRow - 1);
}

// A new block after the last one, with a divider before it, formatted like the first block.
function appendBlock_(sheet, starts, width) {
  const first = starts[0];
  const start = starts[starts.length - 1] + ROSTER_BLOCK_HEIGHT_ + 1;
  const last = start + ROSTER_BLOCK_HEIGHT_; // its divider row
  if (last > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), last - sheet.getMaxRows());
  sheet.getRange(first + ROSTER_BLOCK_HEIGHT_, 1, 1, width).copyTo(sheet.getRange(start - 1, 1, 1, width), SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
  sheet.getRange(first, 1, ROSTER_BLOCK_HEIGHT_, width).copyTo(sheet.getRange(start, 1, ROSTER_BLOCK_HEIGHT_, width), SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
  sheet.setRowHeights(start - 1, ROSTER_BLOCK_HEIGHT_ + 1, sheet.getRowHeight(first));
  starts.push(start);
  return start;
}

// Paints a team block (11 rows from `start`, `width` columns) in the look staff chose, when the bot
// sends one (tabs staff made and linked): look { cell, label, playerHeader, divider, border }. Every
// cell bold and centred with borders on `cell`; column A (the labels) on `label`; the player header
// row on `playerHeader`; the row under the block and the column after it on `divider`.
function styleRegistrationBlock_(sheet, start, width, look) {
  if (!look) return;
  const height = ROSTER_BLOCK_HEIGHT_;
  if (sheet.getMaxColumns() < width + 1) sheet.insertColumnsAfter(sheet.getMaxColumns(), width + 1 - sheet.getMaxColumns());
  if (sheet.getMaxRows() < start + height) sheet.insertRowsAfter(sheet.getMaxRows(), start + height - sheet.getMaxRows());
  sheet.getRange(start, 1, height, width)
    .setBackground(look.cell || '#ffffff')
    .setFontWeight('bold')
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle')
    .setBorder(true, true, true, true, true, true, look.border || '#000000', SpreadsheetApp.BorderStyle.SOLID);
  if (look.label) sheet.getRange(start, 1, height, 1).setBackground(look.label);
  if (look.playerHeader) sheet.getRange(start + 2, 2, 1, width - 1).setBackground(look.playerHeader);
  if (look.divider) {
    sheet.getRange(start + height, 1, 1, width + 1).setBackground(look.divider);
    sheet.getRange(start, width + 1, height, 1).setBackground(look.divider);
  }
}

// The season's roster tab staff made (linked in /cf registration step 3 by its gid): draws its
// ROSTER CHANGE HISTORY box the first time (row 1 at body.column, as wide as Roster Tracking's, in
// body.look's colours), so roster changes log there. body: { spreadsheetId, sheetGid, column, look }
// -> { sheetName (roster changes find the tab by it), created (the box was drawn now) }.
function rosterTabSetup(body) {
  if (!body.spreadsheetId || !hasGid_(body.sheetGid)) return reply(400, { ok: false, error: 'spreadsheetId and sheetGid are required' });
  const sheet = tabByGid_(SpreadsheetApp.openById(body.spreadsheetId), body.sheetGid);
  if (!sheet) return reply(404, { ok: false, error: 'the roster changes tab (gid ' + body.sheetGid + ') is not on the sheet any more: paste its link again in /cf registration step 3' });
  let created = false;
  if (!findRosterHistoryBox(sheet)) {
    const look = body.look || {};
    const column = Number(body.column) || 12;
    const width = ROSTER_HISTORY_HEADERS.length;
    if (sheet.getMaxColumns() < column + width - 1) sheet.insertColumnsAfter(sheet.getMaxColumns(), column + width - 1 - sheet.getMaxColumns());
    if (sheet.getMaxRows() < 2) sheet.insertRowsAfter(sheet.getMaxRows(), 2 - sheet.getMaxRows());
    sheet.getRange(1, column, 1, width).merge();
    sheet.getRange(1, column).setValue('ROSTER CHANGE HISTORY');
    sheet.getRange(1, column, 1, width)
      .setFontWeight('bold')
      .setHorizontalAlignment('center')
      .setBackground(look.label || null)
      .setBorder(true, true, true, true, null, null, look.border || '#000000', SpreadsheetApp.BorderStyle.SOLID);
    // The first line's look: every line after it copies it.
    sheet.getRange(2, column, 1, width).merge();
    sheet.getRange(2, column, 1, width)
      .setBackground(look.cell || null)
      .setHorizontalAlignment('left')
      .setBorder(true, true, true, true, null, null, look.border || '#000000', SpreadsheetApp.BorderStyle.SOLID);
    created = true;
  }
  return reply(200, { ok: true, sheetName: sheet.getName(), created: created });
}

// One cell from the bot: text, or { text, url } for a link showing `text` (a web link, or mailto: for
// the EMAIL and PAYPAL cells).
function registrationCell_(cell, linkLabel) {
  const builder = SpreadsheetApp.newRichTextValue();
  if (cell && typeof cell === 'object') {
    const url = String(cell.url || '');
    builder.setText(String(cell.text || linkLabel));
    if (/^(https?:\/\/|mailto:)/i.test(url)) builder.setLinkUrl(url);
    return builder.build();
  }
  return builder.setText(cell === null || cell === undefined ? '' : String(cell)).build();
}

// Writes rows of cells at `start`, as text (long numbers like Discord IDs and SteamID64s keep every
// digit). Short rows are padded to the widest.
function writeRegistrationRows_(sheet, start, rows, linkLabel) {
  const width = Math.max.apply(null, rows.map((row) => row.length));
  const range = sheet.getRange(start, 1, rows.length, width);
  range.setNumberFormat('@');
  range.setRichTextValues(rows.map((row) => {
    const cells = row.map((cell) => registrationCell_(cell, linkLabel));
    while (cells.length < width) cells.push(registrationCell_('', linkLabel));
    return cells;
  }));
}

// The registration's block on the registrations tab: the block whose key cell (body.keyColumn, on
// the Team Info row, or on the row above it with body.keyOnHeader: "Team #4" in A1) is body.key, else
// the first block with no team, else a new block at the end. Returns its Team Info row.
function placeRegistrationBlock_(sheet, body, linkLabel) {
  const keyColumn = Number(body.keyColumn) || 10;
  const key = String(body.key || '').trim();
  const blocks = readRosterBlocks(sheet);
  const starts = blocks.map((block) => block.headerRow - 1);
  const lastRow = sheet.getLastRow();
  const keys = lastRow ? sheet.getRange(1, keyColumn, lastRow, 1).getDisplayValues().map((row) => String(row[0]).trim()) : [];
  const keyAt = (block) => keys[block.headerRow - (body.keyOnHeader ? 2 : 1)] || '';
  const target = blocks.filter((block) => key && keyAt(block) === key)[0]
    || blocks.filter((block) => !String(block.teamName || '').trim() && (body.keyOnHeader || !keyAt(block)))[0];
  // A tab staff emptied completely starts again at row 1.
  const start = target ? target.headerRow - 1 : starts.length ? appendBlock_(sheet, starts, body.rows[0].length) : 1;
  writeRegistrationRows_(sheet, start, body.rows, linkLabel);
  styleRegistrationBlock_(sheet, start, body.rows[0].length, body.look);
  return start + 1;
}

// The public tab, rewritten from the top: block after block, and any blocks left over below cleared
// (a team that was declined or withdrew drops off).
function writePublicTab_(sheet, blocks, linkLabel, look) {
  const starts = blockStarts_(sheet);
  if (!starts.length) {
    // A tab staff emptied completely starts again at row 1.
    writeRegistrationRows_(sheet, 1, blocks[0], linkLabel);
    starts.push(1);
  }
  while (starts.length < blocks.length) appendBlock_(sheet, starts, PUBLIC_BLOCK_WIDTH);
  const evenly = starts.slice(0, blocks.length).every((start, i) => start === starts[0] + i * (ROSTER_BLOCK_HEIGHT_ + 1));
  if (evenly) {
    // One write for every block, dividers included (they're empty).
    const rows = [];
    blocks.forEach((block, i) => {
      if (i) rows.push(['']);
      block.forEach((row) => rows.push(row));
    });
    writeRegistrationRows_(sheet, starts[0], rows, linkLabel);
  } else {
    blocks.forEach((block, i) => writeRegistrationRows_(sheet, starts[i], block, linkLabel));
  }
  for (let i = blocks.length; i < starts.length; i++) {
    sheet.getRange(starts[i] - 1, 1, ROSTER_BLOCK_HEIGHT_ + 1, PUBLIC_BLOCK_WIDTH + (look ? 1 : 0)).clear();
  }
  starts.slice(0, blocks.length).forEach((start) => styleRegistrationBlock_(sheet, start, PUBLIC_BLOCK_WIDTH, look));
}

// Makes the season's tabs (the ones missing): body { spreadsheetId, publicSpreadsheetId, tabs:
// { registrations, public, roster }, templateSpreadsheetId, templateSheetName, blank: { registrations,
// public } (a block of labels for a new tab's first block), linkLabel } -> { created, existing }.
function setupRegistrationSeason(body) {
  if (!body.spreadsheetId) return reply(400, { ok: false, error: 'spreadsheetId is required' });
  const tabs = body.tabs || {};
  const blank = body.blank || {};
  const linkLabel = String(body.linkLabel || '…');
  const created = [];
  const existing = [];
  [['registrations', body.spreadsheetId], ['public', body.publicSpreadsheetId || body.spreadsheetId], ['roster', body.spreadsheetId]].forEach((entry) => {
    const kind = entry[0];
    const name = String(tabs[kind] || '');
    if (!name) return;
    const tab = seasonTab_(SpreadsheetApp.openById(entry[1]), name, kind, body);
    if (tab.created && Array.isArray(blank[kind]) && blank[kind].length) {
      writeRegistrationRows_(tab.sheet, blockStarts_(tab.sheet)[0], blank[kind], linkLabel);
    }
    (tab.created ? created : existing).push(name);
  });
  return reply(200, { ok: true, created: created, existing: existing });
}

// Writes one registration on the season's tabs. body: { spreadsheetId, sheetName (registrations
// tab), key, keyColumn, rows (its block), logLine (for the REGISTRATION LOG), publicSpreadsheetId,
// publicSheetName, publicBlocks (every team on the public tab, in order), templateSpreadsheetId,
// templateSheetName, linkLabel } -> { row (its Team Info row), created, logged, publicError }.
// body.sheetGid / body.publicSheetGid (a tab staff made, linked in the setup): that tab, used as it
// is, instead of the season tab by name. body.statusColumn / statusColor: the Status cell's colour
// (green once paid; null clears it). body.look / publicLook: the blocks' colours on those tabs
// (styleRegistrationBlock_).
function syncRegistration(body) {
  if (!body.spreadsheetId || (!body.sheetName && !hasGid_(body.sheetGid))) return reply(400, { ok: false, error: 'spreadsheetId and sheetName (or sheetGid) are required' });
  if (!Array.isArray(body.rows) || body.rows.length !== ROSTER_BLOCK_HEIGHT_) return reply(400, { ok: false, error: 'rows must be one block (' + ROSTER_BLOCK_HEIGHT_ + ' rows)' });
  const linkLabel = String(body.linkLabel || '…');
  const book = SpreadsheetApp.openById(body.spreadsheetId);
  let tab;
  if (hasGid_(body.sheetGid)) {
    const own = tabByGid_(book, body.sheetGid);
    if (!own) return reply(404, { ok: false, error: 'the registration tab (gid ' + body.sheetGid + ') is not on the sheet any more: paste its link again in /cf registration step 3' });
    tab = { sheet: own, created: false };
  } else {
    tab = seasonTab_(book, body.sheetName, 'registrations', body);
  }
  const row = placeRegistrationBlock_(tab.sheet, body, linkLabel);
  if (body.statusColumn) tab.sheet.getRange(row, Number(body.statusColumn)).setBackground(body.statusColor || null);
  const result = { ok: true, created: tab.created, row: row, logged: false };
  if (body.logLine) {
    const box = findRosterHistoryBox(tab.sheet, REGISTRATION_LOG_PATTERN);
    if (box) appendBoxLines_(tab.sheet, box, [{ text: String(body.logLine), link: null }]);
    result.logged = Boolean(box);
  }
  if ((body.publicSheetName || hasGid_(body.publicSheetGid)) && Array.isArray(body.publicBlocks) && body.publicBlocks.length) {
    try {
      const publicBook = SpreadsheetApp.openById(body.publicSpreadsheetId || body.spreadsheetId);
      const publicTab = hasGid_(body.publicSheetGid) ? tabByGid_(publicBook, body.publicSheetGid) : seasonTab_(publicBook, body.publicSheetName, 'public', body).sheet;
      if (!publicTab) throw new Error('the public tab (gid ' + body.publicSheetGid + ') is not on the sheet any more');
      writePublicTab_(publicTab, body.publicBlocks, linkLabel, body.publicLook);
    } catch (error) {
      result.publicError = String(error);
    }
  }
  return reply(200, result);
}

function hasGid_(gid) {
  return gid !== null && gid !== undefined && gid !== '' && !isNaN(Number(gid));
}

// The tab with this ID (the gid in its link), or null.
function tabByGid_(book, gid) {
  return book.getSheets().filter(function (sheet) { return sheet.getSheetId() === Number(gid); })[0] || null;
}

// Saves a team logo in Drive. body: { fileName, mimeType, base64, folderId, folderName } -> { id, url }.
// The folder: body.folderId when given, else the one called body.folderName (made if missing).
function saveRegistrationLogo(body) {
  const bytes = Utilities.base64Decode(String(body.base64 || ''));
  if (!bytes.length) return reply(400, { ok: false, error: 'no file' });
  let folder = null;
  if (body.folderId) {
    try {
      folder = DriveApp.getFolderById(String(body.folderId));
    } catch (error) {
      if (/Required permissions|permission to call/i.test(String(error))) throw error;
      return reply(404, { ok: false, error: "the logo folder can't be opened: check REGISTRATION_LOGO_FOLDER and that the sheet script's Google account can edit it" });
    }
  } else {
    const folderName = String(body.folderName || 'Crossfire Registration Logos');
    const folders = DriveApp.getFoldersByName(folderName);
    folder = folders.hasNext() ? folders.next() : DriveApp.createFolder(folderName);
  }
  const blob = Utilities.newBlob(bytes, String(body.mimeType || 'image/png'), String(body.fileName || 'logo.png'));
  const file = folder.createFile(blob);
  try {
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  } catch (error) {
    // A Workspace policy may forbid link sharing; the file is still saved.
  }
  return reply(200, { ok: true, id: file.getId(), url: file.getUrl() });
}

// Adds a paid team's block to the roster tab. body: { spreadsheetId, sheetName, team: { teamName,
// captain, twitter, faceitUrl, vrs, logo, players: [8 x { alias, discord, twitter, faceit, hltv,
// nationality, steamId, fullName }] }, linkLabel }. A team already on the tab (same name or FACEIT
// team link) is left alone: { existing: true, headerRow }.
function addRosterTeam(body) {
  let sheet = rosterSheet(body);
  // A season's roster tab (body.templateSheetName given) is made the first time, like Roster Tracking.
  if (!sheet && body.spreadsheetId && body.sheetName && body.templateSheetName) {
    sheet = seasonTab_(SpreadsheetApp.openById(body.spreadsheetId), String(body.sheetName), 'roster', body).sheet;
  }
  if (!sheet) return reply(500, { ok: false, error: 'roster tab "' + body.sheetName + '" not found' });
  const team = body.team || {};
  if (!String(team.teamName || '').trim()) return reply(400, { ok: false, error: 'team name is required' });
  const id = rosterTeamId(team.faceitUrl);
  const same = readRosterBlocks(sheet).filter((block) => (String(block.teamName || '').trim() && rosterKey(block.teamName) === rosterKey(team.teamName))
    || (id && rosterTeamId(block.faceitUrl) === id))[0];
  if (same) return reply(200, { ok: true, existing: true, headerRow: same.headerRow });
  const starts = writeRosterBlocks_(sheet, [team], String(body.linkLabel || '…'));
  return reply(200, { ok: true, existing: false, headerRow: starts[0] + 1 });
}

// Writes team blocks on the roster tab, in empty blocks (no team name) first, then below the last
// block, each after a copy of the divider row. New blocks are formatted like the first block on the
// tab (the template); a tab with no blocks yet gets them, unformatted, after whatever is in
// columns A-I. Returns each block's first row.
function writeRosterBlocks_(target, teams, linkLabel) {
  const width = 9;
  const blocks = readRosterBlocks(target);
  const templateStart = blocks.length ? blocks[0].headerRow - 1 : 0;
  const template = templateStart ? target.getRange(templateStart, 1, ROSTER_BLOCK_HEIGHT_, width) : null;
  const divider = templateStart ? target.getRange(templateStart + ROSTER_BLOCK_HEIGHT_, 1, 1, width) : null;
  const rowHeight = templateStart ? target.getRowHeight(templateStart) : 0;
  const free = blocks.filter((block) => !String(block.teamName || '').trim()).map((block) => block.headerRow - 1);
  const used = blocks.length ? 0 : lastUsedRow_(target, width);
  let next = blocks.length ? blocks[blocks.length - 1].headerRow - 1 + ROSTER_BLOCK_HEIGHT_ + 1 : (used ? used + 2 : 1);
  const starts = [];
  teams.forEach((team) => {
    let start = free.shift();
    if (!start) {
      start = next;
      next += ROSTER_BLOCK_HEIGHT_ + 1;
      if (template) {
        divider.copyTo(target.getRange(start - 1, 1, 1, width), SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
        template.copyTo(target.getRange(start, 1, ROSTER_BLOCK_HEIGHT_, width), SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
        target.setRowHeights(start - 1, ROSTER_BLOCK_HEIGHT_ + 1, rowHeight);
      }
    }
    // SteamID64 is 17 digits: plain text, or Sheets rounds the last digits away.
    target.getRange(start + 3, 8, 8, 1).setNumberFormat('@');
    target.getRange(start, 1, ROSTER_BLOCK_HEIGHT_, width).setValues(rosterBlockRows_(team));
    const link = (r, c, url, label) => {
      if (!/^https?:\/\//i.test(String(url || ''))) return;
      target.getRange(r, c).setRichTextValue(SpreadsheetApp.newRichTextValue().setText(label).setLinkUrl(url).build());
    };
    link(start + 1, 4, team.twitter, String(team.twitter || '').replace(/^https?:\/\/(www\.)?/i, ''));
    link(start + 1, 5, team.faceitUrl, 'faceit.com/...');
    link(start + 1, 9, team.logo, 'Logo');
    (team.players || []).forEach((player, index) => {
      link(start + 3 + index, 4, player.twitter, linkLabel);
      link(start + 3 + index, 5, player.faceit, linkLabel);
      link(start + 3 + index, 6, player.hltv, linkLabel);
    });
    starts.push(start);
  });
  return starts;
}

// The last row with anything in columns 1..width (0 when they're empty).
function lastUsedRow_(sheet, width) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 1) return 0;
  const values = sheet.getRange(1, 1, lastRow, width).getValues();
  for (let i = values.length - 1; i >= 0; i--) {
    if (values[i].some((value) => String(value).trim())) return i + 1;
  }
  return 0;
}

function findColumnByHeaderContaining(sheet, text) {
  const lastColumn = sheet.getLastColumn();
  if (lastColumn < 1) return 0;
  const headers = sheet.getRange(1, 1, 1, lastColumn).getValues()[0];
  for (let i = 0; i < headers.length; i++) {
    if (String(headers[i]).toLowerCase().indexOf(text) >= 0) return i + 1;
  }
  return 0;
}

// ---- One-time: copy this season's teams from "HLTV Tracking" to "Roster Tracking" ----
// Run previewRosterMigration() first (it only logs), then migrateRosterTracking() once, from the
// Apps Script editor (pick the function, press Run). Teams already on Roster Tracking are skipped,
// so running it twice adds nothing twice. The old tab is only read. The first block on Roster
// Tracking is the template: every team gets its formatting, with a copy of the row after it (the
// black divider) between teams; empty blocks already on the tab are filled first.
//   Old layout: header row (B team, C "Full Name"), Twitter: (B link, E VRS), Team Faceit: (B link),
//   Starter 1-5 / Sub 1-2 / Coach (B "Captain" on the captain's row, C Full Name, D Alias, E Discord,
//   F-H the FACEIT link, HLTV link and nationality in any order, I SteamID64).
//   New layout: see "Roster tab" above.
const MIGRATION_SOURCE_TAB = 'HLTV Tracking';
const MIGRATION_TARGET_TAB = 'Roster Tracking';
// Teams on the old tab to leave out. Empty: every team on HLTV Tracking is in Season 7 (some only in
// the Playoff Stage, so they never played in groups).
const MIGRATION_SKIP_TEAMS = [];
const MIGRATION_LINK_LABEL = '…';

function previewRosterMigration() {
  const plan = planRosterMigration_();
  Logger.log('Will add ' + plan.add.length + ' team(s): ' + plan.add.map((team) => team.teamName).join(', '));
  Logger.log('Already on ' + MIGRATION_TARGET_TAB + ': ' + (plan.existing.join(', ') || 'none'));
  Logger.log('Skipped (not this season): ' + (plan.skipped.join(', ') || 'none'));
}

function migrateRosterTracking() {
  const book = SpreadsheetApp.openById(ROSTER_MIGRATION_SPREADSHEET_ID_());
  const target = book.getSheetByName(MIGRATION_TARGET_TAB);
  const plan = planRosterMigration_();
  // The tab's own layout: the first team block (rows 1-11) is the template for every team, and the
  // row right after it (the black divider) is the template for the row between teams.
  if (!readRosterBlocks(target).length) throw new Error('Set up one team block on ' + MIGRATION_TARGET_TAB + ' first (it is used as the template).');
  writeRosterBlocks_(target, plan.add, MIGRATION_LINK_LABEL);
  Logger.log('Added ' + plan.add.length + ' team(s) to ' + MIGRATION_TARGET_TAB + '. Skipped ' + plan.existing.length + ' already there and ' + plan.skipped.length + ' not this season.');
  return plan.add.length;
}

const ROSTER_BLOCK_HEIGHT_ = 11;
const ROSTER_MIGRATION_LABELS_ = ['Starter 1:', 'Starter 2:', 'Starter 3:', 'Starter 4:', 'Starter 5:', 'Sub 1:', 'Sub 2:', 'Coach:'];

function ROSTER_MIGRATION_SPREADSHEET_ID_() {
  return '1zgbcvzSqo3hxsH20PH51y2xrODODNnUfGMgLrJGinng';
}

// The cell's link if it has one, otherwise its text when that is a URL.
function migrationLinkAt_(rich, display) {
  const url = rich && typeof rich.getLinkUrl === 'function' ? rich.getLinkUrl() : null;
  if (url) return url;
  const text = String(display || '').trim();
  if (/^https?:\/\//i.test(text)) return text;
  if (/^(www\.)?[a-z0-9-]+\.(com|org|gg|tv)\//i.test(text)) return 'https://' + text;
  return '';
}

function migrationClean_(value) {
  const text = String(value || '').trim();
  return /^(n\/?a|none|-|\.)$/i.test(text) ? '' : text;
}

function planRosterMigration_() {
  const book = SpreadsheetApp.openById(ROSTER_MIGRATION_SPREADSHEET_ID_());
  const source = book.getSheetByName(MIGRATION_SOURCE_TAB);
  const target = book.getSheetByName(MIGRATION_TARGET_TAB);
  if (!source || !target) throw new Error('Need both tabs: "' + MIGRATION_SOURCE_TAB + '" and "' + MIGRATION_TARGET_TAB + '"');
  const lastRow = source.getLastRow();
  const range = source.getRange(1, 1, lastRow, 9);
  const values = range.getDisplayValues();
  const rich = range.getRichTextValues();
  const have = {};
  readRosterBlocks(target).forEach((block) => { if (String(block.teamName || '').trim()) have[rosterKey(block.teamName)] = true; });
  const skip = {};
  MIGRATION_SKIP_TEAMS.forEach((name) => { skip[rosterKey(name)] = true; });
  const plan = { add: [], existing: [], skipped: [] };
  for (let i = 0; i < values.length; i++) {
    if (String(values[i][2]).trim().toLowerCase() !== 'full name') continue;
    const teamName = String(values[i][1]).trim();
    if (!teamName) continue;
    if (skip[rosterKey(teamName)]) { plan.skipped.push(teamName); continue; }
    if (have[rosterKey(teamName)]) { plan.existing.push(teamName); continue; }
    const twitterRow = values[i + 1] || [];
    const faceitRow = values[i + 2] || [];
    const players = [];
    let captain = '';
    for (let k = 0; k < ROSTER_MIGRATION_LABELS_.length; k++) {
      const r = values[i + 3 + k] || [];
      const links = rich[i + 3 + k] || [];
      // Columns F-H hold the FACEIT link, the HLTV link and the nationality, but not always in the
      // order of their headers, so each cell is sorted by what it holds.
      const cells = [5, 6, 7].map((c) => ({ link: migrationLinkAt_(links[c], r[c]), text: migrationClean_(r[c]) }));
      const linkTo = (host) => (cells.filter((cell) => host.test(cell.link))[0] || {}).link || '';
      const nationalityCell = cells.filter((cell) => cell.text && !cell.link && !/\.(com|org|gg|tv)\b/i.test(cell.text))[0];
      const player = {
        alias: migrationClean_(r[3]),
        discord: migrationClean_(r[4]),
        faceit: linkTo(/faceit\.com/i),
        hltv: linkTo(/hltv\.org/i),
        nationality: nationalityCell ? nationalityCell.text : '',
        steamId: String(r[8] || '').replace(/[^0-9]/g, ''),
        fullName: migrationClean_(r[2])
      };
      if (/captain/i.test(String(r[1])) && !captain) captain = player.discord || player.alias;
      players.push(player);
    }
    plan.add.push({
      teamName: teamName,
      captain: captain,
      twitter: migrationLinkAt_((rich[i + 1] || [])[1], twitterRow[1]),
      vrs: migrationClean_(twitterRow[4]),
      faceitUrl: migrationLinkAt_((rich[i + 2] || [])[1], faceitRow[1]),
      players: players
    });
  }
  return plan;
}

// One team's 11 rows on the roster tab (see "Roster tab" above).
function rosterBlockRows_(team) {
  const rows = [
    ['', 'Team', 'Captian', 'Twitter', 'FACEIT', 'HLTV', 'VRS', 'Abbreviation', 'Logo'],
    ['Team Info', team.teamName || '', team.captain || '', team.twitter || '', team.faceitUrl || '', team.hltv || '', team.vrs || '', team.abbreviation || '', team.logo || ''],
    ['Player Info', 'IGN', 'Discord', 'Twitter', 'FACEIT', 'HLTV', 'Nationality', 'SteamID64', 'Full Name']
  ];
  ROSTER_MIGRATION_LABELS_.forEach((label, index) => {
    const p = (team.players || [])[index] || {};
    rows.push([label, p.alias || '', p.discord || '', p.twitter || '', p.faceit || '', p.hltv || '', p.nationality || '', p.steamId || '', p.fullName || '']);
  });
  return rows;
}

function lookupPostCastForms(requestIds) {
  const wanted = {};
  (requestIds || []).forEach((id) => {
    const key = String(id || '').trim().toLowerCase();
    if (key) wanted[key] = String(id).trim();
  });
  const found = {};
  if (!Object.keys(wanted).length) return reply(200, { ok: true, found: found });

  const sheet = SpreadsheetApp.openById(POST_CAST_SPREADSHEET_ID).getSheetByName(POST_CAST_SHEET_NAME);
  if (!sheet) return reply(500, { ok: false, error: 'post-cast response tab "' + POST_CAST_SHEET_NAME + '" not found' });
  const lastRow = sheet.getLastRow();
  const lastColumn = sheet.getLastColumn();
  if (lastRow < 2 || lastColumn < 1) return reply(200, { ok: true, found: found });

  const values = sheet.getRange(1, 1, lastRow, lastColumn).getValues();
  const headers = values[0].map((header) => String(header).trim().toLowerCase());
  const idColumn = headers.indexOf(POST_CAST_REQUEST_ID_HEADER.toLowerCase());
  if (idColumn < 0) return reply(200, { ok: true, found: found, note: 'no "' + POST_CAST_REQUEST_ID_HEADER + '" column yet' });
  const timestampColumn = headers.indexOf('timestamp');

  for (let i = 1; i < values.length; i++) {
    const key = String(values[i][idColumn] || '').trim().toLowerCase();
    if (!key || !wanted[key] || found[wanted[key]]) continue;
    const stamp = timestampColumn >= 0 ? values[i][timestampColumn] : null;
    found[wanted[key]] = {
      submittedAt: stamp instanceof Date ? stamp.toISOString() : String(stamp || ''),
      row: i + 1
    };
  }
  return reply(200, { ok: true, found: found });
}

// Looks the column up by header ("STREAM" or the older "Stream Link/s") so staff can move it;
// falls back to column H.
function findStreamLinkColumn(sheet) {
  const lastColumn = Math.max(sheet.getLastColumn(), DEFAULT_STREAM_LINK_COLUMN);
  const headers = sheet.getRange(1, 1, 1, lastColumn).getValues()[0];
  const wanted = STREAM_LINK_HEADERS.map((header) => header.toLowerCase());
  for (let i = 0; i < headers.length; i++) {
    if (wanted.indexOf(String(headers[i]).trim().toLowerCase()) >= 0) return i + 1;
  }
  return DEFAULT_STREAM_LINK_COLUMN;
}

// Rows match on the FACEIT room ID when both links contain one, so a link typed by hand
// with a different language prefix or trailing slash still finds the bot's row. The cell may
// hold the URL itself, the word "Link" hyperlinked to it, or a =HYPERLINK("url", ...) formula.
function findRowByFaceitLink(sheet, faceitLink) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return 0;
  const wanted = faceitLinkKey(faceitLink);
  if (!wanted) return 0;
  const range = sheet.getRange(2, FACEIT_LINK_COLUMN, lastRow - 1, 1);
  const values = range.getValues();
  const rich = range.getRichTextValues();
  const formulas = range.getFormulas();
  for (let i = 0; i < values.length; i++) {
    if (faceitLinkKey(faceitLinkInCell(values[i][0], rich[i][0], formulas[i][0])) === wanted) return i + 2;
  }
  return 0;
}

function faceitLinkInCell(value, richText, formula) {
  const linked = richText && richText.getLinkUrl();
  if (linked) return linked;
  const fromFormula = String(formula || '').match(/HYPERLINK\(\s*"([^"]+)"/i);
  if (fromFormula) return fromFormula[1];
  return value;
}

// Shows the FACEIT room as the word "Link", hyperlinked to the match page.
function setFaceitLinkCell(sheet, targetRow, url) {
  const link = String(url || '').trim();
  if (!link) return;
  sheet.getRange(targetRow, FACEIT_LINK_COLUMN).setRichTextValue(
    SpreadsheetApp.newRichTextValue().setText(FACEIT_LINK_LABEL).setLinkUrl(link).build()
  );
}

// Run once by hand (select it in the editor and press Run) to tidy rows already on the sheet:
// FACEIT URLs in the MATCH column become the word "Link", and stream URLs in the STREAM column become the
// channel name, each hyperlinked to the same page. Safe to run again.
function convertLinksToLabels() {
  const sheet = getOrCreateSheet();
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return;
  const values = sheet.getRange(2, FACEIT_LINK_COLUMN, lastRow - 1, 1).getValues();
  values.forEach((cells, i) => {
    const text = String(cells[0] || '').trim();
    if (/^https?:\/\//i.test(text)) setFaceitLinkCell(sheet, i + 2, text);
  });
  const streamColumn = findStreamLinkColumn(sheet);
  for (let rowIndex = 2; rowIndex <= lastRow; rowIndex++) {
    const cell = sheet.getRange(rowIndex, streamColumn);
    const entries = readStreamLinks(cell);
    if (entries.some((entry) => entry.url)) writeStreamLinks(cell, entries);
  }
}

function faceitLinkKey(value) {
  const text = String(value || '').trim().toLowerCase();
  const room = text.match(/\/room\/(1-[0-9a-f-]{36})/);
  return room ? room[1] : text.replace(/\/+$/, '');
}

// Column A as a real date-time value: the match's Eastern wall-clock time, stored in the
// spreadsheet's own time zone so it displays exactly that. Free-text schedules stay text.
function scheduleCellValue(sheet, row) {
  if (row.scheduledAtIso) {
    const instant = new Date(row.scheduledAtIso);
    if (!isNaN(instant.getTime())) {
      const wallClock = Utilities.formatDate(instant, SCHEDULE_TIME_ZONE, 'yyyy-MM-dd HH:mm:ss');
      return Utilities.parseDate(wallClock, sheetTimeZone(sheet), 'yyyy-MM-dd HH:mm:ss');
    }
  }
  return [row.date, row.time].filter(Boolean).join(' ');
}

function sheetTimeZone(sheet) {
  return sheet.getParent().getSpreadsheetTimeZone();
}

// Sorts rows 2..last by column A. Date-times sort in time order; any text left in column A
// (a schedule the bot could not read) sorts after them.
function sortByDate(sheet) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 3) return;
  sheet.getRange(2, 1, lastRow - 1, sheet.getLastColumn()).sort({ column: DATE_TIME_COLUMN, ascending: true });
}

// The old layout had "TIME" in B1.
function hasSeparateTimeColumn(sheet) {
  return String(sheet.getRange(1, 2).getValue() || '').trim().toLowerCase() === 'time';
}

// Run ONCE by hand (select it in the editor and press Run) to switch the tab from separate Date
// and TIME columns to one DATE & TIME column. It first copies the tab to a hidden backup tab,
// then writes each row's date and time into column A as a real date-time, deletes the TIME
// column and sorts. Rows whose date can't be read keep their text and are counted in the log.
// Running it again does nothing.
function combineDateAndTime() {
  const sheet = getOrCreateSheet();
  if (!hasSeparateTimeColumn(sheet)) {
    Logger.log('Nothing to do: ' + SHEET_NAME + ' already has one DATE & TIME column.');
    return;
  }
  const spreadsheet = sheet.getParent();
  const zone = spreadsheet.getSpreadsheetTimeZone();
  const backupName = SHEET_NAME + ' backup ' + Utilities.formatDate(new Date(), zone, 'yyyy-MM-dd HH.mm');
  sheet.copyTo(spreadsheet).setName(backupName).hideSheet();

  const lastRow = sheet.getLastRow();
  let converted = 0;
  const unreadable = [];
  if (lastRow >= 2) {
    const range = sheet.getRange(2, 1, lastRow - 1, 2);
    const values = range.getValues();
    const shown = range.getDisplayValues();
    let previousDate = '';
    const combined = values.map((cells, i) => {
      const dateText = String(shown[i][0] || '').trim();
      const timeText = String(shown[i][1] || '').trim();
      let dateKey = dateKeyFromValue(cells[0], zone);
      // Older rows only wrote the date on a day's first match.
      if (!dateKey && !dateText && timeText) dateKey = previousDate;
      if (dateKey) previousDate = dateKey;
      if (!dateKey) {
        if (dateText || timeText) unreadable.push(i + 2);
        return [[dateText, timeText].filter(Boolean).join(' ')];
      }
      converted++;
      return [Utilities.parseDate(dateKey + ' ' + timeKeyFromValue(cells[1], zone), zone, 'yyyy-MM-dd HH:mm:ss')];
    });
    sheet.getRange(2, 1, combined.length, 1).setValues(combined);
  }
  sheet.deleteColumn(2);
  sheet.getRange(1, 1).setValue(DATE_TIME_HEADER).setFontWeight('bold');
  if (sheet.getMaxRows() > 1) sheet.getRange(2, 1, sheet.getMaxRows() - 1, 1).setNumberFormat(DATE_TIME_FORMAT);
  sortByDate(sheet);
  Logger.log('Combined ' + converted + ' row(s). Backup tab: "' + backupName + '" (hidden).'
    + (unreadable.length ? ' Could not read the date on row(s) ' + unreadable.join(', ') + ' (before sorting); their text was kept in column A.' : ''));
}

function dateKeyFromValue(value, zone) {
  if (value instanceof Date && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, zone, 'yyyy-MM-dd');
  }

  const text = String(value || '').trim().replace(/^[A-Za-z]+,\s*/, '');
  if (!text) return '';
  const months = {
    jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
    jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12
  };
  const named = text.match(/^([A-Za-z]+)\.?\s+(\d{1,2}),\s*(\d{2,4})$/);
  if (named && months[named[1].slice(0, 3).toLowerCase()]) {
    const year = named[3].length === 2 ? '20' + named[3] : named[3];
    return year + '-' + pad2(months[named[1].slice(0, 3).toLowerCase()]) + '-' + pad2(named[2]);
  }
  const numeric = text.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{2,4})$/);
  if (!numeric) return '';
  const year = numeric[3].length === 2 ? '20' + numeric[3] : numeric[3];
  return year + '-' + pad2(numeric[1]) + '-' + pad2(numeric[2]);
}

function timeKeyFromValue(value, zone) {
  if (value instanceof Date && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, zone, 'HH:mm:ss');
  }

  const text = String(value || '').trim();
  const twelveHour = text.match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)\b/i);
  if (twelveHour) {
    let hour = Number(twelveHour[1]) % 12;
    if (twelveHour[3].toUpperCase() === 'PM') hour += 12;
    return pad2(hour) + ':' + pad2(twelveHour[2] || 0) + ':00';
  }
  const twentyFourHour = text.match(/^(\d{1,2}):(\d{2})/);
  return twentyFourHour
    ? pad2(twentyFourHour[1]) + ':' + pad2(twentyFourHour[2]) + ':00'
    : '00:00:00';
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function getOrCreateSheet() {
  const spreadsheet = SPREADSHEET_ID
    ? SpreadsheetApp.openById(SPREADSHEET_ID)
    : SpreadsheetApp.getActiveSpreadsheet();
  if (!spreadsheet) {
    throw new Error('No spreadsheet: set SPREADSHEET_ID at the top of the script');
  }
  let sheet = spreadsheet.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = spreadsheet.insertSheet(SHEET_NAME);
  }
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
    sheet.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

// Apps Script web apps always answer HTTP 200; the real status lives in the JSON body.
function reply(status, payload) {
  return ContentService
    .createTextOutput(JSON.stringify({ status: status, ...payload }))
    .setMimeType(ContentService.MimeType.JSON);
}
