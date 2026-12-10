import 'dotenv/config';
import { DEFAULT_ROLE_SYNC_PAIRS } from './roleSync.js';

const required = [
  'DISCORD_TOKEN',
  'DISCORD_CLIENT_ID',
  'DISCORD_GUILD_ID',
  'FACEIT_API_KEY',
  'FACEIT_SOURCES'
];

export function getConfig() {
  const missing = required.filter((key) => !process.env[key]);
  if (missing.length) {
    throw new Error(`Missing environment values: ${missing.join(', ')}`);
  }

  const faceitSources = process.env.FACEIT_SOURCES
    .split(',')
    .map(parseFaceitSource)
    .filter(Boolean);

  if (!faceitSources.length) {
    throw new Error('FACEIT_SOURCES must include at least one source');
  }

  // Tournament Operations can do everything staff and admins can on the bot. These IDs are always
  // added to the authorized staff list, even when AUTHORIZED_STAFF_ROLE_IDS is set.
  const tournamentOpsRoleIds = parseSnowflakeList(process.env.TOURNAMENT_OPS_ROLE_IDS ?? '1474118305169019163');

  const commandGuildIds = [
    process.env.DISCORD_GUILD_ID,
    ...parseSnowflakeList(process.env.DISCORD_COMMAND_GUILD_IDS || '')
  ].filter((value, index, values) => value && values.indexOf(value) === index);

  const websiteEndpoint = process.env.WEBSITE_ENDPOINT?.trim() || '';
  const websiteApiKey = process.env.CROSSFIREBOT_API_KEY?.trim() || process.env.WEBSITE_API_KEY?.trim() || '';
  if (websiteEndpoint && !/^https?:\/\//i.test(websiteEndpoint)) {
    throw new Error('WEBSITE_ENDPOINT must be an http(s) URL');
  }
  if (websiteEndpoint && !websiteApiKey) {
    throw new Error('CROSSFIREBOT_API_KEY or WEBSITE_API_KEY is required when WEBSITE_ENDPOINT is set');
  }

  // Playoff vetoes sent to the website as they happen (src/vetoPublisher.js). Empty = not sent.
  const vetoWebsiteEndpoint = process.env.VETO_WEBSITE_ENDPOINT?.trim() || '';
  const vetoWebsiteApiKey = process.env.VETO_WEBSITE_API_KEY?.trim() || websiteApiKey;
  if (vetoWebsiteEndpoint && !/^https?:\/\//i.test(vetoWebsiteEndpoint)) {
    throw new Error('VETO_WEBSITE_ENDPOINT must be an http(s) URL');
  }
  if (vetoWebsiteEndpoint && !vetoWebsiteApiKey) {
    throw new Error('VETO_WEBSITE_API_KEY (or CROSSFIREBOT_API_KEY) is required when VETO_WEBSITE_ENDPOINT is set');
  }

  // Bracket picks read the same website as the caster streams (public endpoints, no key).
  let picksBaseUrl = process.env.PICKS_BASE_URL?.trim().replace(/\/+$/, '') || '';
  if (!picksBaseUrl && websiteEndpoint) picksBaseUrl = new URL(websiteEndpoint).origin;
  if (!picksBaseUrl) picksBaseUrl = 'https://www.crossfire.to';
  if (!/^https?:\/\//i.test(picksBaseUrl)) {
    throw new Error('PICKS_BASE_URL must be an http(s) URL');
  }

  const scheduleSheetWebhookUrl = process.env.SCHEDULE_SHEET_WEBHOOK_URL?.trim() || '';
  if (scheduleSheetWebhookUrl && !/^https?:\/\//i.test(scheduleSheetWebhookUrl)) {
    throw new Error('SCHEDULE_SHEET_WEBHOOK_URL must be an http(s) URL');
  }
  if (scheduleSheetWebhookUrl && !process.env.SCHEDULE_SHEET_SECRET?.trim()) {
    throw new Error('SCHEDULE_SHEET_SECRET is required when SCHEDULE_SHEET_WEBHOOK_URL is set');
  }

  // ADMIN_CHANNEL_ID: one #admin-inbox for every admin alert. When it is set, tickets, !calladmin,
  // roster changes, schedule approvals and checks, veto staff alerts, stream requests, streaming
  // applications and main stream post-cast forms all go there, and the separate channel settings
  // (TICKET_ALERT_, CALL_ADMIN_, ROSTER_CHANGE_, ADMIN_SCHEDULE_, VETO_STAFF_, STREAM_REQUEST_,
  // CASTER_APPLICATION_, MAINSTREAM_FORM_CHANNEL_ID) are ignored. Arena tickets keep their own channel.
  const adminChannelId = parseSnowflakeList(process.env.ADMIN_CHANNEL_ID || '')[0] || null;
  const inbox = (channelId) => adminChannelId || channelId;

  const rosterSpreadsheetId = process.env.ROSTER_SPREADSHEET_ID || '1zgbcvzSqo3hxsH20PH51y2xrODODNnUfGMgLrJGinng';

  return {
    discordToken: process.env.DISCORD_TOKEN,
    discordClientId: process.env.DISCORD_CLIENT_ID,
    discordGuildId: process.env.DISCORD_GUILD_ID,
    commandGuildIds,
    discordStaffRoleId: process.env.DISCORD_STAFF_ROLE_ID || null,
    adminChannelId,
    adminScheduleChannelId: inbox(process.env.ADMIN_SCHEDULE_CHANNEL_ID || null),
    callAdminChannelId: inbox(process.env.CALL_ADMIN_CHANNEL_ID || process.env.ADMIN_SCHEDULE_CHANNEL_ID || null),
    adminAlertRoleIds: parseCsvValue(process.env.ADMIN_ALERT_ROLE_IDS || ''),
    rosterTicketChannelId: process.env.ROSTER_TICKET_CHANNEL_ID || '1418725495545004175',
    matchAccessRoleIds: parseCsvValue(process.env.MATCH_ACCESS_ROLE_IDS || '1128907825167482900,1353921199016644700'),
    matchAccessRoleNames: parseCsvValue(process.env.MATCH_ACCESS_ROLE_NAMES || ''),
    scheduleOverrideRoleIds: parseCsvValue(process.env.SCHEDULE_OVERRIDE_ROLE_IDS || '1128907825167482900'),
    tournamentOpsRoleIds,
    authorizedStaffRoleIds: [...new Set([
      ...parseSnowflakeList(process.env.AUTHORIZED_STAFF_ROLE_IDS || [
        process.env.DISCORD_STAFF_ROLE_ID,
        ...parseSnowflakeList(process.env.ADMIN_ALERT_ROLE_IDS || '')
      ].filter(Boolean).join(',')),
      ...tournamentOpsRoleIds
    ])],
    // Staff roles copied from INTERNAL to COMMUNITY (src/roleSync.js); source=target, one way.
    roleSyncPairs: parseRoleSyncPairs(process.env.ROLE_SYNC_PAIRS || DEFAULT_ROLE_SYNC_PAIRS),
    teamRoleIds: parseTeamRoleIds(process.env.TEAM_ROLE_IDS || ''),
    matchChannelIds: parseMatchChannelIds(process.env.MATCH_CHANNEL_IDS || ''),
    roundCategoryIds: parseRoundCategoryIds(process.env.ROUND_CATEGORY_IDS || ''),
    createMissingMatchTeamRoles: process.env.CREATE_MISSING_MATCH_TEAM_ROLES === 'true',
    createMissingTeamRoles: process.env.CREATE_MISSING_TEAM_ROLES === 'true',
    createNewSeasonTeamRoles: process.env.CREATE_NEW_SEASON_TEAM_ROLES === 'true',
    faceitApiKey: process.env.FACEIT_API_KEY,
    faceitSources,
    faceitScheduleEndpoint: process.env.FACEIT_SCHEDULE_ENDPOINT || null,
    port: Number(process.env.PORT || process.env.WEBHOOK_PORT || 0) || null,
    sclApiKey: process.env.SCL_API_KEY || null,
    sclWebhookSecret: process.env.SCL_WEBHOOK_SECRET || null,
    sclWebhookPath: process.env.SCL_WEBHOOK_PATH || '/webhooks/scl',
    googleSheetCsvUrl: process.env.GOOGLE_SHEET_CSV_URL || null,
    seasonParticipantRoleId: process.env.SEASON_PARTICIPANT_ROLE_ID || null,
    seasonParticipantRoleName: process.env.SEASON_PARTICIPANT_ROLE_NAME || 'Season Participant',
    teamCaptainRoleId: process.env.TEAM_CAPTAIN_ROLE_ID || null,
    teamCaptainRoleName: process.env.TEAM_CAPTAIN_ROLE_NAME || 'Team Captain',
    updateTeamNicknames: process.env.UPDATE_TEAM_NICKNAMES !== 'false',
    teamMappingSeasonId: process.env.TEAM_MAPPING_SEASON_ID || faceitSources[0]?.id || 'default',
    playoffSourceIds: parseCsvValue(process.env.PLAYOFF_SOURCE_IDS || faceitSources
      .filter((source) => /playoff/i.test(source.name || ''))
      .map((source) => source.id)
      .join(',')),
    vetoMapPool: parseCsvValue(process.env.VETO_MAP_POOL || ''),
    vetoSeeds: parseNamedNumbers(process.env.VETO_SEEDS || ''),
    // Anyone with a team's role can make that team's veto choices; VETO_CAPTAIN_ONLY=true limits
    // it to the mapped captain (and stand-ins named with /cf veto action:standin).
    vetoCaptainOnly: process.env.VETO_CAPTAIN_ONLY === 'true',
    // Each veto turn (first-action choice, ban, pick, side) has this long; when it runs out the
    // team and staff are pinged. Teams are pinged VETO_NOTICE_MINUTES before match time that the
    // veto is in their match room; it starts VETO_START_MINUTES before match time.
    vetoTurnSeconds: Math.max(15, Number(process.env.VETO_TURN_SECONDS || 120) || 120),
    vetoNoticeMinutes: Math.max(1, Number(process.env.VETO_NOTICE_MINUTES || 60) || 60),
    vetoStartMinutes: Math.max(1, Number(process.env.VETO_START_MINUTES || 20) || 20),
    // Both teams are pinged once more this many minutes before the veto starts (0 = off).
    vetoSoonMinutes: /^\d+$/.test(String(process.env.VETO_SOON_MINUTES ?? '').trim()) ? Number(process.env.VETO_SOON_MINUTES) : 5,
    // Empty = the built-in text: the team that didn't pick the map chooses its side; deciders are a knife round.
    vetoSidePolicy: process.env.VETO_SIDE_POLICY?.trim() || '',
    vetoAdvantageTeam: process.env.VETO_ADVANTAGE_TEAM || null,
    vetoStaffChannelId: inbox(process.env.VETO_STAFF_CHANNEL_ID || process.env.ADMIN_SCHEDULE_CHANNEL_ID || null),
    streamRequestChannelId: inbox(process.env.STREAM_REQUEST_CHANNEL_ID || null),
    // Main stream post-cast forms: posted (and nudged) in this channel, pinging these people.
    // Defaults: #CommunityStreamRequest; Crown and BignTallMatt.
    mainStreamFormChannelId: inbox(process.env.MAINSTREAM_FORM_CHANNEL_ID || '1558684878743150693'),
    mainStreamFormUserIds: parseCsvValue(process.env.MAINSTREAM_FORM_USER_IDS || '252433882991820810,206446410042834945'),
    // Main stream matches before this moment never get the form (so old matches aren't posted at once).
    mainStreamFormSince: process.env.MAINSTREAM_FORM_SINCE || '2026-11-10T12:00:00Z',
    // Streaming Application form: each new response is posted in this channel (#CommunityStreamRequest)
    // pinging these people (BignTallMatt). The sheet link goes on the card.
    // /roster-change: the roster sheet (Crossfire Player Tracking > Roster Tracking) and where
    // admins are told to update FACEIT (Roster Change Requests), pinging these roles.
    rosterSpreadsheetId,
    rosterSheetName: process.env.ROSTER_SHEET_NAME || 'Roster Tracking',
    // Every roster change adds rows here (made by the script the first time): Date, Team, Action,
    // Player (linked to FACEIT), Role/Spot, Requested by.
    rosterHistorySheetName: process.env.ROSTER_HISTORY_SHEET_NAME || 'Roster History',
    rosterChangeChannelId: inbox(process.env.ROSTER_CHANGE_CHANNEL_ID || '1569823541858410507'),
    // Twitter, FACEIT and HLTV are written as hyperlinks showing this text (the tab uses "…").
    rosterLinkLabel: process.env.ROSTER_LINK_LABEL || '…',
    rosterChangePingRoleIds: parseCsvValue(process.env.ROSTER_CHANGE_PING_ROLE_IDS || process.env.ADMIN_ALERT_ROLE_IDS || ''),
    // Team registration (/cf registration): each season gets three tabs on this spreadsheet (default:
    // "2027 RnR"), copied from Roster Tracking so they look like it: "<season> Registrations" (every
    // sign-up, for staff), "<season> Registrations (Public)" (no Discord, SteamID64, full names,
    // emails or dates of birth) and "<season> Roster Tracking" (paid teams). The public tab can go
    // on a spreadsheet of its own instead (REGISTRATION_PUBLIC_SPREADSHEET_ID), so the staff one is
    // never shared. Logos are saved in this Drive folder of the sheet script's owner. The review
    // channel is set with /cf registration (this is only the starting value).
    registrationSpreadsheetId: process.env.REGISTRATION_SPREADSHEET_ID?.trim() || '1EcROTTWvRfO9O5_O1pEtZXEcYyg3DojnfM3tKgKuI1Q',
    registrationPublicSpreadsheetId: process.env.REGISTRATION_PUBLIC_SPREADSHEET_ID?.trim() || '',
    registrationLogoFolder: process.env.REGISTRATION_LOGO_FOLDER || 'Crossfire Registration Logos',
    registrationReviewChannelId: /^\d{15,25}$/.test(String(process.env.REGISTRATION_REVIEW_CHANNEL_ID || '').trim()) ? String(process.env.REGISTRATION_REVIEW_CHANNEL_ID).trim() : null,
    // Crossfire Arena 10mans: when the draft on FACEIT is done, each team gets a private voice
    // channel in the Arena category and its players are dragged in; at the end everyone goes back
    // to the Queue. ARENA_ENABLED=false turns it off. ARENA_HUB_ID is the "Arena Queue" hub (the
    // games live there, not in the Crossfire Arena club itself).
    arenaEnabled: !/^(false|0|off|no)$/i.test(process.env.ARENA_ENABLED || ''),
    arenaHubId: process.env.ARENA_HUB_ID || 'ae1514c3-0041-4946-8d4f-10772d82e170',
    arenaCategoryId: process.env.ARENA_CATEGORY_ID || '1457485148042821874',
    arenaQueueChannelId: process.env.ARENA_QUEUE_CHANNEL_ID || '1457486037151518770',
    arenaInfoChannelId: process.env.ARENA_INFO_CHANNEL_ID || '1457485691503251600',
    // Arena games in Discord (src/arenaHub.js). arena-games gets a card per game and the pinned
    // live board; arena-data gets the pinned leaderboard and the Monday recap.
    // ARENA_HUB_FEATURES=false turns these off (the team voice channels keep working).
    arenaHubFeatures: !/^(false|0|off|no)$/i.test(process.env.ARENA_HUB_FEATURES || ''),
    arenaGamesChannelId: process.env.ARENA_GAMES_CHANNEL_ID || '1571983572116570122',
    // The pinned queue status in arena-games. Off: FACEIT's API does not return who is waiting
    // in the hub queue. true shows who is in the Queue voice channel instead.
    arenaQueueStatus: /^(true|1|on|yes)$/i.test(process.env.ARENA_QUEUE_STATUS || ''),
    // Gladiator, the role for active Arena players: on; ARENA_GLADIATORS=false turns it off. The role is
    // found by name or made; ARENA_GLADIATOR_ROLE_ID names it instead.
    arenaGladiators: !/^(false|0|off|no)$/i.test(process.env.ARENA_GLADIATORS || ''),
    // The DMs that warn a holder their timer is running: parked, off unless ARENA_GLADIATOR_DMS=true.
    arenaGladiatorDms: /^(true|1|on|yes)$/i.test(process.env.ARENA_GLADIATOR_DMS || ''),
    arenaGladiatorRoleId: /^[0-9]{15,25}$/.test(process.env.ARENA_GLADIATOR_ROLE_ID || '') ? process.env.ARENA_GLADIATOR_ROLE_ID : '',
    // The Gladiator channel: "welcome to the pit" / "left the pit" posts, pinging who got or lost the role. none = no posts.
    arenaGladiatorChannelId: /^[0-9]{15,25}$/.test(String(process.env.ARENA_GLADIATOR_CHANNEL_ID ?? '1578468384344113295').trim()) ? String(process.env.ARENA_GLADIATOR_CHANNEL_ID ?? '1578468384344113295').trim() : '',
    // The card posted in arena-games while the captains are picking. ARENA_DRAFT_CARD=false turns it off.
    arenaDraftCard: !/^(false|0|off|no)$/i.test(process.env.ARENA_DRAFT_CARD || ''),
    arenaDataChannelId: process.env.ARENA_DATA_CHANNEL_ID || '1571982492439683143',
    // Rank-ups ("X just reached Ember") go to Arena chat, one message per game. Empty = the
    // channel named "arena-chat" (found by name); none found = arena-data.
    arenaChatChannelId: process.env.ARENA_CHAT_CHANNEL_ID || '',
    // Where Arena votes (/arena poll) are posted: the Arena bulletin channel.
    arenaPollChannelId: process.env.ARENA_POLL_CHANNEL_ID || '1457611549542715544',
    // The clock the Monday recap and the daily decay run on, and their times (24-hour HH:MM).
    arenaTimeZone: process.env.ARENA_TIME_ZONE?.trim() || 'America/Chicago',
    arenaRecapTime: arenaClock(process.env.ARENA_RECAP_TIME, '12:00'),
    arenaDecayTime: arenaClock(process.env.ARENA_DECAY_TIME, '05:00'),
    // How many rows the pinned CF Rating leaderboard (all time) shows.
    arenaRatingBoardSize: Math.min(40, Math.max(3, Number(process.env.ARENA_RATING_BOARD_SIZE || 20) || 20)),
    // How many rows the pinned season leaderboard shows.
    arenaLeaderboardSize: Math.min(40, Math.max(3, Number(process.env.ARENA_LEADERBOARD_SIZE || 25) || 25)),
    // CF Rating: every number can be tuned here without touching the code.
    arenaRating: {
      startRating: arenaNumber('ARENA_RATING_START', 1000),
      kPlacement: arenaNumber('ARENA_RATING_K_PLACEMENT', 48),
      kNormal: arenaNumber('ARENA_RATING_K_NORMAL', 32),
      placementGames: arenaNumber('ARENA_RATING_PLACEMENT_GAMES', 5),
      decayGraceDays: arenaNumber('ARENA_RATING_DECAY_GRACE_DAYS', 7),
      decayPerDay: arenaNumber('ARENA_RATING_DECAY_PER_DAY', 5),
      decayFloor: arenaNumber('ARENA_RATING_DECAY_FLOOR', 1000),
      decayMaxPerStretch: arenaNumber('ARENA_RATING_DECAY_MAX_PER_STRETCH', 100),
      rankXMinRating: arenaNumber('ARENA_RATING_RANK_X_MIN', 1400),
      rankXSlots: arenaNumber('ARENA_RATING_RANK_X_SLOTS', 10),
      lossProt50At: arenaNumber('ARENA_RATING_LOSS_PROT_50_AT', 1.30),
      lossProt75At: arenaNumber('ARENA_RATING_LOSS_PROT_75_AT', 1.15),
      // Loss protection compares a player with their own team by HLTV Rating 1.0 ('hltv') or ADR ('adr').
      protectionStat: /^adr$/i.test(process.env.ARENA_RATING_PROTECTION_STAT || '') ? 'adr' : 'hltv'
    },
    // The rank roles (Spark, Ember, Blaze, Inferno, Rank X, Rank X 👑) are found by name or made
    // by the bot and remembered. ARENA_RANK_ROLE_IDS (spark=ID,ember=ID,...) names them instead.
    arenaRankRoleIds: Object.fromEntries(String(process.env.ARENA_RANK_ROLE_IDS || '').split(/[,;]/).map((entry) => entry.split('=').map((part) => part.trim())).filter(([key, id]) => key && /^[0-9]{15,25}$/.test(id || ''))),
    // Who may use /arena rating (besides the bot's admin staff): 🛠️ Staff and Arena Admin.
    arenaRatingStaffRoleIds: parseCsvValue(process.env.ARENA_RATING_STAFF_ROLE_IDS || '1409219330855403660,1457619725390708890'),
    // FACEIT player ids that are banned: rating kept, hidden from the leaderboard and Rank X
    // (staff can also mark players with /arena rating ban).
    arenaBannedFaceitIds: parseCsvValue(process.env.ARENA_BANNED_FACEIT_IDS || ''),
    // 🛠️ Staff, Arena Admin, Arena Operations: can join every Arena team channel and use the staff /arena commands.
    arenaStaffRoleIds: parseCsvValue(process.env.ARENA_STAFF_ROLE_IDS || '1409219330855403660,1457619725390708890,1472418870705913976'),
    // Where "someone tried to claim a FACEIT account that's already linked" goes (default: the
    // calladmin alert channel; none = not posted).
    arenaStaffLogChannelId: process.env.ARENA_STAFF_LOG_CHANNEL_ID || '',
    arenaPollSeconds: Math.max(10, Number(process.env.ARENA_POLL_SECONDS || 20) || 20),
    arenaTeamSize: Math.max(1, Number(process.env.ARENA_TEAM_SIZE || 5) || 5),
    // After a game ends the team channels stay this long, then everyone in them is moved to the
    // Queue and the channels are deleted (0 = straight away).
    arenaEndDelaySeconds: /^[0-9]+$/.test(String(process.env.ARENA_END_DELAY_SECONDS ?? '').trim()) ? Number(process.env.ARENA_END_DELAY_SECONDS) : 30,
    // Reaction roles on the /arena roles message: react to get the role, unreact to drop it.
    arenaReactionRoles: [
      { emoji: '🎮', roleId: process.env.ARENA_ROLE_ID || '1457613938844766300', label: 'Crossfire Arena', description: '' },
      { emoji: '🔔', roleId: process.env.ARENA_GAME_PING_ROLE_ID || '1457613942443475080', label: 'Game Ping', description: 'get pinged when there are games' }
    ],
    // Join To Create voice: joining the channel makes a personal voice channel next to it and
    // moves you in; it's deleted when empty. With no JOIN_TO_CREATE_CHANNEL_ID the bot makes the
    // category and channel itself (once) and remembers them. JOIN_TO_CREATE_EXTRA_CHANNEL_IDS
    // are more Join To Create channels on top of that one, in any server the bot is in (e.g. the
    // staff Discord).
    joinToCreateEnabled: !/^(false|0|off|no)$/i.test(process.env.JOIN_TO_CREATE_ENABLED || ''),
    joinToCreateChannelId: process.env.JOIN_TO_CREATE_CHANNEL_ID || '',
    joinToCreateExtraChannelIds: parseSnowflakeList(process.env.JOIN_TO_CREATE_EXTRA_CHANNEL_IDS ?? '1580039360970227763'),
    joinToCreateCategoryName: process.env.JOIN_TO_CREATE_CATEGORY_NAME || '🔊 Voice',
    joinToCreateChannelName: process.env.JOIN_TO_CREATE_CHANNEL_NAME || '➕ Join To Create',
    // Support tickets: each ticket's transcript goes to Support Receipts when it closes. Ticket
    // channels are created in TICKET_CATEGORY_ID (the Support category).
    ticketReceiptsChannelId: process.env.TICKET_RECEIPTS_CHANNEL_ID || '1418723351073132594',
    ticketCategoryId: process.env.TICKET_CATEGORY_ID || '1128908635133706260', // the Support category
    // When a ticket opens, an alert pings Tournament Operations in this channel.
    ticketAlertChannelId: inbox(process.env.TICKET_ALERT_CHANNEL_ID || '1570180203026849792'),
    ticketAlertRoleIds: parseSnowflakeList(process.env.TICKET_ALERT_ROLE_IDS ?? tournamentOpsRoleIds.join(',')),
    // Everyone can open tickets from the panel. Set TICKETS_STAFF_ONLY=true to let only staff
    // open them (for testing a change).
    ticketsStaffOnly: /^(true|1|on|yes)$/i.test(String(process.env.TICKETS_STAFF_ONLY || '').trim()),
    // Arena / 10mans tickets: these league-server roles (Arena Admin, Arena Operations) can see,
    // claim and close them. The alert goes to #arena-tickets in CROSSFIRE INTERNAL and pings that
    // server's Arena role (who can also Claim from the alert).
    arenaTicketRoleIds: parseSnowflakeList(process.env.ARENA_TICKET_ROLE_IDS || '1457619725390708890,1472418870705913976'),
    arenaTicketAlertChannelId: process.env.ARENA_TICKET_ALERT_CHANNEL_ID || '1570564615321026682',
    arenaTicketAlertRoleIds: parseSnowflakeList(process.env.ARENA_TICKET_ALERT_ROLE_IDS || '1474117600727535708'),
    casterApplicationChannelId: inbox(process.env.CASTER_APPLICATION_CHANNEL_ID || '1558684878743150693'),
    casterApplicationPingIds: parseCsvValue(process.env.CASTER_APPLICATION_PING_IDS || '206446410042834945'),
    casterApplicationSheetUrl: process.env.CASTER_APPLICATION_SHEET_URL || 'https://docs.google.com/spreadsheets/d/1rQGdrdrrbh94ZR_EL12uCqcQwHR6A4VR9SBDbjXGJZY/edit?gid=37125937#gid=37125937',
    // Optional: "live now" board channel. Empty = the Going live / End broadcast buttons are not offered.
    liveNowChannelId: process.env.LIVE_NOW_CHANNEL_ID || null,
    // Optional: where `/cf mainstream` posts connection details for the official broadcast.
    requestIpChannelId: process.env.REQUEST_IP_CHANNEL_ID || null,
    // Optional: the official CROSSFIRE stream link, shown to teams when the main stream covers them.
    // The official stream channels staff pick from for a main stream match. The first is the default.
    mainStreamUrls: parseCsvValue(process.env.MAIN_STREAM_URLS || 'https://twitch.tv/playcrossfire,https://twitch.tv/playcrossfirecs,https://twitch.tv/playcrossfirecs2'),
    // Where the main stream production schedule post goes (the Schedule channel).
    productionScheduleChannelId: process.env.PRODUCTION_SCHEDULE_CHANNEL_ID || '1473807016643264522',
    // Optional: when set, `/request stream` only works in these channels.
    streamCommunityChannelIds: parseSnowflakeList(process.env.STREAM_COMMUNITY_CHANNEL_IDS || ''),
    // Upcoming Matches post (daily and /cf upcoming). Defaults to the community casters channel.
    openMatchesChannelId: process.env.OPEN_MATCHES_CHANNEL_ID || '1444895003691319336',
    // Role pinged by the daily post (the Community Caster role).
    communityCasterRoleId: process.env.COMMUNITY_CASTER_ROLE_ID || '1565414651376705607',
    // Eastern time of the daily post, 24-hour HH:MM.
    openMatchesPostTime: /^([01]?\d|2[0-3]):[0-5]\d$/.test(String(process.env.OPEN_MATCHES_POST_TIME || '').trim())
      ? String(process.env.OPEN_MATCHES_POST_TIME).trim()
      : '17:00',
    // Crew availability, read from the PROD SCHEDULE / Admin Schedule tabs through the same Apps Script.
    // CREW_AVAILABILITY=off turns it off.
    crewAvailabilityEnabled: !/^(0|false|off|no)$/i.test(String(process.env.CREW_AVAILABILITY || '').trim()),
    crewAvailabilitySyncMinutes: Math.max(5, Number(process.env.CREW_AVAILABILITY_SYNC_MINUTES || 10) || 10),
    // How long a main stream match runs, for "is this person free for the whole match".
    crewMatchLengthMinutes: Math.max(30, Number(process.env.CREW_MATCH_LENGTH_MINUTES || 180) || 180),
    // Optional: where crew alerts go ("can't make it", availability changed, reminders sent).
    // Empty = the alert is DMed to whoever set that crew.
    crewAlertsChannelId: process.env.CREW_ALERTS_CHANNEL_ID || null,
    // Sunday reminder to fill in next week, Eastern 24-hour HH:MM.
    crewReminderTime: /^([01]?\d|2[0-3]):[0-5]\d$/.test(String(process.env.CREW_REMINDER_TIME || '').trim())
      ? String(process.env.CREW_REMINDER_TIME).trim()
      : '18:00',
    // Caster prep packs: posted here for main stream matches, this many minutes before.
    prepChannelId: process.env.PREP_CHANNEL_ID || '1569447282716311584',
    prepLeadMinutes: Math.max(10, Number(process.env.PREP_LEAD_MINUTES || 45) || 45),
    // Social info for the Social Media team: daily "Tonight on stream" at SOCIAL_POST_TIME (Eastern),
    // a card per main stream match SOCIAL_CARD_LEAD_MINUTES before it, weekly cards on Mondays.
    socialChannelId: process.env.SOCIAL_CHANNEL_ID || '1473806928865005802',
    socialPostTime: /^([01]?\d|2[0-3]):[0-5]\d$/.test(String(process.env.SOCIAL_POST_TIME || '').trim())
      ? String(process.env.SOCIAL_POST_TIME).trim()
      : '16:00',
    // #FireCrown: the bot posts it at most once per this many seconds per channel (0 = every time).
    fireCrownCooldownSeconds: /^\d+$/.test(String(process.env.FIRECROWN_COOLDOWN_SECONDS || '').trim()) ? Number(process.env.FIRECROWN_COOLDOWN_SECONDS) : 60,
    // How many teams per group go through to the playoffs (for "a loss knocks them out").
    groupAdvanceCount: Math.max(1, Number(process.env.GROUP_ADVANCE_COUNT || 2) || 2),
    // Pinged on a main stream change notice when the match has no Social Media person (the Media team role). SOCIAL_PING_ROLE_ID=none = no ping.
    socialPingRoleId: /^\d{5,25}$/.test(String(process.env.SOCIAL_PING_ROLE_ID ?? '1474118209966968842').trim()) ? String(process.env.SOCIAL_PING_ROLE_ID ?? '1474118209966968842').trim() : null,
    socialCardLeadMinutes: Math.max(30, Number(process.env.SOCIAL_CARD_LEAD_MINUTES || 120) || 120),
    // The production team role: may use /cf prep and /crossfire teamnotes.
    prodRoleId: process.env.PROD_ROLE_ID || '1474117290600562920',
    // Linked in the reminder DM.
    availabilitySheetUrl: process.env.AVAILABILITY_SHEET_URL || 'https://docs.google.com/spreadsheets/d/1I4lcVFTOG9C1ju_50YJHVi3TCe_694_vkKCxzIXeIso/edit',
    // Optional: restrict accepted stream platforms (twitch, youtube, kick). Empty = all.
    streamAllowedPlatforms: parseCsvValue(process.env.STREAM_ALLOWED_PLATFORMS || '').map((value) => value.toLowerCase()),
    // Website integration for approved streams. Empty endpoint = log-only mode.
    websiteEndpoint: websiteEndpoint || null,
    websiteApiKey: websiteApiKey || null,
    websiteTimeoutSeconds: Math.max(1, Number(process.env.WEBSITE_TIMEOUT_SECONDS || 10) || 10),
    websiteMaxAttempts: Math.max(1, Number(process.env.WEBSITE_MAX_ATTEMPTS || 3) || 3),
    // Playoff vetoes to the website (src/vetoPublisher.js). Empty endpoint = not sent. Uses the
    // WEBSITE_TIMEOUT_SECONDS and WEBSITE_MAX_ATTEMPTS above.
    vetoWebsiteEndpoint: vetoWebsiteEndpoint || null,
    vetoWebsiteApiKey: vetoWebsiteApiKey || null,
    // Google Sheet schedule log through an Apps Script web app. Empty URL = log-only mode.
    // Playoff bracket picks (src/picks.js): /picks, lock reminders, the "locked" post and standings
    // posts, all read from the website. PICKS_ENABLED=false turns the scheduled posts off.
    picksEnabled: !/^(false|0|off|no)$/i.test(process.env.PICKS_ENABLED || ''),
    picksBaseUrl,
    picksEventId: process.env.PICKS_EVENT_ID?.trim() || 'crossfire-season-7',
    picksEventName: process.env.PICKS_EVENT_NAME?.trim() || 'Season 7 Playoffs',
    // Where the posts go (default: the Picks channel).
    picksChannelId: parseSnowflakeList(process.env.PICKS_CHANNEL_ID || '1571928258319097958')[0] || '',
    // Optional: how many decided picks mean the bracket is over. Empty = when every pick of the
    // fullest bracket is decided.
    picksTotalMatches: Math.max(0, Number(process.env.PICKS_TOTAL_MATCHES || 0) || 0),
    scheduleSheetWebhookUrl: scheduleSheetWebhookUrl || null,
    scheduleSheetSecret: process.env.SCHEDULE_SHEET_SECRET?.trim() || null,
    scheduleSheetTimeoutSeconds: Math.max(1, Number(process.env.SCHEDULE_SHEET_TIMEOUT_SECONDS || 45) || 45),
    streamStaffGuildId: process.env.STREAM_STAFF_GUILD_ID || '1473173377005912074',
    streamStaffRoleIds: parseCsvValue(process.env.STREAM_STAFF_ROLE_IDS || '1474118305169019163'),
    streamScheduleCheckMinutes: Math.max(15, Math.min(30, Number(process.env.STREAM_SCHEDULE_CHECK_MINUTES || 20))),
    streamGuidelinesUrl: process.env.STREAM_GUIDELINES_URL || null,
    streamGuidelinesText: process.env.STREAM_GUIDELINES_TEXT || 'Follow all CROSSFIRE co-streaming rules and do not restream the official broadcast without explicit permission.',
    postCastFormUrl: process.env.POST_CAST_FORM_URL || 'https://forms.gle/6zwVr2ArfFngGQ2NA',
    // Same form pre-filled per cast: {requestId}, {streamUrl}, {streamDate} (YYYY-MM-DD in
    // DEFAULT_TIMEZONE) and {matchup} are replaced; questions with no known value are left blank.
    postCastFormPrefillUrl: process.env.POST_CAST_FORM_PREFILL_URL
      || 'https://docs.google.com/forms/d/e/1FAIpQLSe32Ix7mieBvNJ4bZ4bajf4wmMCulwQVY02droPomaS2ssgQQ/viewform?usp=pp_url'
        + '&entry.104948941={requestId}&entry.532463285={streamUrl}&entry.131165552={streamDate}&entry.286036985={matchup}',
    // Block new stream requests until the caster's last finished cast has a form response.
    postCastFormGate: process.env.POST_CAST_FORM_GATE !== 'false',
    // Casts that finished before this moment never block anyone (the form had no Request ID then).
    postCastFormGateSince: process.env.POST_CAST_FORM_GATE_SINCE || '2026-11-02T00:00:00Z',
    rulesUrl: process.env.CROSSFIRE_RULES_URL || null,
    arenaClubId: process.env.ARENA_CLUB_ID || '5c8215bf-be47-4714-8738-2d7038b5d9c3',
    roundWindows: parseRoundWindows(process.env.ROUND_WINDOWS || ''),
    defaultTimezone: process.env.DEFAULT_TIMEZONE || 'America/New_York',
    reorganizeExistingMatchChannels: process.env.REORGANIZE_EXISTING_MATCH_CHANNELS === 'true'
  };
}

