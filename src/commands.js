import { ApplicationCommandType, ChannelType, ContextMenuCommandBuilder, SlashCommandBuilder } from 'discord.js';

const roundChoices = [
  { name: 'All detected rounds', value: 'all' },
  { name: 'Group Stage - Round 1', value: '1' },
  { name: 'Group Stage - Round 2', value: '2' },
  { name: 'Group Stage - Round 3', value: '3' },
  { name: 'Upper Bracket - Round 1', value: 'upper-r1' },
  { name: 'Upper Bracket - Round 2 + Lower Bracket - Round 1', value: 'upper-r2-lower-r1' },
  { name: 'Upper Bracket - Round 3 + Lower Bracket - Round 2', value: 'upper-r3-lower-r2' },
  { name: 'Lower Bracket - Round 3', value: 'lower-r3' },
  { name: 'Upper Bracket - Round 4 + Lower Bracket - Round 4', value: 'upper-r4-lower-r4' },
  { name: 'Lower Bracket - Round 5', value: 'lower-r5' },
  { name: 'Upper Bracket - Round 5 + Lower Bracket - Round 6', value: 'upper-r5-lower-r6' },
  { name: 'Lower Bracket - Round 7', value: 'lower-r7' },
  { name: 'Lower Bracket - Round 8', value: 'lower-r8' },
  { name: 'Grand Final (BO5)', value: 'grand-final' }
];

// Values are the staff schedule roles in src/availability.js (CREW_ROLES).
const CREW_ROLE_CHOICES = [
  { name: 'Caster', value: 'caster' },
  { name: 'Producer', value: 'producer' },
  { name: 'Observer', value: 'observer' },
  { name: 'Admin', value: 'admin' },
  { name: 'Social Media', value: 'social' }
];