function arenaClock(value, fallback) {
  const text = String(value || '').trim();
  return /^([01]?[0-9]|2[0-3]):[0-5][0-9]$/.test(text) ? text : fallback;
}

function arenaNumber(name, fallback) {
  const value = Number(String(process.env[name] ?? '').trim() || NaN);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function parseNamedNumbers(value) {
  const result = new Map();
  for (const entry of String(value || '').split(';').map((part) => part.trim()).filter(Boolean)) {
    const separator = entry.lastIndexOf('=');
    if (separator < 1) continue;
    const name = normalizeTeamKey(entry.slice(0, separator));
    const number = Number(entry.slice(separator + 1));
    if (name && Number.isInteger(number) && number > 0) result.set(name, number);
  }
  return result;
}

function parseRoleSyncPairs(value) {
  return value
    .split(';')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [source, target] = entry.split('=').map((part) => parseRoleSyncSide(part));
      if (!source || !target) return null;
      return { source, target };
    })
    .filter(Boolean);
}

function parseRoleSyncSide(value) {
  const [guildId, roleId] = String(value || '').split(':').map((part) => part.trim());
  if (!/^\d{15,25}$/.test(guildId || '') || !/^\d{15,25}$/.test(roleId || '')) {
    return null;
  }

  return { guildId, roleId };
}