export const commands = [
  new SlashCommandBuilder()
    .setName('cf')
    .setDescription('CROSSFIRE bot admin tools')
    .addSubcommand((subcommand) =>
      subcommand
        .setName('sync')
        .setDescription('Sync match rooms or team roles')
        .addStringOption((option) =>
          option
            .setName('target')
            .setDescription('What to sync')
            .setRequired(true)
            .addChoices(
              { name: 'matches', value: 'matches' },
              { name: 'teams', value: 'teams' }
            )
        )
        .addStringOption((option) =>
          option
            .setName('round')
            .setDescription('For match sync: only sync one group-stage or playoff round')
            .setRequired(false)
            .addChoices(...roundChoices)
        )
        .addBooleanOption((option) =>
          option
            .setName('notify_captains')
            .setDescription('For team sync: DM captains about missing players')
            .setRequired(false)
        )
        .addBooleanOption((option) =>
          option
            .setName('dry_run')
            .setDescription('Preview team sync changes without changing Discord')
            .setRequired(false)
        )
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('audit')
        .setDescription('Check match rooms or missing roster users')
        .addStringOption((option) =>
          option
            .setName('target')
            .setDescription('What to audit')
            .setRequired(true)
            .addChoices(
              { name: 'matches', value: 'matches' },
              { name: 'players', value: 'players' },
              { name: 'captains', value: 'captains' }
            )
        )
        .addStringOption((option) =>
          option
            .setName('round')
            .setDescription('For match audit: only audit one group-stage or playoff round')
            .setRequired(false)
            .addChoices(...roundChoices)
        )
        .addBooleanOption((option) =>
          option
            .setName('fix')
            .setDescription('For match audit: repair channel names, links, and permissions')
            .setRequired(false)
        )
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('refresh')
        .setDescription('Refresh match channel status emojis')
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('status')
        .setDescription('Show how many matches the bot knows about')
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('commands')
        .setDescription('Show the admin command list')
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('create')
        .setDescription('Create or update one match room from a FACEIT link')
        .addStringOption((option) =>
          option
            .setName('link')
            .setDescription('FACEIT match room link')
            .setRequired(true)
        )
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('sample')
        .setDescription('Create a sample match room for testing')
        .addStringOption((option) =>
          option
            .setName('group')
            .setDescription('Group letter for the sample match')
            .setRequired(false)
        )
        .addIntegerOption((option) =>
          option
            .setName('round')
            .setDescription('Group Stage round number')
            .setRequired(false)
            .addChoices(
              { name: 'Group Stage - Round 1', value: 1 },
              { name: 'Group Stage - Round 2', value: 2 },
              { name: 'Group Stage - Round 3', value: 3 }
            )
        )
        .addStringOption((option) =>
          option
            .setName('team_a')
            .setDescription('First sample team name')
            .setRequired(false)
        )
        .addStringOption((option) =>
          option
            .setName('team_b')
            .setDescription('Second sample team name')
            .setRequired(false)
        )
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('mappings')
        .setDescription('Manage persistent team mappings')
        .addStringOption((option) => option.setName('action').setDescription('Mapping action').setRequired(true).addChoices(
          { name: 'list', value: 'list' },
          { name: 'inspect', value: 'inspect' },
          { name: 'link/correct', value: 'link' },
          { name: 'repair match rooms', value: 'repair' }
        ))
        .addStringOption((option) => option.setName('team').setDescription('Team name or persistent identity').setRequired(false))
        .addStringOption((option) => option.setName('faceit_team_id').setDescription('FACEIT team UUID').setRequired(false))
        .addRoleOption((option) => option.setName('role').setDescription('Discord team role').setRequired(false))
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('veto')
        .setDescription('Start, pause, resume, reset, inspect or cancel a veto, or set its seeds')
        .addStringOption((option) => option.setName('action').setDescription('Veto action').setRequired(true).addChoices(
          { name: 'start (or resume a paused veto)', value: 'start' },
          { name: 'pause (stops the clock)', value: 'pause' },
          { name: 'resume', value: 'resume' },
          { name: 'inspect', value: 'inspect' },
          { name: 'undo (take back the last step)', value: 'undo' },
          { name: 'reset (start over)', value: 'reset' },
          { name: 'standin (let a player act as captain this match)', value: 'standin' },
          { name: 'cancel', value: 'cancel' },
          { name: 'set seeds', value: 'seeds' },
          { name: 'maps (show or set the map pool)', value: 'maps' }
        ))
        .addUserOption((option) => option.setName('user').setDescription('For standin: the player who acts as captain in this match (run again to remove)').setRequired(false))
        .addStringOption((option) => option.setName('maps').setDescription('For maps: the seven maps, e.g. Dust2 Mirage Nuke Ancient Inferno Anubis Cache').setRequired(false).setMaxLength(200))
        .addChannelOption((option) => option.setName('match_room').setDescription('Linked Discord match room').setRequired(false))
        .addIntegerOption((option) => option.setName('team_a_seed').setDescription('Team A tournament seed').setRequired(false).setMinValue(1))
        .addIntegerOption((option) => option.setName('team_b_seed').setDescription('Team B tournament seed').setRequired(false).setMinValue(1))
        .addStringOption((option) => option.setName('advantage_team').setDescription('Grand Final upper-bracket winner').setRequired(false).addChoices(
          { name: 'Team A', value: 'teamA' },
          { name: 'Team B', value: 'teamB' }
        ))
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('streams')
        .setDescription('See, inspect or cancel community caster requests')
        .addStringOption((option) => option.setName('action').setDescription('What to do').setRequired(true).addChoices(
          { name: 'list active requests', value: 'list' },
          { name: 'inspect one request', value: 'inspect' },
          { name: 'cancel requests', value: 'cancel' }
        ))
        .addStringOption((option) => option.setName('request_id').setDescription('Request ID (inspect, or cancel one request)').setRequired(false))
        .addStringOption((option) => option.setName('match').setDescription('Cancel every request on this FACEIT matchroom link').setRequired(false))
        .addUserOption((option) => option.setName('caster').setDescription('Cancel every active request from this caster').setRequired(false))
        .addStringOption((option) => option.setName('reason').setDescription('Reason sent to the caster when canceling').setRequired(false))
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('season')
        .setDescription('Set up seasons and their round dates')
        .addStringOption((option) => option.setName('action').setDescription('Season action').setRequired(true).addChoices(
          { name: 'list seasons', value: 'list' },
          { name: 'start a new season', value: 'start' },
          { name: 'edit round dates', value: 'rounds' },
          { name: 'rename or change dates', value: 'edit' },
          { name: 'end season', value: 'end' },
          { name: 'delete season', value: 'delete' },
          { name: 'set CSTV password', value: 'password' }
        ))
        .addStringOption((option) => option.setName('season').setDescription('Season to change (defaults to the current one)').setRequired(false).setAutocomplete(true))
        .addStringOption((option) => option.setName('name').setDescription('Season name, e.g. Season 8').setRequired(false).setMaxLength(60))
        .addStringOption((option) => option.setName('start').setDescription('Start date, e.g. 1/10/2027').setRequired(false))
        .addStringOption((option) => option.setName('end').setDescription('End date, e.g. 3/15/2027').setRequired(false))
        .addStringOption((option) => option.setName('password').setDescription('CSTV password, sent as: password "PW"; connect IP:PORT (none to remove)').setRequired(false).setMaxLength(200))
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('forms')
        .setDescription('Post-cast forms: who has submitted and who is missing')
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('tickets')
        .setDescription('Post the "Open a ticket" panel (support, match issues, roster changes, applications) here')
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('registration')
        .setDescription('Team registration: fill in one form, pick the channels, post the Register panel')
        .addStringOption((option) => option.setName('action').setDescription('Leave out for the setup form (then pick channels and Post)').setRequired(false).addChoices(
          { name: 'setup (one form, then Post; only you see it)', value: 'setup' },
          { name: 'open or update (posts the Register panel in this channel)', value: 'open' },
          { name: 'close (the Register button turns off)', value: 'close' },
          { name: 'status (the sign-ups so far)', value: 'status' }
        ))
        .addStringOption((option) => option.setName('season').setDescription('Season name, e.g. Crossfire Season 8 (kept until you change it)').setRequired(false).setMaxLength(60))
        .addStringOption((option) => option.setName('fee').setDescription('Entry fee as teams see it, e.g. $200 per team + $8 PayPal fee (none to clear)').setRequired(false).setMaxLength(100))
        .addStringOption((option) => option.setName('payment_link').setDescription('Payment link DMed to each team when it is accepted (none to clear)').setRequired(false).setMaxLength(300))
        .addStringOption((option) => option.setName('opens').setDescription('When sign-ups start, Eastern, e.g. 1/5 7pm (now = right away). The button is off until then').setRequired(false).setMaxLength(60))
        .addStringOption((option) => option.setName('closes').setDescription('When sign-ups stop, Eastern, e.g. 1/15 11:59pm, or 1/15 for the end of that day (none = no end)').setRequired(false).setMaxLength(60))
        .addStringOption((option) => option.setName('season_starts').setDescription('When the season starts, Eastern, e.g. 1/20 7pm: roster changes then use its Roster Tracking tab').setRequired(false).setMaxLength(60))
        .addStringOption((option) => option.setName('sheet').setDescription('Registration Google Sheet link, where the season tabs go (none = the default)').setRequired(false).setMaxLength(300))
        .addIntegerOption((option) => option.setName('cap').setDescription('How many teams (0 = no cap); the panel shows Teams paid: X/cap').setRequired(false).setMinValue(0).setMaxValue(512))
        .addChannelOption((option) => option.setName('review_channel').setDescription('Where staff review sign-ups: Accept, Decline, Mark paid (kept until you change it)').setRequired(false).addChannelTypes(ChannelType.GuildText))
        .addStringOption((option) => option.setName('rules').setDescription('Rules link shown on the panel and the form (none to clear)').setRequired(false).setMaxLength(300))
        .addStringOption((option) => option.setName('vrs_standings').setDescription('VRS standings link for the VRS team question (none to clear)').setRequired(false).setMaxLength(300))
        .addStringOption((option) => option.setName('vrs_date').setDescription('Teams give their VRS team as of this date, e.g. 1/5 (none to clear)').setRequired(false).setMaxLength(30))
        .addStringOption((option) => option.setName('team_list').setDescription('Public team list Google Sheet: a button on the panel; the public tab goes there (none to clear)').setRequired(false).setMaxLength(300))
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('mainstream')
        .setDescription('Put a match on the main stream, change its stream or crew, or take it off')
        .addStringOption((option) => option.setName('match').setDescription('Pick an upcoming game, or paste FACEIT link(s). Leave out: this match channel, or a list').setRequired(false).setAutocomplete(true))
        .addStringOption((option) => option.setName('stream').setDescription('Which CROSSFIRE stream (default: the first one)').setRequired(false).setAutocomplete(true))
        .addStringOption((option) => option.setName('caster1').setDescription('Caster 1 (needed to post the crew); suggestions show who is free').setRequired(false).setAutocomplete(true))
        .addStringOption((option) => option.setName('producer').setDescription('Producer (needed to post the crew); suggestions show who is free').setRequired(false).setAutocomplete(true))
        .addStringOption((option) => option.setName('caster2').setDescription('Caster 2').setRequired(false).setAutocomplete(true))
        .addStringOption((option) => option.setName('observer').setDescription('Observer').setRequired(false).setAutocomplete(true))
        .addStringOption((option) => option.setName('admin').setDescription('Admin').setRequired(false).setAutocomplete(true))
        .addStringOption((option) => option.setName('social').setDescription('Social Media').setRequired(false).setAutocomplete(true))
        .addBooleanOption((option) => option.setName('remove').setDescription('Take this match off the main stream').setRequired(false))
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('whosfree')
        .setDescription('Who on the production/admin crew is free at a time (from the staff schedule sheet)')
        .addStringOption((option) => option.setName('when').setDescription('A day (today, Thurs, 11/12) or a time (Thurs 9:30pm) or a FACEIT link. Empty = today').setRequired(false))
        .addIntegerOption((option) => option.setName('length').setDescription('How long it runs (default from settings)').setRequired(false).addChoices(
          { name: 'BO1 (1.5 hours)', value: 90 },
          { name: 'BO3 (3 hours)', value: 180 },
          { name: 'BO5 (5 hours)', value: 300 }
        ))
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('prep')
        .setDescription('Caster prep pack for any match: rosters, records, maps, players, head-to-head')
        .addStringOption((option) => option.setName('match').setDescription('FACEIT matchroom link').setRequired(true))
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('crewstats')
        .setDescription('Season counts: community casts per caster, main stream matches per person and role')
        .addUserOption((option) => option.setName('user').setDescription('One person\'s full season').setRequired(false))
        .addStringOption((option) => option.setName('season').setDescription('Season (defaults to the current one)').setRequired(false).setAutocomplete(true))
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('crewimport')
        .setDescription('Read this season\'s Schedule channel posts to count main stream crews from before the bot kept them')
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('crewlink')
        .setDescription('Link a staff schedule name to a Discord account, or list names the bot could not match')
        .addStringOption((option) => option.setName('name').setDescription('Name as written on the staff schedule').setRequired(false).setAutocomplete(true))
        .addUserOption((option) => option.setName('user').setDescription('Their Discord account').setRequired(false))
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('crewrole')
        .setDescription('Give someone a crew role their staff schedule colour doesn\'t (e.g. an Observer who also produces)')
        .addStringOption((option) => option.setName('name').setDescription('Name as written on the staff schedule (empty = list every override)').setRequired(false).setAutocomplete(true))
        .addStringOption((option) => option.setName('add').setDescription('Role they can also do').setRequired(false).addChoices(...CREW_ROLE_CHOICES))
        .addStringOption((option) => option.setName('remove').setDescription('Role to take away (an added one, or one the sheet gives)').setRequired(false).addChoices(...CREW_ROLE_CHOICES))
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('upcoming')
        .setDescription('Post the Upcoming Matches list in the community casters channel now')
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('auditlog')
        .setDescription('Show recent scheduling and operations audit events')
        .addStringOption((option) => option.setName('match_id').setDescription('Optional FACEIT match ID').setRequired(false))
    )
  ,
  new SlashCommandBuilder()
    .setName('request')
    .setDescription('Request permission to stream a CROSSFIRE match')
    .addSubcommand((subcommand) => subcommand.setName('stream').setDescription('Open the stream request form'))
    .addSubcommand((subcommand) => subcommand.setName('open').setDescription('See every confirmed upcoming match and request one to cast'))
    .addSubcommand((subcommand) => subcommand.setName('mine').setDescription('See your casts, IP status and which post-cast forms are missing'))
    .addSubcommand((subcommand) => subcommand.setName('cancel').setDescription('Cancel a pending request or withdraw from a cast you were approved for')
      .addStringOption((option) => option.setName('request_id').setDescription('Pick one of your active requests').setRequired(true).setAutocomplete(true))),
  new SlashCommandBuilder()
    .setName('crossfire')
    .setDescription('CROSSFIRE match and operations information')
    .addSubcommand((subcommand) => subcommand.setName('upcoming').setDescription('Show upcoming approved matches'))
    .addSubcommand((subcommand) => subcommand.setName('team').setDescription('Show a team’s matches and schedule status')
      .addStringOption((option) => option.setName('name').setDescription('Team name').setRequired(true)))
    .addSubcommand((subcommand) => subcommand.setName('rounds').setDescription('Show configured round windows and defaults'))
    .addSubcommand((subcommand) => subcommand.setName('veto').setDescription('Show veto status for this match room'))
    .addSubcommand((subcommand) => subcommand.setName('help').setDescription('Show CROSSFIRE command help and rules links'))
    .addSubcommand((subcommand) => subcommand.setName('teamnotes').setDescription('Production: see or set a team\'s pronunciation, notes, HLTV and Liquipedia (Team Info tab)')
      .addStringOption((option) => option.setName('team').setDescription('Team').setRequired(true).setAutocomplete(true))
      .addStringOption((option) => option.setName('pronunciation').setDescription('How to say the name (none to clear)').setRequired(false).setMaxLength(100))
      .addStringOption((option) => option.setName('notes').setDescription('Anything casters should know (none to clear)').setRequired(false).setMaxLength(500))
      .addStringOption((option) => option.setName('hltv').setDescription('HLTV team page link (none to clear)').setRequired(false))
      .addStringOption((option) => option.setName('liquipedia').setDescription('Liquipedia page link (none to clear)').setRequired(false))
      .addStringOption((option) => option.setName('x').setDescription('Team X / Twitter handle, e.g. @team (none to clear)').setRequired(false))),
  new SlashCommandBuilder()
    .setName('arena')
    .setDescription('Crossfire Arena 10mans: link your FACEIT so you get moved to your team’s voice channel')
    .addSubcommand((subcommand) => subcommand.setName('link').setDescription('Link your FACEIT account (staff: link someone else)')
      .addStringOption((option) => option.setName('faceit').setDescription('FACEIT nickname or profile link').setRequired(true).setMaxLength(120))
      .addUserOption((option) => option.setName('user').setDescription('Staff only: the Discord member to link').setRequired(false)))
    .addSubcommand((subcommand) => subcommand.setName('unlink').setDescription('Remove your FACEIT link (staff: someone else’s)')
      .addUserOption((option) => option.setName('user').setDescription('Staff only: the Discord member to unlink').setRequired(false))
      .addStringOption((option) => option.setName('faceit').setDescription('Staff only: the FACEIT nickname to unlink').setRequired(false).setMaxLength(120)))
    .addSubcommand((subcommand) => subcommand.setName('whois').setDescription('See which FACEIT account someone is linked to')
      .addUserOption((option) => option.setName('user').setDescription('Who (default: you)').setRequired(false)))
    .addSubcommand((subcommand) => subcommand.setName('stats').setDescription('CF rating and Arena record: rank, all time, this season and the last 5 games')
      .addStringOption((option) => option.setName('player').setDescription('@someone or a FACEIT name (default: you)').setRequired(false).setMaxLength(120))
      .addIntegerOption((option) => option.setName('season').setDescription('An Arena season number (default: the current season)').setRequired(false).setMinValue(1))
      .addBooleanOption((option) => option.setName('share').setDescription('Post it in the channel for everyone (default: only you see it)').setRequired(false)))
    .addSubcommandGroup((group) => group.setName('rating').setDescription('Staff: CF rating tools')
      .addSubcommand((subcommand) => subcommand.setName('history').setDescription('Staff: every rating change for a player')
        .addStringOption((option) => option.setName('player').setDescription('@someone or a FACEIT name').setRequired(true).setMaxLength(120)))
      .addSubcommand((subcommand) => subcommand.setName('adjust').setDescription('Staff: add or take away rating points')
        .addStringOption((option) => option.setName('player').setDescription('@someone or a FACEIT name').setRequired(true).setMaxLength(120))
        .addIntegerOption((option) => option.setName('amount').setDescription('Points to add (or a negative number to take away)').setRequired(true).setMinValue(-2000).setMaxValue(2000))
        .addStringOption((option) => option.setName('reason').setDescription('Why (kept in the rating history)').setRequired(true).setMaxLength(300)))
      .addSubcommand((subcommand) => subcommand.setName('recalc').setDescription('Staff: rebuild every rating from the stored matches (asks first)'))
      .addSubcommand((subcommand) => subcommand.setName('ban').setDescription('Staff: hide a banned player from the leaderboard and Rank X (rating is kept)')
        .addStringOption((option) => option.setName('player').setDescription('@someone or a FACEIT name').setRequired(true).setMaxLength(120))
        .addBooleanOption((option) => option.setName('banned').setDescription('False to undo it (default: true)').setRequired(false))))
    .addSubcommandGroup((group) => group.setName('poll').setDescription('Staff: Arena votes for Gladiators')
      .addSubcommand((subcommand) => subcommand.setName('start').setDescription('Staff: put a question to the Gladiators (posted in the Arena bulletin)')
        .addStringOption((option) => option.setName('question').setDescription('What is being decided').setRequired(true).setMaxLength(300))
        .addStringOption((option) => option.setName('option1').setDescription('First option').setRequired(true).setMaxLength(70))
        .addStringOption((option) => option.setName('option2').setDescription('Second option').setRequired(true).setMaxLength(70))
        .addStringOption((option) => option.setName('option3').setDescription('Third option').setRequired(false).setMaxLength(70))
        .addStringOption((option) => option.setName('option4').setDescription('Fourth option').setRequired(false).setMaxLength(70))
        .addStringOption((option) => option.setName('option5').setDescription('Fifth option').setRequired(false).setMaxLength(70))
        .addIntegerOption((option) => option.setName('hours').setDescription('How long it stays open (default: 72)').setRequired(false).setMinValue(1).setMaxValue(336)))
      .addSubcommand((subcommand) => subcommand.setName('close').setDescription('Staff: close a vote now and show the result')
        .addIntegerOption((option) => option.setName('id').setDescription('The vote number (default: the newest open vote)').setRequired(false).setMinValue(1)))
      .addSubcommand((subcommand) => subcommand.setName('cancel').setDescription('Staff: cancel a vote, with no result')
        .addIntegerOption((option) => option.setName('id').setDescription('The vote number (default: the newest open vote)').setRequired(false).setMinValue(1)))
      .addSubcommand((subcommand) => subcommand.setName('votes').setDescription('Staff: who voted for what (only you see it)')
        .addIntegerOption((option) => option.setName('id').setDescription('The vote number (default: the newest vote)').setRequired(false).setMinValue(1))))
    .addSubcommand((subcommand) => subcommand.setName('status').setDescription('Staff: games with voice channels right now, and how many players are linked'))
    .addSubcommand((subcommand) => subcommand.setName('panel').setDescription('Staff: post the Link FACEIT panel in arena-info'))
    .addSubcommand((subcommand) => subcommand.setName('roles').setDescription('Staff: post the react-for-roles message here (Crossfire Arena, Game Ping)')
      .addStringOption((option) => option.setName('message_link').setDescription('Use an existing message instead (right-click it > Copy Message Link)').setRequired(false)))
    .addSubcommand((subcommand) => subcommand.setName('cleanup').setDescription('Staff: end finished games and delete leftover Arena voice channels')
      .addBooleanOption((option) => option.setName('everything').setDescription('End every game the bot is tracking, even ones still live').setRequired(false)))
  ,
  new SlashCommandBuilder()
    .setName('picks')
    .setDescription('Playoff bracket picks: the link, when picks lock and how many brackets are in')
  ,
  // Right-click a message > Apps > Add Arena role reactions: the bot adds 🎮 and 🔔 to it.
  new ContextMenuCommandBuilder()
    .setName('Add Arena role reactions')
    .setType(ApplicationCommandType.Message),
  // Right-click a message > Apps > Repost with Link FACEIT button: the bot posts a copy of it with the
  // Link FACEIT / Unlink buttons (bots can't add buttons to someone else's message).
  new ContextMenuCommandBuilder()
    .setName('Repost with Link FACEIT button')
    .setType(ApplicationCommandType.Message)
].map((command) => command.toJSON());