function parseTeamRoleIds(value) {
  const roles = new Map();

  for (const entry of value.split(';').map((part) => part.trim()).filter(Boolean)) {
    const [name, roleId] = entry.split('=').map((part) => part.trim());
    if (name && /^\d{15,25}$/.test(roleId || '')) {
      roles.set(normalizeTeamKey(name), roleId);
    }
  }

  return roles;
}

function parseMatchChannelIds(value) {
  const channels = new Map();

  for (const entry of value.split(';').map((part) => part.trim()).filter(Boolean)) {
    const [pair, channelId] = entry.split('=').map((part) => part.trim());
    const [teamA, teamB] = String(pair || '').split('|').map((part) => part.trim());
    if (teamA && teamB && /^\d{15,25}$/.test(channelId || '')) {
      channels.set(matchPairKey(teamA, teamB), channelId);
    }
  }

  return channels;
}

function parseRoundCategoryIds(value) {
  const categories = new Map();

  for (const entry of value.split(';').map((part) => part.trim()).filter(Boolean)) {
    const [roundName, categoryId] = entry.split('=').map((part) => part.trim());
    if (roundName && /^\d{15,25}$/.test(categoryId || '')) {
      categories.set(normalizeTeamKey(roundName), categoryId);
    }
  }

  return categories;
}

function matchPairKey(teamA, teamB) {
  return [normalizeTeamKey(teamA), normalizeTeamKey(teamB)].sort().join('|');
}

function normalizeTeamKey(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function parseCsvValue(value) {
  return value
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

function parseSnowflakeList(value) {
  return String(value || '')
    .split(/[\s,;]+/)
    .map((part) => part.trim())
    .filter((part) => /^\d{15,25}$/.test(part));
}

function parseRoundWindows(value) {
  const windows = {};

  for (const entry of value.split(';').map((part) => part.trim()).filter(Boolean)) {
    const [roundName, range] = entry.split('=').map((part) => part.trim());
    const [start, end] = String(range || '').split('..').map((part) => part.trim());
    if (!roundName || !start || !end) continue;

    windows[roundName.toLowerCase()] = { start, end };
  }

  return windows;
}

function parseFaceitSource(value) {
  const [type, id, ...nameParts] = value.split(':').map((part) => part.trim());
  if (!type || !id) return null;

  const sourceType = type.toLowerCase();
  if (!['championship', 'tournament'].includes(sourceType)) {
    throw new Error(`Invalid FACEIT source type: ${type}`);
  }

  return {
    type: sourceType,
    id,
    name: nameParts.join(':') || id
  };
}
