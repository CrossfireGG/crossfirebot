# FACEIT Discord Match Bot

This bot creates private Discord match channels from a FACEIT Crossfire bracket.

What it does:

- Reads matches from a FACEIT championship or tournament.
- Creates one Discord category per FACEIT playoff round, such as `Upper Bracket - Round 1` or `Lower Bracket - Round 1`.
- Creates one private channel per match inside the matching round category.
- Names match channels from the teams, preserving group-letter prefixes only for old group-stage matches.
- Adds `🟡-` to a match channel name when it is scheduled and `🟢-` when FACEIT reports it finished.
- Gives channel access to exact configured team role IDs first, then falls back to Discord roles whose names match the FACEIT team names.
- Gives match channel access to the two teams, Tournament Ops, and Producer.
- Uses the built-in Crossfire team role ID registry, including aliases like `surge` -> `New Legends` and `Life's A Game` -> `LAG`.
- Optionally creates missing roster/team roles only when explicitly enabled.
- Assigns members to team roles from a Google Sheet CSV export.
- Removes stale team, participant, and captain roles when the Google Sheet changes.
- Gives users in `Team Captain Discord ID` the `Team Captain` role.
- Lets team members propose and confirm a scheduled match time in Discord.
- Lets Tournament Ops submit a schedule without waiting for team acceptance; an admin must still approve or deny it in the internal Discord.
- Calls a FACEIT schedule adapter when a write endpoint is available.
- Accepts SCL `demo_ready` webhooks and maintains one ordered Discord message per match with clean, hyperlinked 2D demo links for every ready map.

## What I Need From You

1. Discord bot token.
2. Discord application client ID.
3. Discord server ID.
4. FACEIT API key.
5. FACEIT championship or tournament ID.
6. Whether your FACEIT source is a `championship` or `tournament`.
7. Confirmation that Discord roles already exist with the exact team names, or permission for the bot to create missing roles.
8. The FACEIT write/schedule endpoint or docs, if your API account has one.
9. Optional Google Sheet CSV export URL with `Team Name`, starter/sub/coach Discord ID columns, and `Team Captain Discord ID`.
10. Optional SCL API key and SCL webhook secret if you want automatic 2D demo posts.

Do not paste secrets in public channels. Put them in `.env`.

## Setup

```bash
npm install
copy .env.example .env
npm start
```

## Railway Hosting

Use Railway when the bot should stay online even while your PC is off.

1. Push this folder to GitHub.
2. In Railway, create a new project from the GitHub repo.
3. Add the values from `.env` in Railway's **Variables** tab.
4. Railway should detect the Node app automatically and run `npm start`.

Do not commit `.env`. Keep real tokens/API keys only in Railway Variables.

After code changes, push to GitHub and Railway will redeploy:

```bash
git add .
git commit -m "Update bot"
git push
```

For text commands like `!schedule`, `!propose`, `!reschedule`, `!accept`, `!decline`, `!cancel`, `!admin`, and `!calladmin`, enable **Message Content Intent** in Discord Developer Portal > Bot.

For nickname updates, the bot needs **Manage Nicknames**, and its role must be above the players it is renaming.

### Admin inbox (`ADMIN_CHANNEL_ID`)

Every admin alert goes to one channel in CROSSFIRE INTERNAL when `ADMIN_CHANNEL_ID` is set: support ticket alerts, `!admin` / `!calladmin`, roster changes, schedule approvals and schedule checks, veto staff alerts, community stream requests (and their website or DM problems), streaming applications and main stream post-cast forms. While it is set, the separate channel settings are ignored: `TICKET_ALERT_CHANNEL_ID`, `CALL_ADMIN_CHANNEL_ID`, `ROSTER_CHANGE_CHANNEL_ID`, `ADMIN_SCHEDULE_CHANNEL_ID`, `VETO_STAFF_CHANNEL_ID`, `STREAM_REQUEST_CHANNEL_ID`, `CASTER_APPLICATION_CHANNEL_ID` and `MAINSTREAM_FORM_CHANNEL_ID`. Arena tickets (`ARENA_TICKET_ALERT_CHANNEL_ID`), #request-ip (`REQUEST_IP_CHANNEL_ID`) and crew alerts keep their own channels. Leave it empty to use the separate channels.

```env
ADMIN_CHANNEL_ID=the #admin-inbox channel ID
ADMIN_ALERT_ROLE_IDS=1474118305169019163
```

The inbox is a to-do list. Every card is short: a first line saying what it is and whether it still needs someone, one summary line, a line or two of what matters, then the ping. The details stay behind the card's links (match room, ticket, FACEIT). A card is edited while someone is on it (the ping line goes; an edit never pings) and **deleted once it is closed**. The record stays in the ticket transcripts, the match rooms and the audit log.

| Card | Pings | Buttons | Cleared when |
|---|---|---|---|
| `🎫 Ticket` · needs an admin → claimed by @X | Tournament Ops (+ on-duty admins when live) | Claim / Take over, Open ticket | the ticket is closed |
| `🚨 Call admin` · needs an admin → claimed by @X | Tournament Ops | Claim → Resolved, FACEIT room | Resolved |
| `🔁 Roster change` · needs an admin | nobody (the roster ticket already pinged), or the admin who claimed the ticket | Done on FACEIT, Undo, Open team on FACEIT | Done on FACEIT or Undo |
| `📅 Schedule` · approve and put it on FACEIT | Tournament Ops | Approve, Deny, FACEIT room | Approve or Deny (stays with **Retry sheet sync** if the Google Sheet sync failed) |
| `📺 Stream request` · needs an admin | nobody | Approve, Deny, Stream, FACEIT room, X | decided (approved, denied, canceled, withdrawn, expired). A failed website publish keeps it with Retry / Revoke |
| `⏰ Veto` · turn timed out | Tournament Ops | (on the veto message) | after 24 hours |
| `📅 Schedule check` · FYI | nobody | none | after 24 hours |
| `📺 Stream request` · FYI (caster withdrew, sheet problems, permission problems) | nobody | none | after 24 hours |
| `🎙️ Streaming application` · FYI | BignTallMatt | none | after 24 hours |
| `📝 Post-cast form` · FYI | Crown, BignTallMatt | none | after 24 hours |

FYI and veto timeout cards have nothing to click in the inbox, so the bot deletes its own once they are 24 hours old. It checks every hour, also right after a restart, so one goes 24 to 25 hours after it was posted.

Not posted any more: the copy of every finished veto, the separate "website publish failed" notice (the stream card says it), "couldn't DM the caster" (console and audit log), and "approved time unreadable" when the bot fixed it itself (still posted if the sheet couldn't be updated). Once a roster change is marked Done on FACEIT its card is gone, so Undo is only there until then. `/cf streams action:inspect` still shows any stream request in full.

`node tools/admin-inbox-sim.js` opens a local page (http://localhost:3214) showing the one #admin-inbox channel. It plays a match night of alerts and lets you click the cards as staff, so you can watch closed cards get deleted and count the Tournament Ops pings. It uses the bot's real card builders and never touches Discord.

### Staff role sync (INTERNAL → community)

CROSSFIRE INTERNAL decides who is staff. Give or take one of these roles there and the bot gives or takes the matching role in the community server. Leaving INTERNAL takes the community role too. Changes made in the community server are not copied back.

| INTERNAL | Community |
|---|---|
| Leadership | Leadership |
| Director | Director |
| Production | Production Team |
| Tournament Operations | League Admins |
| Head Admin | Head Admins |
| Media Team | Media Team |

When the bot starts it catches up: everyone with one of these roles in INTERNAL gets the community role if they are missing it. The catch-up only adds. Someone given a community role by hand (an owner, a director) keeps it. Anyone who joins the community server later gets their roles when they join. Community `Staff` is not synced. The pairs are matched by role ID, so renaming a role changes nothing. To use other pairs, set `ROLE_SYNC_PAIRS=internal_guild:role=community_guild:role;...`. Leave it unset for the pairs above.

For admin schedule alerts without the admin inbox, set:

```env
ADMIN_SCHEDULE_CHANNEL_ID=1541647371405107232
CALL_ADMIN_CHANNEL_ID=1541647392447664158
ADMIN_ALERT_ROLE_IDS=1474118305169019163
DISCORD_COMMAND_GUILD_IDS=1128905368018354277,1473173377005912074
MATCH_ACCESS_ROLE_IDS=1128907825167482900,1353921199016644700
SCHEDULE_OVERRIDE_ROLE_IDS=1128907825167482900
MATCH_ACCESS_ROLE_NAMES=
```

When a team member runs `!accept`, the bot posts the admin schedule alert in `ADMIN_SCHEDULE_CHANNEL_ID` and pings `ADMIN_ALERT_ROLE_IDS`. `!admin` and `!calladmin` post in `CALL_ADMIN_CHANNEL_ID`. These channels can be in a private staff Discord server as long as the bot has joined that server. `DISCORD_COMMAND_GUILD_IDS` controls which Discord servers receive the `/cf` slash commands.

For SCL 2D demo posting, set these Railway variables after SCL issues them:

```env
SCL_API_KEY=your_scl_api_key
SCL_WEBHOOK_SECRET=your_scl_webhook_secret
SCL_WEBHOOK_PATH=/webhooks/scl
```

Give SCL this callback URL:

```text
https://your-railway-domain.up.railway.app/webhooks/scl
```

SCL sends `demo_ready` once per map. The bot verifies the SCL JWT, calls SCL for the FACEIT match, posts each ready `viewer_url` into the saved Discord match channel, and avoids reposting the same map link if SCL retries the webhook.

Optional round windows. Prefer `/cf season action:rounds` (see "Seasons and round dates"); this variable is only a fallback for rounds the current season does not list:

```env
ROUND_WINDOWS=Upper Bracket - Round 1=2026-09-12..2026-09-14;Lower Bracket - Round 1=2026-09-15..2026-09-17
```

Optional manually-created match channel mapping:

```env
MATCH_CHANNEL_IDS=Team A|Team B=channel_id;Other Team A|Other Team B=channel_id
```

Optional manually-created round category mapping:

```env
ROUND_CATEGORY_IDS=Upper Bracket - Round 1=1548120902154068039;Lower Bracket - Round 1=channel_category_id
```

## Invite Link

Use this link to invite the bot:

https://discord.com/oauth2/authorize?client_id=1523887433047867423&permissions=268561424&integration_type=0&scope=bot+applications.commands

Then run these in Discord:

- `/cf sync target:matches` creates/updates round categories and private match channels from FACEIT.
- `/cf sync target:matches round:Upper Bracket - Round 1` creates/updates only that playoff round window.
- `/cf sync target:teams` updates team roles, participant roles, captain roles, and nicknames from the Google Sheet.
- `/cf sync target:teams notify_captains:true` also DMs captains about missing players.
- `/cf audit target:matches` checks FACEIT match channels, team role mappings, and permissions without creating channels.
- `/cf audit target:matches fix:true` repairs channel names, stored match links, pinned messages, and permissions.
- `/cf audit target:players` shows which sheet players are missing from this Discord server, grouped by team.
- `/cf audit target:captains` shows which sheet team captains are missing from this Discord server.
- `/cf refresh` checks FACEIT and refreshes existing match channel names: finished matches get `🟢-`, scheduled matches get `🟡-`, and no channels or permissions are created.
- `/cf status` checks how many matches the bot knows about.
- `/cf commands` shows the admin command list inside Discord.
- `/cf create link:<FACEIT room link>` creates/updates one match chat from a FACEIT room link.
- `/cf sample` creates a fake match channel for testing permissions and scheduling.
- If `!schedule`, `!propose`, `!accept`, `!decline`, `!admin`, or `!calladmin` is used in an unlinked match room, the bot tries to recover the match from the channel topic/name and reports what it could not recognize.
- After roster changes or team-name changes in the Google Sheet, run `/cf sync target:teams`; the bot fetches the latest sheet and removes stale team roles it previously managed.

These slash commands are restricted to Discord admins, users with Manage Server, or configured match staff roles.

Inside each match channel:

- The pinned first message pings both team roles, shows the FACEIT room, the scheduling window, and the default round date at 8:00 PM EDT for playoffs.
- Playoff match messages use the FACEIT playoff bracket side and round, such as `Upper Bracket - Round 1` or `Lower Bracket - Round 1`.
- If FACEIT already has a scheduled time, the pinned message shows that below the FACEIT room link.
- The pinned first message explains the full schedule flow: one team member proposes with `!schedule`, a member from the other team confirms with `!accept`, then admins are alerted to schedule it on FACEIT.
- Scheduling is command-only in match rooms; the bot does not add a propose-time button.
- `!schedule November 2 8 PM ET`, `!schedule Tuesday 3 PM ET`, or `!schedule November 2 9 PM ET` proposes a match time, detects the timezone, and pings the other team to confirm.
- `!propose November 2 8:00 PM ET` also proposes a match time.
- `!reschedule November 2 9:00 PM ET` requests a reschedule.
- `!accept` lets a member from the other team accept it.
- `!decline` lets a member from the other team decline it.
- `!cancel` lets the original proposer withdraw an open proposal before acceptance; authorized staff can also cancel it.
- `!FireCrown`, or any message that says `#FireCrown` (any channel, anyone), makes the bot say `#FireCrown` and adds one to the running total; `!FireCrownCount` shows the total. Not case sensitive; longer tags like `#FireCrownCount` do not count; the total is kept in the data store. Every use counts and gets a 🔥 reaction; the bot posts `#FireCrown` at most once per `FIRECROWN_COOLDOWN_SECONDS` (60) per channel (`0` posts every time).
- Users with a role in `SCHEDULE_OVERRIDE_ROLE_IDS` can run `!schedule` without both teams accepting, but the request still requires admin approval.
- `!admin reason here` or `!calladmin reason here` alerts admins with the match channel and FACEIT link.
- Old schedule buttons are disabled. Scheduling is command-only inside match rooms.

The active FACEIT source is the Season 7 Group Stage championship. Before FACEIT publishes matches, `/cf sync target:matches` safely reports that there is nothing to create. Once matches exist, it detects group letters and round numbers from FACEIT and creates categories such as `Group Stage - Round 1` in bracket order.

Run `/cf sync target:teams` before syncing match rooms so the new Season 7 role mappings exist. The Season 7 mapping scope does not reuse hard-coded Season 6 channel or category IDs.

Match sync checks every selected FACEIT team role before creating channels. If a mapping is missing, it creates no channels and reports the unresolved team names so a round cannot be left half-created.

Round windows and default match times come from the current season (below). Season 7 Group Stage round windows are November 2-4, November 5-7, and November 8-11, with defaults on November 3, 6, and 9 at 8:00 PM ET. Teams in any Group Stage round may mutually schedule anywhere inside the extended November 2-11 Group Stage window.

### Seasons and round dates

Staff manage seasons with `/cf season`. Each season has a name, a start date, an optional end date, and its rounds. All dates are Eastern time.

- `action:list` shows every season and the current season's rounds.
- `action:start name:"Season 8" start:1/10/2027 end:3/15/2027` adds a season. A running season with no end date is closed the day before the new one starts. Seasons may not overlap or share a name.
- `action:rounds` opens a form with the season's rounds, one per line, already filled in:

  ```
  Group Stage | 11/2 - 11/11 | 11/6
  Round 1 | 11/2 - 11/4 | 11/3 8:00 PM
  Upper Bracket - Round 1 | 12/1 - 12/3 | 12/2 8:00 PM
  Grand Final (BO5) | 1/8 - 1/10 | 1/9 8:00 PM
  ```

  The columns are the round name, its scheduling window, and an optional default match date and time. A date without a year that would land far in the past is read as next year. Nothing is saved if any line has an error; the reply lists the problems and echoes what was typed so it can be copied back. FACEIT's alternative names (`WB Round of 32`, `Losers Final`, `Grand Final`) match the same round. A `Playoff Stage` row covers any playoff round that is not listed.
- `action:edit` renames a season or changes its dates (`end:none` removes the end date). `action:end` sets the end date to today, or to `end:`. `action:delete season:<name>` removes a season.
- `season:` picks the season to change; it defaults to the current one.

The current season is the one running today, or the next to start when none is running. Finished seasons are never current. `!schedule` checks use new round dates right away. Run `/cf sync target:matches` to rewrite the pinned intro in existing match rooms. `ROUND_WINDOWS` still works as a fallback for rounds the season does not list.

The first time this version starts with no saved seasons, it copies the Season 7 Group Stage dates above into the data store, so nothing changes until staff edit them. Season 7 playoff rounds have no dates until staff add them. Every season change is written to the audit log.

Reschedule rules:

- Schedules and reschedules must stay inside the configured scheduling window.
- Reschedules within 24 hours of the current match time are flagged for admin override.
- Accepted schedules and reschedules are sent to admins to schedule manually on FACEIT.
- When admins approve a schedule request in the staff channel, the bot reacts to that admin alert with a checkmark.
- Playoff teams may schedule or reschedule during their assigned three-day round window by mutual agreement.

### Google Sheet schedule log

Every confirmed schedule is written to the `Game Schedules` tab of the "CF Game and Staff Schedule" spreadsheet: DATE & TIME, TEAM 1, VS, TEAM 2, MATCH (the FACEIT link), ROUND, GROUP in columns A to G, then the staff columns (STREAM, Stats Collected? and checkboxes). DATE & TIME is one real date-time value in Eastern time, shown as `Thu, Nov 12 · 9:30 PM ET`, so the tab sorts by it directly; staff adding a row by hand can type e.g. `11/12/2026 9:30 PM` there. The bot fills the first seven columns; of the staff columns it only writes `STREAM`, `Stats Collected?` and a `Result` column. One row per match, matched on the FACEIT room ID behind the MATCH column: a reschedule updates the existing row. After every write the tab is sorted by column A. A tab still on the old layout (separate Date and TIME columns) is converted once by running `combineDateAndTime` in the Apps Script editor, which first copies the tab to a hidden backup; until then the web app refuses to write to it. Rows are written when staff approve a schedule or reschedule in the staff channel, and when Tournament Ops sets a time directly with `!schedule`. A proposed time the bot can't read (no date, or no time) is turned back to the team with an example instead of being sent on; the reader handles zones written against the time (`8:30est`, `8:30pmest`), `p.m.`, `8p`, ordinals and misspelled months and days (`Novemeber`, `Thrusday`, `tmrw`). Tournament Ops can still send an unreadable time with `--force reason`. Every 30 minutes until the match, approved schedules are also checked against FACEIT: an approved time the bot couldn't read takes FACEIT's time once it is set (and the sheet row is rewritten, so results and crew stats work too); a sheet write that failed is retried; and if FACEIT shows a different time, or still no time within 24 hours of the match, staff are alerted once in the admin schedule channel. Audit events: `schedule_time_from_faceit`, `schedule_faceit_mismatch`, `schedule_faceit_missing`.

When a community caster's stream request is approved (and the website publish succeeds), the bot appends the caster's stream to the `STREAM` cell of that match's row, one per line, skipping links already there. The column is found by its header text (`STREAM`, or the older `Stream Link/s`), so it can be moved. Stream links must be channel pages: the bot turns away search, directory, category and single-video links when the request is made, saves them in one clean form (`https://twitch.tv/<channel>`, `https://kick.com/<channel>`, `https://www.youtube.com/@<handle>`), and re-checks older pending requests when staff press Approve. Casters can only request confirmed matches, so the row is expected to exist; if it does not, or the request's FACEIT link could not be parsed, the sheet is left alone and the approver is told to add the link by hand. When a caster withdraws or staff revoke an approval, that one link is removed from the cell again and any other links there are kept.

### Telling the teams they are being covered

At the same moment an approval goes through, the bot posts a "This match will be covered by a community caster" embed in the match channel the two teams share: caster tag (plain text, no mention), stream link and platform, match and time, and the FACEIT room. The channel is found from the request's FACEIT match id, falling back to a team-name lookup of stored matches and then of guild channels. Manual approvals have no match id and unprovisioned matches have no channel; in both cases the teams are not told and the approver's reply says so. The notice is posted once per request (its message id is stored on the request as `coverageMessageId`), so the **Retry website publish** button does not repeat it. When the caster withdraws, staff revoke the approval, or FACEIT cancels the match, the original embed is edited to a grey "Community coverage cancelled" state and a one-line follow-up is posted saying whether another approved caster still has the match. A finished match needs no message. Audit events: `stream_coverage_posted` and `stream_coverage_cancelled`.

### "Live now" board

Set `LIVE_NOW_CHANNEL_ID` to a channel (for example `#live-now`) that should only ever contain currently-live community broadcasts. When it is set, the approval DM carries a **🔴 Going live** button next to **Withdraw from this cast**. Pressing it posts one plain embed to the board (caster tag, stream link and platform, match and time, started-at as a relative timestamp, FACEIT room) with no mentions of any kind, and swaps the button to **⏹️ End broadcast**, which deletes the message again. Only the caster of an `approved` request can press either. Going live twice edits the existing message rather than posting another, and a FACEIT reschedule edits it in place. The message is also removed when the caster withdraws, staff cancel or revoke, or FACEIT cancels the match, and as a stale guard the bot ends any broadcast still marked live three hours after its FACEIT match finished. On startup the bot re-syncs the board: live requests whose message is missing are re-posted, and any other message of the bot's in that channel is deleted. Audit events: `stream_live_started` and `stream_live_ended` (with `reason`). Platform detection (Twitch EventSub / YouTube) can later call the same start/end functions keyed on the request's stream URL.

### Post-cast stats form gate

After a cast's match finishes on FACEIT, the caster is DMed the post-cast stats form pre-filled from `POST_CAST_FORM_PREFILL_URL`: the required **Request ID**, plus the stream page URL, the stream date (the day they went live, else the scheduled day, in `DEFAULT_TIMEZONE`) and the matchup. Language and the viewer numbers are left for the caster. The next time that caster tries to open the stream request form, the bot checks whether their most recent finished cast has a response: it asks the Apps Script (`postCastForms` action), which reads the form's response tab (`Season 7` in the "CF Streams & Streamers" spreadsheet) and matches on the Request ID column. No response means the request form does not open; the caster gets the pre-filled link and is told to try again afterwards. A found response is remembered on the request, so the lookup happens at most once per cast. If FACEIT never reports a result (or the link could not be tracked), an approved cast still gets the form 12 hours after its match time; casts before `POST_CAST_FORM_GATE_SINCE` are left alone.

Only the most recent finished cast is checked, casts that finished before `POST_CAST_FORM_GATE_SINCE` are exempt, and `POST_CAST_FORM_GATE=false` turns the block off. If the sheet lookup fails or the sheet is in log-only mode the caster is let through and the staff request card shows a "could not verify" note instead. Staff can clear a caster who filled the form without the request ID from `/cf forms` (pick the caster, then **Mark a form received**); approved request cards show the form as received, outstanding, or marked received by staff.

### Upcoming Matches (`/request open` and the daily post)

`/request open` shows every confirmed upcoming match in date and time order. Only the caster sees the reply, and it follows the same channel rule as `/request stream`. A match is listed when it has an approved match time in the future and is not finished or canceled.

- **🔥 Tonight** (highlighted, orange): today's matches (Eastern date).
- **📅 Coming up**: everything after today, under a heading per day (for example **Friday, November 6**).
- Each line shows the time (in the viewer's local time), matchup, coverage and Matchroom link. Coverage tags: **❗ needs a caster**, **🎙️ N casters** approved, **⏳ N pending** review, **📺 main stream**. A match the caster already requested or is approved for says so.
- One button per match casters can request (up to 25, soonest first; main stream matches get none). It opens the normal request form with the FACEIT link filled in, and the post-cast form block still applies. Blue buttons are matches nobody is on yet; grey ones would be a co-cast. Tonight's buttons have a 🔥.
- Very long lists are cut to fit one message and say how many more there are.

**Daily post.** Every day at `OPEN_MATCHES_POST_TIME` (default 17:00 Eastern) the bot posts the same list, headed **Upcoming Matches**, in `OPEN_MATCHES_CHANNEL_ID` (default: the community casters channel) and pings `COMMUNITY_CASTER_ROLE_ID` (default: the Community Caster role). The post is just the list, with no buttons; casters use `/request open` to request a match. It posts once per day, even across restarts; if the bot is down from 5 PM until 7 PM Eastern, that day is skipped instead of posting late. On a day with no confirmed upcoming matches nothing is posted and nobody is pinged. When every match that night (Eastern) is on the main stream, the list is still posted but the role is not pinged. Staff can post it any time with `/cf upcoming`: the reply (only they see it) has **Post & ping Community Casters** and **Post without ping** buttons. It posts in the same channel and does not replace the 5 PM post. The bot needs permission to mention the role (or the role must be set to mentionable).

### My casts (`/request mine`)

`/request mine` shows a caster their own casts. Only they see the reply, and it works in any channel.

- **Upcoming** approved casts, soonest first, with the match time, a Matchroom link, and whether the connection details were sent (or failed because their DMs were closed).
- **Past casts**, the 10 most recent, each marked ✅ form received, ☑️ marked received by staff, ❌ form missing, or ▫️ no form needed (finished before the form DM existed). Each missing form gets a button that opens the form with the request ID already filled in.

The reply starts with the caster's stats for the season running today (all time between seasons): casts finished, and the share of post-cast forms received. Only casts that got the form DM count toward that rate, and forms staff marked received count as in. A **Share my stats** button posts a public card in that channel with the season, cast count, form rate and the matches covered. It never shows upcoming games, connection status or links, and only the caster can press it.

Before it answers, the bot checks the form sheet for any missing forms in the list (the same `postCastForms` lookup the form gate uses), so a form sent since the last check shows as received. If the sheet cannot be reached, the reply says so. FACEIT-canceled matches are not listed, and a cast whose match time passed more than six hours ago counts as past even if FACEIT never reported a result.

### Post-cast forms (`/cf forms`)

`/cf forms` shows staff the totals (submitted and missing) and one line per caster who owes forms, with how many are missing and their form rate. It covers casts whose form DM went out on or after `POST_CAST_FORM_GATE_SINCE`. The bot checks the form sheet for the missing ones first, so a form that just came in shows as submitted.

- **Pick a caster** (menu): opens that caster's view in the same message: their form rate, every missing form with its date and request ID, and their latest submitted forms. Casters who owe forms are listed first.
  - **Nudge** DMs them one message listing every form they still owe, each with its own pre-filled link. Staff can nudge the same caster once an hour; the button is greyed out until then.
  - **Mark a form received** (menu, only their missing casts) is for a form that came in without its request ID.
  - **Back** returns to the main view.
- **Nudge all** nudges every caster who owes forms in one press, skipping anyone staff nudged in the last hour, and reports who could not be DMed.

A staff nudge also counts as the automatic 48-hour nudge. Form DMs, forms found on the sheet and nudges are all recorded in `/cf auditlog`.

**Main stream forms.** Main stream days get the same post-cast stats form, filled in by the main stream team instead of a caster. It is **one form per day and channel** (playcrossfire, playcrossfirecs, playcrossfirecs2: each official channel live that day gets its own): Twitch only has numbers for the whole stream, not per game.

- Once every main stream match that day is finished or cancelled on FACEIT (each checked every 5 minutes from its time), or 12 hours after the day's last match time, the bot posts the form in `MAINSTREAM_FORM_CHANNEL_ID` (default #CommunityStreamRequest), pinging `MAINSTREAM_FORM_USER_IDS` (default Crown and BignTallMatt). The link is pre-filled with the request ID (`MS-2026-11-10-playcrossfire`: the day and the channel), the channel, the day and every game on that channel ("A vs B / C vs D"). Days where every match was cancelled get none.
- Days this season that ended before `MAINSTREAM_FORM_SINCE` are listed in `/cf forms` without anything being posted or the automatic reminder: mark the ones already done as received, or press Nudge for one reminder listing the rest.
- In `/cf forms` they are one **🎥 MainStream** row next to the casters, one line per day: pick it to see them, **Nudge** (posts a reminder in that channel pinging the same people, once an hour) or **Mark a form received**. **Nudge all** includes it.
- The 48-hour automatic reminder and the 10-minute form sheet check work the same as for casts; a day's form coming in (or being marked received) ticks **Stats Collected?** on every match row of that day.

### Support tickets (`/cf tickets`)

`/cf tickets` posts the **⚔️ CROSSFIRE SUPPORT ⚔️** panel with a **📩 Contact Support** button in the channel it is run in (#open-a-ticket). Pressing it shows four subjects privately: **League** (then a second dropdown: Match / FACEIT Issue or Roster Change), **Arena** (then: report a player, live game problem, appeal, FACEIT link help), **Apply to Crossfire** and **General Support**. It shows them privately (only the person who pressed it sees them, so nothing is ever posted in the panel channel). Picking a topic asks its questions first, then opens a private channel (`match-0042-username`) that only the opener, the bot and the staff roles (`AUTHORIZED_STAFF_ROLE_IDS`, including Tournament Operations) can see, in `TICKET_CATEGORY_ID` or the panel's category. The channel starts with a header card holding the answers, who opened it, who is handling it and the priority. The opener replies in the same channel.

- **General Support**: what they need help with, their team, a screenshot or link (they can also post screenshots in the ticket).
- **Match / FACEIT Issue**: team, match link, what's happening, and whether the match is live, starting within the hour, later or finished. Live or about to start (or a FACEIT room that is live) is **🔴 Urgent** and the alert (below) also pings the on-duty admins: admins marked free right now on the Admin Schedule tab, or `ADMIN_ALERT_ROLE_IDS` when nobody is. The ticket itself only pings the person who opened it.
- **Roster Change**: captains only (from the team sync, the Team Captain role, or the Captain cell on the Roster Tracking tab); staff get a form to name the team. See below.
- **Apply to Crossfire**: what they're applying for, their Discord (filled in automatically), experience and links.
- **Arena / 10mans**: a second dropdown picks what it's about, and each has its own form. The ticket is called `arena-report-0042-name` (or `arena-live`, `arena-appeal`, `arena-link`). Arena Admin and Arena Operations (`ARENA_TICKET_ROLE_IDS`) can see it and claim, reassign, set priority and close it. The alert goes to #arena-tickets in CROSSFIRE INTERNAL (`ARENA_TICKET_ALERT_CHANNEL_ID`) pinging that server's Arena role (`ARENA_TICKET_ALERT_ROLE_IDS`), not Tournament Operations. One open ticket per person per kind.
  - **Report a player**: match link, who (FACEIT names), reason (cheating, toxic, griefing, left/AFK, smurf, other), what happened, clips. The bot reads the match and lists both teams (with Discord when linked through `/arena`), marks the reported players 🚩 and warns when a name isn't in that match or the game isn't an Arena Queue game. Cheating reports are 🟠 Priority.
  - **Live game problem**: match link (optional), what's wrong (server, someone left, wrong teams, need a sub, other), details. 🔴 Urgent unless FACEIT shows the game already finished.
  - **Ban / punishment appeal**: FACEIT name, what (ban, cooldown, Elo/result penalty, other), when, why it should be lifted. Flags when their Discord is linked to a different FACEIT account.
  - **FACEIT link / voice help**: their FACEIT, the problem (someone else has my FACEIT linked, not getting moved, wrong account, can't join the hub, other). The ticket shows who they're linked to now and who has that FACEIT linked, with the `/arena link` / `/arena unlink` fix.

Staff controls on the header: **Claim** (**Take over** once someone has it), **Reassign** (pick someone), a **priority** dropdown that overrides the bot's priority, and **Close** (optional reason). Claiming, reassigning and priority changes post nothing in the ticket; the header card (and the Tournament Operations alert) just show who is handling it and the priority. Closing posts the header and a `.txt` transcript of every message to Support Receipts (`TICKET_RECEIPTS_CHANNEL_ID`), then deletes the channel; if the transcript can't be posted, the ticket stays open. Each new ticket is also announced in `TICKET_ALERT_CHANNEL_ID`, pinging Tournament Operations (`TICKET_ALERT_ROLE_IDS`): "Hey @Tournament Operations, ticket **#0042 · General Support** (#support-0042-name) has been opened and needs help! Priority: 🔴 Urgent", with **Claim** (**Take over** once claimed) and **Open ticket** buttons; the alert updates to show who is handling it, and who closed it. One open ticket per person per topic. While `TICKETS_STAFF_ONLY` is `true`, only staff can open tickets from the panel (for testing a change); by default everyone can.

**Priority.** Match issues as above. A roster change is **🟠 Priority** when the team's next FACEIT match is within 24 hours, otherwise **🟢 Normal**; if the schedule can't be read the ticket asks the captain for the next match link and start time and flags it for staff. Every 10 minutes the bot re-reads open roster tickets' next match (each at most every 30 minutes) and bumps a ticket to Priority when the match moves inside 24 hours, unless staff set the priority. General Support and applications are Normal.

**Roster changes in a ticket.** The ticket shows the team, group, next match and the roster from the **Roster Tracking** tab of the Crossfire Player Tracking sheet (`ROSTER_SPREADSHEET_ID` / `ROSTER_SHEET_NAME`). The captain (or staff) picks a player and **Remove from team**, **Move to sub** (starters) or **Promote to starter** (subs), or presses **Add a new player** (as a starter, a sub or the coach). The coach can only be removed (optionally replaced by a new coach); HLTV is optional for coaches. **Change captain** picks anyone on the roster as the new captain: the Captain cell on the Team Info row gets their Discord name (else their IGN), the Team Captain role moves from the old captain to the new one, and the admins are asked to change the team leader on FACEIT. Once the sheet names a roster player as captain, only that player (or staff) can open roster changes for the team, even if the team sync still lists the old captain. Removing or benching can put a new player in the freed slot; promoting moves the sub into an open starter slot, or swaps with a starter they pick when all five are taken. A new player's details come in one form: their **FACEIT profile link**, Discord user, full name, HLTV link and optional Twitter. The bot looks the player up on FACEIT (which also confirms the account exists) and fills in their **IGN** (FACEIT nickname), **SteamID64** and **nationality** (FACEIT country). A second short form only appears when needed: their Discord ID if they weren't picked from the server, the SteamID64 if their FACEIT has no Steam account linked, or IGN / SteamID64 / nationality typed by hand if FACEIT can't be reached. Nationality is always saved as the country's full name, from one fixed list: "USA", "US" or "American" become **United States**, "UK" or "England" **United Kingdom**. Something that isn't a country ("NA") is refused, and a typo gets a suggestion ("Did you mean United States?"). A link that isn't a player profile, or a nickname FACEIT doesn't know, is caught straight away. Mistakes are listed with buttons to fix them. A summary with **Confirm** / **Cancel** follows.

On Confirm the Apps Script (`rosterTeam` / `rosterApply` actions) applies the change as steps (write a new player into B–I with Twitter/FACEIT/HLTV as hyperlinks showing `ROSTER_LINK_LABEL` "…", clear a slot, copy a player with their links, swap two rows, set the team's Captain cell), refusing if any of those rows (or the Captain cell) changed on the sheet in the meantime. On the Team Info row only the Captain cell is ever written. If the tab has a column headed "CHANGES" on row 1, a line is added under its last entry. If the write fails nothing goes to the admins. If both sub slots are full, Move to sub is still sent with a warning and the sheet is left for an admin. The change is posted in the ticket and in `ROSTER_CHANGE_CHANNEL_ID` (Roster Change Requests, pinging only the admin who claimed the ticket, or `ROSTER_CHANGE_PING_ROLE_IDS` (default `ADMIN_ALERT_ROLE_IDS`) when nobody has) with the team, group, who asked, the change, the new player, the team's FACEIT page (also an **Open team on FACEIT** button), a link to the ticket and "Please update this roster on FACEIT." **Done on FACEIT** (staff only) first checks the team on FACEIT: the player added must be on the FACEIT team, the player removed must be off it, and a new captain must be the team leader (players are matched by the FACEIT link on the sheet). If FACEIT doesn't match yet, the admin sees what's wrong and can fix it or **Mark done anyway**. Then the post is stamped with who did it and when, and the captain is pinged in their ticket ("✅ Your roster change is done on FACEIT"), or sent a DM if the ticket is closed. **Undo** (staff only, asks first) puts the changed rows back exactly as they were (links included) and the Captain cell too, reverses the Discord roles the change gave or took, adds "Undone: …" lines to the history, refreshes the roster in the ticket and tells the captain. Undo stops if those rows changed since (undo the later change first). That post is the only ping: a change that isn't marked done is not chased with reminders. **Duplicate players:** before Confirm, the bot looks for the new player's SteamID64, FACEIT link and Discord on every team of the Roster Tracking tab (`rosterFindPlayer`). A captain can't add someone already on a roster; staff see a warning and can still confirm. **Discord roles** follow a confirmed change (one written to the sheet): the new player gets the team's role (from `/cf sync target:teams`) and Season Participant; a removed player loses the team role, and Season Participant too unless they hold another team's role. The removed player is found from the sheet's Discord cell (ID or username). Anything the bot couldn't do (player not in the server, no role linked to the team, bot role too low) is listed in the ticket and the admin post. The roster list in the ticket refreshes after each change, so several changes can be made in one ticket. Every change also adds one line per player affected to the **ROSTER CHANGE HISTORY** box on the roster tab (found by its title; each row under the title is merged across the box), starting in the row under the title: "Nov 11, 2026 · Addice · Moved to sub · AJaxz · Sub · by krakenshort" (the date in Eastern time; Starter, Sub or Coach is the role the player ends up in, or had if removed), with the player's name linked to their FACEIT profile (existing players' links are read off the roster before the change). Actions: Added, Removed, Moved to sub, Promoted, or "Sent to admin…" when subs were full. Rows past the drawn box get its look and are merged. With no such box, the history goes on a **Roster History** tab (`ROSTER_HISTORY_SHEET_NAME`) with one column per field.

The tab has an 11-row block per team: a header row (Team, Captian, Twitter, FACEIT, HLTV, VRS, Abbreviation, Logo), the **Team Info** row with those values (its FACEIT cell may show "faceit.com/..." with the team link behind it; the script reads the link), the **Player Info** row (IGN, Discord, Twitter, FACEIT, HLTV, Nationality, SteamID64, Full Name), then Starter 1–5, Sub 1–2 and Coach with the player columns in B–I. The Discord cell gets the player's username when they were picked, or the typed ID.

The bot needs **Manage Channels** and **Manage Roles** (to set the ticket channel's permissions) in the ticket category, and to post files in Support Receipts.

### Team registration (`/cf registration`)

Replaces the season's Google Form. Captains never type a command: they click **Register Your Team** on a message in the sign-up channel, like a Discord forms bot. Staff post that message once a season.

**Setting it up: `/cf registration`, then Enter.** The command has no options: everything is in buttons and forms, only the person who ran it sees them, and it can be run anywhere.

- **The first time ever**, step 1 pops up. Each step is one Discord form, already filled in with what's set; after each one the setup panel shows a **Next** button for the next step (a form holds five boxes at most, and Discord can't open one form straight from another).
- **Once a season is set up**, the setup panel shows straight away, with these buttons:
  - **✏️ 1. Season & dates**, **✏️ 2. Payment & links**, **✏️ 3. Sheets & channels**: open that step's form to change it (a new season: change the season name in step 1 and go through the rest).
  - **Update the panel** (or **Post the panel** for a new season, **Move the panel there** when step 3 picks another channel): puts the changes live.
  - **Close sign-ups** while open; once closed, the green button reads **Reopen sign-ups**.
  - **See sign-ups**: every sign-up of the season by status, with links to their review cards.
  - **Undo changes**: forget what was changed here and not posted yet.
  - **🗑️ Delete season**: takes the season away as if it was never made, after a confirm that says how many teams signed up and paid. Deleted: the Register message, every sign-up and its review card, captains' unfinished forms, and the season's name and dates (a season of the same name starts again at #1); if the season had switched roster changes to its tab, they go back to the usual one. Kept: the fee, links, channels and registration sheet, so the next `/cf registration` opens step 1 already filled in. The season's sheet tabs and roles already given are not touched: delete the tabs in the sheet if you don't want them. It can't be undone.
- **🧪 Trying it live (staff):** when staff press **Register Your Team**, the form opens with a **🧪 Fill with test answers** button (captains never see it). One press fills in a made-up team ("TEST Team 1234", a made-up FACEIT link, VRS N/A), a test logo (an orange ring, saved in the logo folder like a real one) and 5 starters with test names and no Discord accounts; the final form has test emails in. Press **Review & submit**, tick both boxes and submit: it goes on the registration tab, a review card is posted, and Accept and Mark paid work as usual (PAID turns green and the team goes on the public list; as the captain, you get the captain role). Each staff member can have one team per season, so decline or withdraw it, or delete the season, to test again, and remove the test team's block from the sheet when you're done.

The steps:

1. **Season & dates**: season name, **sign-ups open at** (Eastern; blank = as soon as it's posted), **sign-ups close at** (Eastern, e.g. `1/15 11:59pm`; a date alone means 11:59 PM that day; blank = no end) and the team cap.
2. **Payment & links**: entry fee, payment link, rules link, VRS standings link and the **VRS date** (teams give their VRS team as of it).
3. **Sheets & channels**: the **registration tab**, the **public team list tab** and the **roster changes tab** (Google Sheet links, see below), and two channel pickers: where the Register message goes and where staff review sign-ups (both kept from last time).

**Using sheets you made yourself.** Open the tab in Google Sheets and copy the address bar: it ends in `#gid=…`, which says which tab. Paste the registration tab's link (e.g. **Season 8 RnR**'s "S8 Registration"), the public tab's link (e.g. **Season 8 Public Record**'s tab) and the roster changes tab's link (e.g. **Season 8 RnR**'s "S8 Roster changes") in step 3. Then:
- every sign-up is written on the registration tab, block after block (the layout below), and kept up to date; the Status cell reads WAITLIST, ACCEPTED, PAID, DECLINED or WITHDRAWN, and turns **green** once the team has paid;
- as soon as a team submits it's listed on the public tab, with the public info only (a declined or withdrawn team drops off);
- when the panel is posted, the roster changes tab gets a **ROSTER CHANGE HISTORY** box at L1 (blue title, drawn once; a box already there is kept);
- when a team is marked paid, its block goes on the roster changes tab in the same look (Team # in A1, team in B, captain in C, players in B–I: the columns roster changes read) and nowhere else;
- as soon as sign-ups open (at Post, or at the opening time if it's later), Roster Change tickets move to the roster changes tab (found by its gid, used by its name) and log each change as a line in its ROSTER CHANGE HISTORY box; staff are told in the review channel. Without a roster changes link they stay on the current tab;
- the bot makes no tabs of its own.

The sheet script's Google account needs edit access to these sheets. A link to a whole spreadsheet (no `#gid=`) still works the old way: the bot makes the season's three tabs on it (below).

The panel shows which steps are done (✅ ➡️ ⬜), what's live now, everything that's set, what was changed but isn't live yet, and anything wrong (a date that has passed, closing before opening, no review channel), with the post button turned off until it's fixed. Changes wait in the panel until posted (they're lost if the bot restarts; run `/cf registration` again).

**Roster changes switch tabs when sign-ups open.** Until then, Roster Change tickets edit the usual tab (`ROSTER_SPREADSHEET_ID` / `ROSTER_SHEET_NAME`, "Roster Tracking"). As soon as the season's sign-ups open (at Post, or at the opening time) the bot moves them by itself: to the roster changes tab linked in step 3, or, with a whole registration sheet, to the season's **"<season> Roster Tracking"** tab on it (it checks once a minute, so a restart doesn't miss it; the switch is saved and kept after a restart). It posts in the review channel: "📋 **Crossfire Season 8** sign-ups are open. Roster changes now use the "S8 Roster changes" tab". New season tabs are still copied from `ROSTER_SHEET_NAME`. Needs the sheet script connected (it doesn't switch in log-only mode).

**Posting it before sign-ups start.** With a **sign-ups open at** time, teams can see the message straight away: the fee, the dates and what the form asks for, with "Registration opens …" in each person's own time zone and a countdown. The button is greyed out and reads "Opens Jan 5, 2027, 7:00 PM ET" until then, and the bot turns it on by itself at that minute (it also checks once a minute, so a restart doesn't miss it). The opening time must be ahead and before the closing time. To open it early, clear that box in step 1 and press **Update the panel**. The season's sheet tabs are still made right away.

Posting puts up (or updates) the **<season> Registration** message: the fee, the closing time, the rules, what the form asks for, a "Teams paid" count and the **Register Your Team** button, with **Rules** and **VRS standings** link buttons beside it (also on the captain's form; links inside Discord's pop-up forms can't be clicked). The rules link starts as `CROSSFIRE_RULES_URL` until one is set. Everything is kept from last time, so next season usually needs only a new season name, dates and payment link. A new season name starts the numbering at #1 again, and posting a season makes its three sheet tabs (see below) if they aren't there yet. Picking a different panel channel moves the message there (the old one's button is removed). **Close sign-ups** turns the button off (staff can still review); registration also stops taking sign-ups at the closing time by itself. Admin staff only.

**The captain's form** (everything is private to them and saved as they go, so they can leave and come back):

1. **Team details** (pops up as soon as they click the button): team name, the team's FACEIT page link, Twitter / X, VRS team (or N/A; when staff set a **VRS date** in setup, the question reads "VRS team (as of January 5, 2027)") and the **logo** as a file upload: a **PNG, at least 500 × 500 pixels, with a transparent background**. The bot opens the file and checks it; a JPEG, one that's too small or a filled-in background (judged by the four corners) is refused with the reason, and an earlier logo is kept. The logo is saved as "<season> - <team>.png", viewable by link, in the Google Drive folder `REGISTRATION_LOGO_FOLDER` (paste the folder's link, e.g. `https://drive.google.com/drive/folders/…`; the sheet script's Google account must be able to edit it. A plain name instead is a folder the script finds or makes in its own Drive) and linked on the sheet; if that fails the team can still submit and staff ask for it.
2. **Players**: Starter 1–5 (required), Sub 1–2 and Coach (optional). Each player is **two forms** (a Discord form holds five questions at most), with a **Next: page 2** button between them. **Page 1**: full name, alias / IGN, nationality (always saved as the country's full name: "USA" becomes United States, and something that isn't a country is refused) and date of birth (MM/DD/YYYY; "March 14, 2007" and 2007-03-14 work too, two-digit years don't). **Page 2**: their **Discord username** (typed; a player who is not in the server yet can still be added, and is shown as "not in the Discord yet" on the form and the staff card), HLTV profile link (blank if they have none), FACEIT profile link, SteamID64 (**required**: 17 digits starting 7656119; the form says to paste their Steam profile link into steamid.io to find it) and Twitter / X (optional, `@handle`). The bot looks the FACEIT link up, which confirms the account exists. Mistakes are listed straight away with buttons back to either page, and what was typed is kept. Full names and dates of birth go on the staff registrations tab only: never on the public tab, and dates of birth never in Discord. **Roles:** when staff press **Mark paid**, every player and the captain get **Season Participant** and the **team's role** (made with the team's name if there isn't one). Players who haven't joined yet are listed for staff; when someone with that username joins the server, the bot links them to the roster (their Discord ID goes on the registrations tab and the card) and gives them both roles. To change a saved player, the captain picks them again and both pages open filled in. A player already on this form or on another team's active registration this season is refused.
   - **Getting players' answers:** **📋 Questions for players** shows the 9 questions (full name, IGN, nationality, date of birth, Discord username, FACEIT, HLTV, SteamID64, Twitter / X) as one block to copy and send to each player. When a player sends it back filled in, **📥 Paste player answers** asks which spot (the first empty one is picked) and takes the whole reply. The answers go through the same checks as the two forms: if all is well the player is saved; if not, it says what to fix and that page opens already filled in with what was pasted. The reply can be in any order, with other labels ("Name", "Country", "DOB", "Steam"), bullets or bold, and an answer on the line under its label.
3. **Review and submit** (turns on once the five starters are in; if anything else is missing it says exactly what): PayPal email for payouts, the team captain's Discord username (left empty when the person filling it in is the captain; the captain doesn't have to be in the Discord yet), and the two agreements (rules, and paying the entry fee; it says the sign-up is for a waitlist spot). On submit the bot checks the players are on the FACEIT team and notes on the staff card any who aren't (coaches excepted).

One active registration per captain, team name and FACEIT team per season. Clicking **Register Your Team** again shows a captain their unfinished form, or once submitted, their status, and they can **Withdraw** while on the waitlist or accepted.

**Reviewing.** Each sign-up is posted in the review channel as a card (team, captain, who submitted the form, roster with FACEIT/HLTV links, logo; emails are never posted) with staff buttons:

- **Accept**: the captain is DMed the payment link (needs `payment_link:`; it goes to whoever submitted the form when the captain isn't in the Discord yet or has DMs closed, and the note then uses the submitter's ID) and asked to put their **team name and Discord ID in the PayPal note**, ready to copy (`Alpha Wolves - 200000000000000001`). The card shows that note while the team is accepted, so a payment is easy to match before pressing Mark paid. Warns when accepted + paid teams pass the cap.
- **Mark paid**: adds the team's 11-row block to the season's **<season> Roster Tracking** tab (the first empty block, else after the last one, styled like the first block, with links shown as `ROSTER_LINK_LABEL`), gives the captain the Team Captain role (when they join, if they are not in the Discord yet) and DMs them. A team already on the tab (same name or FACEIT team) is left as it is.
- **Decline** (optional reason, DMed to the captain) and **Move back to waitlist** for declined or withdrawn teams.

**The season's sheet tabs.** Each season has three tabs on the registration sheet (step 3 of the setup; else `REGISTRATION_SPREADSHEET_ID`, "2027 RnR"), made when the season is posted (or with the first sign-up, if that failed). They are copies of the Roster Tracking tab (`ROSTER_SPREADSHEET_ID` / `ROSTER_SHEET_NAME`), emptied, so they have its layout and look: one 11-row block per team (headers, Team Info, Player Info, Starter 1–5, Sub 1–2, Coach) and a divider row.

- **"<season> Registrations"** (staff only): every sign-up, in sign-up order, block after block (A–L). A1 of each block says **Team #4** (its sign-up number, which is how the bot finds the block again). The header row: Team, Captain, Twitter, FACEIT, HLTV, VRS, Logo, Status, **Applied EST**, PayPal Email, FACEIT ID (the team's); on the Team Info row the Status shows WAITLIST, ACCEPTED, **PAID** (the cell turns green), DECLINED or WITHDRAWN, Applied EST is when the team submitted (like 12/07/2026 12:59 PM, Eastern), and the PayPal email is a **PAYPAL** link (click to write to it, hover to see the address). The player rows: IGN, Discord, Twitter, FACEIT, HLTV, Nationality, SteamID64, Full Name, Discord ID, DOB, **FACEIT ID** (the long ID every FACEIT account has, which stays the same when they change their nickname: the bot gets it from FACEIT when it checks their FACEIT link, so nobody types it; blank if FACEIT couldn't be reached). The captain's Discord ID is on their player row. **The look:** the bot writes values only, and each new block copies the look (colours, bold, borders) of the first block on the tab, so paste a block of labels at the top, format it, and the first team fills it. Who changed a status and when, the decline reason and who registered are on the review card (and in the REGISTRATION LOG, when the tab has one), not in columns. Where Roster Tracking has its history box, the **REGISTRATION LOG** gets one line per sign-up and status change: "Dec 6, 2026, 9:30 PM ET · #3 Alpha Wolves · Applied · by alexcap" (Accepted, Paid, Declined with the reason, Withdrawn, Moved back to the waitlist). A team's block is found again by its Registration # and rewritten on every change; Discord IDs and SteamID64s are written as text.
- **"<season> Registrations (Public)"** (or the public tab you linked): every team as soon as it submits (waitlist, accepted and paid), in sign-up order, each block with its **Team #4** in A1: team, captain (their IGN), Twitter, FACEIT, VRS, logo, status and when they applied (Applied EST), and each player's IGN, Twitter, FACEIT, HLTV and nationality. No Discord, SteamID64, full names, emails, dates of birth or decline reasons. It is rewritten after every change, so a declined or withdrawn team drops off. **Don't share the 2027 RnR spreadsheet itself by link**: anyone who can open it can see every tab. Put it in a spreadsheet of its own instead: make a new Google Sheet, share it as "Anyone with the link: Viewer" (and give the account the sheet script runs as edit access), and paste its link in the setup's **3. Sheets & channels** as the **public team list**. The bot then writes this tab there (the private tabs stay on 2027 RnR) and the Register message gets a **Registered teams** button to it. A "Publish to web" link of this tab works as the button too, but then the tab stays on 2027 RnR. Without a link, it goes on `REGISTRATION_PUBLIC_SPREADSHEET_ID`, else 2027 RnR.

The Register message also lists the registered teams itself, under the form's questions: each team's status (💰 paid, ✅ accepted, 🕒 waitlist) and name in sign-up order, in up to three columns of 15, updated after every sign-up and status change. Declined and withdrawn teams drop off.
- **"<season> Roster Tracking"**: paid teams (see Mark paid). Roster Change tickets edit `ROSTER_SPREADSHEET_ID` / `ROSTER_SHEET_NAME` until sign-ups open, then this tab (see above).

If the script can't open Roster Tracking, the tabs are made plain (the same labels, no colours). The account that runs the sheet script needs edit access to 2027 RnR. The registration message's footer shows teams paid against the cap.

Needs the updated Apps Script (`registrationSeason`, `registrationSync`, `registrationLogo`, `rosterAddTeam`, `rosterTabSetup` actions). The logo upload uses Google Drive, so redeploying the script asks for Drive permission once.

**Trying it without Discord:** `node tools/registration-sim.js` opens a local page (http://localhost:3213) that runs the bot's real registration code and the real Apps Script against a pretend Discord server, FACEIT, spreadsheet and Drive. It starts with the **Register Your Team** message already in #register, as staff would set it up. Register a team as a captain through the same forms (each has a **Fill with sample answers** button), then switch to staff to accept it and mark it paid. The page shows the registration message, the review cards, every DM, the season's three tabs on a pretend 2027 RnR (copied from a pretend Roster Tracking on Player Tracking) cell by cell, and the saved logos. The logo question has sample logos the bot refuses (a white background, 500 × 500) next to the right one. Switches make things go wrong on purpose: the script not redeployed yet, no sheet, Drive permission not approved, FACEIT down, the bot's role below Team Captain, a captain's DMs closed. A clock moves past the close date. A message or form Discord would refuse, or a click the bot answers twice or not at all, is listed as a problem. It has its own data file in a temp folder and never touches Discord, the real sheet or the bot's data. Restart it after changing the code.

### Streaming applications

Every 5 minutes the bot checks the Streaming Application form's response tab (the "CF Streams & Streamers" spreadsheet, tab gid `37125937`, through the Apps Script `casterApplications` action) and posts each new application in `CASTER_APPLICATION_CHANNEL_ID` (#CommunityStreamRequest), pinging `CASTER_APPLICATION_PING_IDS` (BignTallMatt). The card shows the applicant's Discord (a mention when the username is found in the server), their type and only their section's answers (Caster/Streamer: channel, someone else's stream, sponsors, with a note when they list a sponsor; Org: org name, channel, who covers, contact; Broadcasting company: company, website, individuals, teams), whether they are returning (approved casts and post-cast forms in) or applying for the first time, when they submitted, and a link to their row on the sheet. Email addresses are never posted. The first check only records where the tab ends, so applications already on the sheet are not posted.

### Caster reminders

- **30 minutes before game time** every approved caster gets a DM with the match time, Matchroom link, whether the connection details were sent, any co-casters, and the **Going live** button when the live board is on. It goes once per scheduled time, so a reschedule sends a fresh one. Casters approved inside those 30 minutes are skipped because they just got the approval DM. If the bot was down at the 30-minute mark, it still sends the reminder as long as the match has not started.
- **48 hours after the post-cast form DM**, if the form is still missing, the caster gets one more DM with the pre-filled form link. The bot asks the form sheet first. A form found there is recorded and no nudge goes out. If the sheet cannot be reached, nobody is nudged and the check is retried an hour later. Casts whose form DM went out before `POST_CAST_FORM_GATE_SINCE` are never nudged.

Both reminders are recorded on the request and in the audit log, including whether the DM was delivered.

### Casters pulling out

A caster can leave a request at any time with the **Cancel Request** button on their submission confirmation, with `/request cancel` (which autocompletes their own active requests), or, once approved, with the **Withdraw from this cast** button on the approval DM and the public approval post. A pending request is simply canceled. Withdrawing from an approved cast asks for an optional reason, then: the request becomes `withdrawn`, the website is told to delist the stream, the link is removed from the Google Sheet, the community channel is told the cast is off (and whether other approved casters remain), and the staff review channel is pinged with the match, time and reason. If the match is under 24 hours away the staff ping is marked as a late withdrawal. The event is audit logged as `stream_request_withdrawn`.

Setup:

1. Open the target spreadsheet, go to Extensions > Apps Script, and paste `docs/schedule-log-apps-script.gs`. Set `SHARED_SECRET` to a long random string. If the script is a standalone project instead, also set `SPREADSHEET_ID` to the ID from the spreadsheet URL.
2. Deploy > New deployment > Web app, Execute as **Me**, Who has access **Anyone**. Copy the `/exec` URL. Opening it in a browser should show `ok`.
3. Set `SCHEDULE_SHEET_WEBHOOK_URL` to that URL and `SCHEDULE_SHEET_SECRET` to the same secret.

Without `SCHEDULE_SHEET_WEBHOOK_URL` the bot runs in log-only mode. Sheet requests allow 45 seconds by default because Apps Script may wait for its document lock and sort the schedule tab. A failed sheet write never blocks the Discord approval; the approving staff member sees a warning and the failure is audit logged as `schedule_sheet_failed` (schedules) or `stream_link_sheet_failed` (stream links). Edits to the script need a new deployment version before the live URL picks them up.

## Persistent operations workflows

The JSON database is migrated in place. Set `BOT_DATA_PATH=/data/bot-data.json` when the Railway service has a volume mounted at `/data`; otherwise Railway filesystem replacement can remove bot state during deployment.

Set `AUTHORIZED_STAFF_ROLE_IDS` to the exact staff role IDs from every server where staff buttons or `/cf` are used. Administrator/Manage Server permissions are also accepted; role names are never trusted. The Tournament Operations role (`1474118305169019163`, overridable with `TOURNAMENT_OPS_ROLE_IDS`) is always added to this list, so it can use every staff and admin action on the bot. `SCHEDULE_OVERRIDE_ROLE_IDS` separately lists Tournament Operations roles that may schedule directly.

Team identities are scoped by Discord guild plus `TEAM_MAPPING_SEASON_ID`. Sheet sync prefers `FACEIT Team ID` or a UUID found in `FACEIT Team URL`, then falls back to an exact normalized team name. Similar names are never merged automatically.

For a season rollover, assign a brand-new `TEAM_MAPPING_SEASON_ID`, set `CREATE_MISSING_TEAM_ROLES=true`, and set `CREATE_NEW_SEASON_TEAM_ROLES=true`. The first sync creates fresh team roles even when old roles have the same names; later syncs reuse only the mappings saved in that season scope. Old-season roles are not deleted.

- `/cf sync target:teams dry_run:true` previews roster changes without changing Discord.
- `/cf mappings action:list` lists persistent team-role mappings.
- `/cf mappings action:inspect team:<name-or-id>` inspects one mapping.
- `/cf mappings action:link team:<name> faceit_team_id:<uuid> role:<role>` links or corrects a mapping while preserving aliases.
- `/cf mappings action:repair` reapplies mapped roles and private permissions to linked match rooms.

Authorized staff can submit a schedule inside a match room without team confirmation. Normal scheduling is `!schedule November 3 8 PM ET`. To bypass the configured window, a reason is mandatory: `!schedule November 11 9 PM ET --force production conflict`. Every staff submission is sent to the internal Discord with **Admin approve** and **Admin deny** buttons; the channel is marked yellow and Google Sheets is updated only after approval.

Veto setup requires the playoff championship ID in `PLAYOFF_SOURCE_IDS`, exactly seven maps in `VETO_MAP_POOL`, and seeds, which are worked out from the FACEIT playoff bracket (Upper Bracket Round 1) unless `VETO_SEEDS` or `/cf veto action:seeds` sets them. The FACEIT Open API match payload does not provide a verified tournament seed, so the bot never substitutes Elo, standings, or bracket position. `/cf veto action:seeds` stores a persistent per-match override; for the Grand Final, also set `advantage_team` to the actual upper-bracket winner (or configure `VETO_ADVANTAGE_TEAM`). `/cf veto action:start|inspect|reset|cancel` manages a linked playoff room. BO3 uses ban, ban, pick, pick, ban, ban, decider. Grand Final uses two bans and four picks; the remaining map is awarded to the explicitly configured upper-bracket winner for a 1-0 start and is not played. Staff must enter the veto result into FACEIT by hand (the bot can also send it to the website: `VETO_WEBSITE_ENDPOINT`).

Streamers use `/request stream`. Typing the old `!request` gets a reply pointing to `/request stream`. Requests require only a FACEIT matchroom link, a Twitch/YouTube/Kick channel URL, and an X/Twitter profile URL. Any number of casters may be approved for the same match. The bot reads the matchup and schedule from FACEIT, prevents duplicate active requests from the same caster, and gives the requester a one-click cancel button. Valid FACEIT links are grouped by match ID and checked every `STREAM_SCHEDULE_CHECK_MINUTES` (15-30 minutes); newly posted schedules, reschedules, removed schedules, cancellations, and completion update every active request. A schedule change is sent only to the casters who requested that match (pending or approved), by DM or, if their DMs are closed, in the channel they requested from. Tournament Ops are not pinged; the staff card is edited in place to show the new time. Invalid links remain reviewable but are clearly marked as ineligible for grouping, automatic schedule monitoring, and connection delivery. `STREAM_REQUEST_CHANNEL_ID` receives race-safe Approve/Deny controls, and FACEIT is refreshed immediately before approval.

At the scheduled time, staff receive one prompt per FACEIT match to submit either the CSTV connect command or official CROSSFIRE Twitch link. The value is DMed only to approved casters and is never posted to their source channel. `STREAM_STAFF_GUILD_ID` and `STREAM_STAFF_ROLE_IDS` explicitly authorize the internal Tournament Operations role to approve requests and deliver connection details. Staff can use `!sendip FACEIT_MATCHROOM_LINK MESSAGE` to immediately DM any connection details or instructions, or `!sendip FACEIT_MATCHROOM_LINK` alone to repost the IP prompt. A match on the main stream has its own, different IP for the crew (see [Two IPs on a main stream match](#two-ips-on-a-main-stream-match)). The bot deletes a valid `!sendip` command message when it has permission so its contents are not left in the channel. Verified FACEIT completion sends the configured post-cast form once; delivery state is persisted.

Operations reporting:

- `/crossfire upcoming`, `/crossfire team`, `/crossfire rounds`, `/crossfire veto`, `/crossfire help` expose only information visible to the requesting user.
- `/cf status` summarizes pending schedules, tickets, stream requests, mappings, and vetoes for staff.
- `/cf auditlog` shows recent persistent scheduling and operations events.
- Roster changes should go to `#make-a-ticket`.
- Set `ROSTER_TICKET_CHANNEL_ID=1418725495545004175` so pinned match messages link directly to the roster ticket channel.

## Community caster streams and website publishing

Casters request to stream a match from the community server, staff approve or deny from the staff channel, approved streams are pushed to the Crossfire website, and decisions are posted back where the request came from.

Flow:

| Step | What happens |
|---|---|
| Caster runs `/request stream` | Modal with a FACEIT matchroom link, a stream channel URL (Twitch, YouTube or Kick), and an X/Twitter profile URL. Matchup and schedule are read from FACEIT. Every validation error is listed at once. If `STREAM_COMMUNITY_CHANNEL_IDS` is set, requests only work in those channels. |
| Duplicate check | The same caster cannot have two active requests for the same FACEIT match. Different casters may each request the same match. |
| Posted to `STREAM_REQUEST_CHANNEL_ID` | Request saved as `pending` and posted with **Approve** / **Deny** buttons. If the staff channel is unreachable, the request is kept and re-posted automatically on the next tick or restart. |
| **Approve** | FACEIT is re-checked (finished or canceled matches cannot be approved), then the request moves atomically `pending -> approving`; a second staff member gets "already decided by @X". The website publish runs with retries. Success -> `approved`: card turns green, the caster is DMed, and an approval embed is posted in the originating channel tagging the caster. Failure -> `publish_failed`: card turns red with the error and a **Retry website publish** button, staff are pinged, and the caster is **not** told until it succeeds. |
| **Deny** | Modal requiring a 5-400 character reason. A denial embed with the reason is posted in the originating channel tagging the caster (DM fallback). |
| Schedule monitoring | FACEIT is polled every `STREAM_SCHEDULE_CHECK_MINUTES`. Schedule changes edit the staff card in place without pinging staff, notify only the casters who requested the match, and re-publish already-published streams to the website. Cancels, revokes and completed matches are also sent to the website as status updates. |
| Restart | Buttons keep working. Anything stuck in `approving` becomes `publish_failed` with a retry button and a staff alert. The bot audits that it can see and post in the stream channels and reports problems to staff. |

### Who gets the connection details

Every caster approved for the match gets their own DM, one per caster. That includes casters whose FACEIT link could not be verified when they submitted (matched on the room in their link) and casters whose website publish is still failing. A caster approved after the IP was already entered is DMed the saved details at approval, and the approver is told. When a DM fails (DMs closed or the bot blocked), staff are told which caster by name so it can be sent another way. Casters never get the main stream's IP, and while a match is on the main stream they get no IP at all (see below).

### #request-ip (`REQUEST_IP_CHANNEL_ID`)

When `REQUEST_IP_CHANNEL_ID` is set, that channel is the one place for match IPs. The **Caster Connection Needed** and **Main Stream Connection Needed** prompts are posted there instead of `STREAM_REQUEST_CHANNEL_ID`, and every CSTV connect or IP staff enter for any match (prompt or `!sendip`) is posted there in a copyable line, tagged with who entered it and how many approved casters it was DMed to. The main stream's IP is posted as **📺 MAIN STREAM** and pings the crew; a main stream match has no community casters' IP. Entering new details for a match posts them again. The official Twitch link is never posted. Audit event: `request_ip_posted` (the value itself is never logged). Because the prompt buttons check the Tournament Ops role in `STREAM_STAFF_GUILD_ID`, the channel should live in that server; admins can press them anywhere.

### Main stream (`/cf mainstream`)

When the official CROSSFIRE broadcast covers a match, stream staff run `/cf mainstream match:<FACEIT link>` (or leave out `match:` inside the match channel). Typing the old `!request mainstream` gets a pointer to the slash command.

| Option | What it does |
|---|---|
| `match` | Click it to pick an upcoming game from suggestions (date, time in ET and teams, soonest first; type team names to narrow it), or paste a FACEIT matchroom link, or several (spaces, commas or new lines between them; at most 10). Optional inside the match channel; left out anywhere else, it shows a list to pick several from. |
| `stream` | Which CROSSFIRE stream (autocomplete from `MAIN_STREAM_URLS`; default the first). |
| `caster1`, `producer` | Needed before the crew is posted in the Schedule channel. |
| `caster2`, `observer`, `admin`, `social` | Optional crew. |
| `remove` | `True` takes the match off the main stream. |

Running it again for a match that is already on the main stream updates it: only the options given change, so `/cf mainstream match:<link> producer:@someone` swaps just the producer, and `stream:` moves it to another channel. The reply (only staff see it) also has the stream dropdown and the **Add/Edit production crew** button.

The `match:` suggestions list every confirmed upcoming match (approved time, not started), marking the ones already on the main stream; picking one fills in its FACEIT link. Once a link is being pasted there are no suggestions, so Enter sends the link as typed. Discord refuses to send an option that was clicked but left empty: to use the list below, leave `match:` out entirely (or Backspace it away).

**Several matches at once.** Paste several links in `match:`, or leave `match:` out (outside a match channel) to get a list of confirmed upcoming matches not on the main stream yet (soonest first, times in ET) and pick up to 10. The `stream:` and crew options given with the command apply to every match (each gets its own Schedule post), and `remove:True` with several links takes them all off. The reply lists each match and what happened, then sends each match's usual details with its own stream dropdown and crew button. A link that isn't a FACEIT matchroom stops the whole command, so nothing is half done.

`remove:True` undoes everything for that match: the teams' notice is changed to "🚫 No longer on the main stream" (saying whether community casters still have it) with a short follow-up, the Schedule post is deleted (or marked **CANCELLED** if the bot can't delete it) and the crew is pinged in the Schedule channel, a cancellation note goes in #request-ip, the stream link comes off the Google Sheet and the row turns orange (community casters left) or is cleared, and the match shows normally again in Upcoming Matches. Audit event: `main_stream_removed`.

For the IP: the bot cannot read server IPs from FACEIT, so it forwards what staff enter as the main stream's IP: if it has already been entered for that match (Main Stream Connection Needed prompt or `!sendip LINK main`), it is posted to `REQUEST_IP_CHANNEL_ID` straight away; otherwise it is posted there the moment it is entered. **CSTV password:** set it once per season with `/cf season action:set CSTV password password:<pw>` (`password:none` removes it; `/cf season action:list` shows whether one is set, never the value). The Submit CSTV Connect form then asks only for the server `IP:PORT` (`connect IP:PORT;` also works) and has a password box prefilled `Yes`; the bot sends `connect IP:PORT; password "<pw>"`. Type `No` to leave the password off for that match. `!sendip LINK IP:PORT` does the same; add `nopw` at the end to leave it off. A full line typed by hand, or instructions, are sent as typed. The password is never written to the audit log.

Every main stream match gets a **Main Stream Connection Needed** prompt at match time (the same time the caster prompt goes out), once, with a **Submit Main Stream Connect** button (same form and season password box as the caster one); it is skipped if the main stream IP was already entered. `!sendip LINK main IP:PORT` sends it sooner, and `!sendip LINK main` alone reposts the prompt. Entering new details later posts them again. The official Twitch link delivery type is never posted there. Keep `#request-ip` private to the production crew; the post contains the connect command. Audit events: `main_stream_requested`, `main_stream_connection_entered` and `request_ip_posted` (the connection value is never logged).

#### No IP for community casters on a main stream match

While a match is on the main stream, its community casters get **no IP**, even when they are approved for it:

- The **Caster Connection Needed** prompt is not posted for it. One already open when the match goes on the main stream loses its buttons, and pressing **Submit CSTV Connect** on an older one is refused.
- `!sendip LINK IP:PORT` sets the main stream's IP (posted in #request-ip for the crew, never DMed). `!sendip LINK community …` is refused.
- A caster approved later is not DMed an IP saved for the match earlier; the approver is told why.
- An IP DMed to casters before the match went on the main stream cannot be taken back; the `/cf mainstream` reply warns when that happened.
- The official Twitch link is not an IP and can still be sent to casters from an open prompt.

Take the match off the main stream (`remove:True`) and its casters are treated normally again: the caster prompt goes out at match time (or straight away if that has passed). Audit event when an IP for casters is refused: `stream_connection_blocked_main_stream`.

It also tells the two teams in their match channel, once per match: a red "📺 This match will be on the main stream!" embed saying the match **will be casted live by** the official stream (the picked stream's channel name), with the approved match time, a Watch link and the FACEIT Matchroom. Running the command again does not repost it. If no match channel is found, the staff reply says so. Audit event: `main_stream_coverage_posted`.

**Edit from the Schedule post.** Once the match is posted in the Schedule channel, the post itself carries the controls, so nothing needs the match link again: the **Which stream?** dropdown, **Edit production crew** (the crew form, with the current crew filled in) and **Take off main stream** (asks first, then does what `remove:True` does). Only admins and stream staff can use them; anyone else gets a private "staff only" reply. Posts made before the controls existed get them within a minute of the bot starting.

**Production crew.** Set the crew with the command options above, or with the reply's buttons. The reply has a **Which stream?** dropdown and an **Add production crew** button (stream staff only). The dropdown lists `MAIN_STREAM_URLS` (default `playcrossfire`, `playcrossfirecs`, `playcrossfirecs2`; the first is preselected). Changing it later updates the schedule post and the teams' notice if they are already up. The button opens a form with user pickers: **Casters** (one or two: Caster 1 and Caster 2, required), **Producer** (required), **Observer**, **Admin** and **Social Media**. Once Caster 1 and Producer are set, the match is posted in `PRODUCTION_SCHEDULE_CHANNEL_ID` (default: the Schedule channel) in the usual format, pinging the crew:

```
Thursday, November 5, 2026
9:30 PM

Celestial Esports    VS    FUELED BY HATE

https://www.faceit.com/en/cs2/room/...

Casters: @Caster1 & @Caster2

Prod: @Producer
Obs: @Observer

Streams: https://twitch.tv/playcrossfire
```

The date and time are the approved match time as Discord timestamps, so everyone sees them in their own time zone ("Date and time TBD" if there is none). Roles left empty are left out. `Streams` is the stream picked in the dropdown. When the staff schedule is connected, each crew dropdown lists everyone on it who can do that role: free people first, then anyone not free then, marked "⚠️ Not free" with the reason (busy, on another main stream crew, or not filled in), so they can still be picked; after saving, the reply lists anyone picked who isn't marked free. Press the button again (it then reads **Edit production crew**) to change the crew: the form opens with the current picks and the existing post is edited, not reposted. When the connection details are posted in #request-ip for a main stream match, the post pings the crew. If the IP was posted before the crew was set, saving the crew sends a short ping in #request-ip linking the IP post; on later edits only newly added people are pinged. Everyone on the crew also gets a DM when the match is first posted: the match, their role(s), the time in their local time, the stream, the FACEIT room and a link to the Schedule post. People added later by an edit get the same DM; people already DMed for that match are not DMed again. Someone taken off the crew by an edit (or replaced, e.g. `producer:@someone-else`) gets a DM saying so, if they had been told they were on it; adding them back later sends a fresh DM. If someone's DMs are closed, the staff reply says so. Audit events: `main_stream_crew_set`, `main_stream_crew_dmed`, `main_stream_crew_removed_dmed`.

#### Social info (Social Media team)

Facts for the Social Media team to write their own posts, in `SOCIAL_CHANNEL_ID`. Only main stream change notices ping anyone:

- **Daily at `SOCIAL_POST_TIME` (4 PM ET): "Tonight on stream".** Main stream games with time, both teams (with their X handles), the stream and the production crew (casters, producer, observer), then every community-cast game tonight with its caster channels (co-casts together). Posted once something is on stream that day; edited when a crew, cast or time changes.
- **`SOCIAL_CARD_LEAD_MINUTES` (2 hours) before each main stream match: "Social info" (before-game post).** Time in ET and CT, stream, crew, round, team tags ("none on file" when missing), what's at stake, form (each team's record, streak and group place), head to head this season (or "First meeting this season"), storylines and players to watch from the prep pack, and maps (filled in when they lock). What's at stake for a group match plays out every result of the group's remaining games with the top `GROUP_ADVANCE_COUNT` (2) going through: "Elimination match." when a loss knocks a team out, "a win sends them through", "already through" / "can't advance anymore", and, in a team's last group game, "a loss leaves them relying on other results or tiebreaks" (ties on wins count as undecided). The prep pack's What's at stake shows the same. A "🔴 LIVE NOW" line is added at the start and taken off when the match ends.
- **When FACEIT finishes the match: "Final" (after-game post).** Its own message, as a reply to the before-game post: the result, each map's score, the match's top player (most kills), both teams' X tags and the stream.
- **When something already announced changes: "Change" notice.** Every minute the bot compares the saved data with what it last announced, whatever changed it (`/cf mainstream`, the crew form, a crew member dropping out, a reschedule). An edit is silent, so besides editing the roundup and the match card it posts a short notice, as a reply to the post it corrects: `Producer: ~~@old~~ → @new`, and the same for casters, observer, time, stream and teams. A match taken off the main stream gets "❌ Off the main stream" (its match card says so too), one put on after tonight's roundup gets "➕ Now on the main stream", and a community cast added, cancelled, moved or re-channelled tonight gets a notice under the roundup. Notices only go out for facts that were already up (the Schedule post, the match card or that night's roundup); admin and social-media crew changes are not announced here. Every main stream notice (change, on, off) @mentions the match's Social Media person from the crew; if nobody is assigned it pings the `SOCIAL_PING_ROLE_ID` role (the Media team by default; `none` turns that off). Community cast notices ping nobody.

The Schedule channel post is kept in step the same way: if it no longer matches the data (for example a new approved time) it is edited in place, and on a new time the crew is pinged with the new time. A Schedule post staff deleted by hand is not posted again.

Team X handles come from an **X** column on the Team Info tab (a handle like `@team` or an x.com link); `/crossfire teamnotes team: x:` sets it. They are left out of the prep pack notes and links.

#### Caster prep packs

Every main stream match gets a prep pack in `PREP_CHANNEL_ID` (default the match stats channel) `PREP_LEAD_MINUTES` (45) before the start, pinging its casters only. Until 2 hours after the start the bot checks the lineups and maps every minute (every 30 seconds from the match time, or from when the FACEIT room starts its veto, until the maps lock) and, when one changes, edits the post with an "Updated: maps are in / a lineup changed" line. FACEIT's picks only count once the room is past voting (CONFIGURING / READY / ONGOING), so a half-finished veto never shows up as the maps; a bot-run (playoff) veto lists each ban and pick as it happens. Once a FACEIT veto is done, the Maps section (and the crew ping reply) lists the whole veto in order: each ban and pick with the team that made it, then the left-over decider, each played map numbered (from FACEIT's public veto history, `api.faceit.com/democracy/v1/match/{id}/history`, which the Data API does not have; if it can't be read, just the maps are shown). Each team card has a **Ban rate** line: how often the team banned each map in its finished season matches, and its most common first ban. Vetoes of finished matches are stored once (`matchVetoes`), filled in the background a few per minute; playoff matches use the bot's own veto. When the maps lock, a **Map facts** reply goes under the post (per map: each team's record, last result and best current player on it, and head-to-head on it), pinging the casters, producer and observer; the producer and observer are not pinged before that. `/cf prep match:<link>` builds one for any match on demand, with a **Post in #channel** button that posts it in `PREP_CHANNEL_ID` (for when the automatic post failed or came out wrong). For a main stream match that already has a prep post the button reads **Replace the post**: the old post is edited to link the new one, the new one gets the lineup and map updates from then on, and nobody is pinged again; with no earlier post the casters (and the crew, if the maps are in) are pinged as usual. Season records read every FACEIT competition the bot has stored matches from this season, so the Group Stage still counts after `FACEIT_SOURCES` moves to the Playoffs.

A pack has a match card (time, round and group, what's at stake, maps with each team's record on them and the bans when the bot ran the veto, head-to-head this season, talking points such as unbeaten runs, streaks, maps never lost, stand-ins, a hot player, first meeting or rematch, and links) and a card per team (roster with 👑 captain and stand-ins; Record: match and map record, streak, group standing, round differential (rounds won minus lost), overtimes and the closest map; the season's results (newest first, up to 8) with map scores; Map pool, most played first; top players by K/D with kills, deaths, ADR and HS%; FACEIT, HLTV and Liquipedia links). A team's pronunciation and notes from the Team Info tab are posted as their own reply under the pack, only when the team has some. Season data comes from the FACEIT championship matches (cached 10 minutes) and each finished match's stats, stored once and filled in the background a few per minute. Team links and notes come from the **Team Info** tab (Name, HLTV, Liquipedia, plus Pronunciation and Notes added by `/crossfire teamnotes`; names match FACEIT loosely, e.g. "Celestial" = "Celestial Esports"), read every 30 minutes.

#### Crew availability (staff schedule sheet)

The bot reads the **PROD SCHEDULE** and **Admin Schedule** tabs of the "CF Game and Staff Schedule" spreadsheet through the same Apps Script web app (`availability` action), every `CREW_AVAILABILITY_SYNC_MINUTES` (default 10). Nothing about the tabs has to change:

- **Layout:** a header row with dates across the top (`Monday 11/09/2026`) and names down the column to its left. Several week blocks per tab are fine.
- **Day colours** are matched to the legend on the tab itself (Can Work = free, Could Work = maybe, Cant Work = busy, Free for partial a day = use the text), so a colour change in the legend just works; slightly different shades still match. With no legend, any green is free, yellow maybe, red busy.
- **Day text** refines it: `8:00PM START` (latest start), `After 7 EST`, `8-10pm`, `7-8 EST//After 9:30EST`, `9pm-12am`. Busy words (`Team Prac`, `LAN`, `busy`) with times mean busy then; without times, busy all day. CST/MST/PST are converted. A blank, uncoloured cell is "not filled in".
- **Roles** come from the name cell's colour and the role legend (PRODUCER ONLY, PLAY BY PLAY / COLOR = caster, OBSERVER ONLY, Match Admin, SMM Admin = social, Match & SMM Admin). No role colour = any production role on PROD SCHEDULE, Admin on an admin tab.
- **Role overrides:** a name cell has one colour, so someone who does two roles (an Observer who also produces) gets the second with `/cf crewrole name:<name> add:Producer`. `remove:` takes an added role back, or hides one the sheet gives. Overrides stay when the sheet's colours change; `/cf crewrole` with no name lists them.
- **Discord accounts:** names are matched to members by username, display name or nickname. `/cf crewlink` lists anyone it couldn't match and links them by hand.
- A match is assumed to run `CREW_MATCH_LENGTH_MINUTES` (default 180), so "free 8-10pm" is only partly free for a 9:30 match. Someone already on another main stream crew within that time counts as busy.

What it drives:

- **Crew form:** each dropdown lists only people free for that match who can do the role, free first, then partly free and maybe, each with how many main stream matches they've worked this week (fewest first). Current picks always appear. A role with nobody free falls back to the normal user picker.
- **`/cf mainstream` crew options** suggest the same list as you type (typing a name searches everyone). Picking someone not marked free, or already on another crew then, works but adds a warning to the reply.
- **`/cf whosfree when:<Thurs 9:30pm | 11/12 9pm | today 9pm | FACEIT link>`** shows who is free, partly free or maybe for every role at that time. `length:` overrides the match length. A day with no time (`today`, `tomorrow`, `Thurs`, `11/12`, `Nov 12`; empty = today) shows everyone's whole day instead: all day, part of the day (`8 PM–10 PM`, `after 7 PM`, `latest start 8 PM`), maybe and not filled in, plus who is already booked on a main stream crew that day.
- **"Can't make it" button** on every crew DM: after a confirm, the person is taken off the crew, the Schedule post is edited, and staff get an alert listing who is free to replace them.
- **Availability changed after booking:** if a booked crew member's day turns busy on the sheet, staff get an alert (once per change) with replacements. They stay on the crew until staff change it.
- **`/cf availstats [season:]`** counts, per person, how many days they marked **green**, **yellow** or **red** on the staff schedule, and how many they left **blank** (Avail = green + yellow), for the current season up to today. It replies with a table and a CSV of the same numbers. The sheet only shows a week or two, so every sync saves each person's colour for today and later days; once a day is over it keeps the colour it had at the end of that day. Counting starts the day this went live, and only days a person's row was on the sheet count. Colours are read by hue (the tabs' legends name them differently: "Can Work" is green on one tab and yellow on another); other colours fall back to the legend, with partial-day colours counted as yellow. A cell with text but no colour counts by its text: free all day = green, busy = red, a time window = yellow. "Want To Work" is now read as free in a legend.
- **Sunday reminder** at `CREW_REMINDER_TIME` (default 18:00 ET): everyone who hasn't filled in any day of next week gets a DM with the sheet link (`AVAILABILITY_SHEET_URL`). If next week isn't on a tab yet, nobody on that tab is nagged and the summary says so.

Alerts go to `CREW_ALERTS_CHANNEL_ID`, pinging whoever set the crew; without it they are DMed to that person. `CREW_AVAILABILITY=off` turns all of this off. Audit events: `main_stream_crew_dropped`, `main_stream_crew_availability_changed`, `crew_availability_reminders_sent`, `crew_name_linked`, `crew_role_changed`.

**Google Sheet.** `/cf mainstream` adds the picked stream's Twitch link to the match's `STREAM` cell (picking a different stream in the dropdown swaps it). The bot also tells the sheet how to colour the match row (columns A–N): cornflower blue for a CROSSFIRE main stream game, orange for a community cast, and the colour is cleared when the last caster drops off. Main stream wins when a match has both. Row colours need the updated `docs/schedule-log-apps-script.gs` deployed (Deploy > Manage deployments > Edit > New version); an older script still adds the links but leaves the colours alone.

**Results and Stats Collected.** Every 10 minutes the bot also:
- writes the result of finished matches into a **Result** column (found by header, created after the last column if missing), e.g. `Celestial Esports won 13-7 (Mirage)` or `Celestial Esports won 2-1 (Mirage 13-7, Inferno 10-13, Nuke 13-11)`. It checks scheduled matches from 45 minutes after their start time, going back 14 days, a few at a time. Canceled matches get no result.
- ticks **Stats Collected?** on the match row once a caster's post-cast form for that match is in (or staff marked it received). A checkbox cell gets checked; otherwise ✅ is written. Only casts since `POST_CAST_FORM_GATE_SINCE` count.

The MATCH column (FACEIT link) shows the word **Link**, hyperlinked to the match page (rows are still found by the link behind it), and each stream in `STREAM` shows as its channel name (e.g. `playcrossfire`), hyperlinked to the stream, one per line. Notes staff type in that cell are kept. To convert rows already on the sheet, run `convertLinksToLabels` once from the Apps Script editor.

Each is written once per match. Both need the updated Apps Script; with an older script the bot retries every 6 hours. Audit events: `sheet_result_written`, `sheet_stats_collected`.

Staff management (admins and the stream staff role):

| Command | What it does |
|---|---|
| `/cf streams action:list` | Every active request: waiting for review, approved, and approved casts the website did not accept (each with a **Retry** button). |
| `/cf streams action:inspect request_id:` | Everything about one request. |
| `/cf streams action:cancel` | Cancels pending or approved requests by `request_id:`, `match:` (FACEIT link) or `caster:`, with an optional `reason:` sent to each caster. |
| `/cf upcoming` | Post the Upcoming Matches list now, with a choice of **Post & ping Community Casters** or **Post without ping**. |
| `/cf tickets` | Post the **Open a ticket** panel (General Support, Match / FACEIT Issue, Roster Change, Apply to Crossfire) in this channel. |
| `/cf registration` | Team registration, no options: the first time, a 3-step setup (1. season & dates, 2. payment & links, 3. sheets & channels); after that, a staff panel with a button per step, **Update the panel**, **Close / Reopen sign-ups**, **See sign-ups** and **Delete season**. When sign-ups open, roster changes move to the season's roster tab by themselves. See [Team registration](#team-registration-cf-registration). |
| `/cf forms` | Who owes post-cast forms. Pick a caster to see their casts, **Nudge** them or **Mark a form received**; **Nudge all** nudges everyone who owes. |
| `!sendip FACEIT_LINK MESSAGE` | DMs connection details to every approved caster now. `!sendip FACEIT_LINK main MESSAGE` sets the main stream's own IP instead (posted for the crew, never DMed to casters). Without a message it reposts the IP prompt (`main` for the main stream's). |
| `/cf mainstream match:<link>` | Puts a match on the official stream (teams told, sheet updated, main stream IP to #request-ip); `stream:` and crew options set or change it; `remove:True` takes it off. Several links at once, or no `match:` to pick matches from a list. |
| `!addgame <FACEIT link> [time]` (or `!add game`) | Fixes a match the automatic flow missed: adds or updates its sheet row and re-adds its main stream and approved caster stream links, and confirms the match in the bot (so it shows in `/request open`, the Upcoming Matches post, crew planning and IP prompts) when the bot had no readable approved time. Time: the one typed after the link (e.g. `11/9 8:30 PM ET`), else the approved time, else FACEIT's. Staff only. |
| `/cf prep match:<link>` | Caster prep pack for any match (only to you): both rosters (captain, FACEIT level, stand-ins), season records, last 3 results, map pool, top players, closest maps, group standing, head-to-head, maps/veto, talking points, team notes and links. A button posts it in the prep channel (or replaces the main stream prep post). Production role and stream staff. |
| `/crossfire teamnotes team: [pronunciation:] [notes:] [hltv:] [liquipedia:] [x:]` | Production role and stream staff: see or set a team's row on the Team Info tab (`none` clears a field). Shown in every prep pack for that team. |
| `/cf crewstats [user:] [season:]` | Season counts: main stream matches per person per role (casters, producer, observer, admin, social) and community casts per caster; `user:` shows one person's matches. Played matches count; booked ones show as (+N). |
| `/cf crewimport` | Reads this season's Schedule channel crew posts (the bot's and hand-made ones: `Casters: @A & @B / Prod: @C / Obs: @D …` with the FACEIT link) so crews from before the bot kept them count in `/cf crewstats`. Shows a preview first; nothing is saved until **Import**, and nobody is pinged. Safe to run again. |
| `/cf whosfree when:<time or link>` | Who on the production/admin crew is free then, by role, from the staff schedule sheet. |
| `/cf crewlink [name:] [user:]` | Lists staff schedule names not matched to Discord; with `name:` and `user:` links one by hand. |
| `/cf crewrole [name:] [add:] [remove:]` | Gives someone a crew role their staff schedule colour doesn't (e.g. `name:Explodingh add:Producer`), or takes one away. `name:` alone shows their roles; no options lists every override. |

The retired `!cancelreq` and `!resendip` reply with a pointer to their replacements. Embeds use Discord timestamps so each viewer sees the match time in their own time zone.

### Website contract

Leave `WEBSITE_ENDPOINT` empty for **log-only mode**: approvals succeed and the payload is printed to the log, so the Discord flow can be tested before the site integration exists. Set `WEBSITE_ENDPOINT` and `WEBSITE_API_KEY` to publish for real.

The bot sends one HTTP request per approval, per retry, and per later status or schedule update:

```
POST {WEBSITE_ENDPOINT}
Authorization: Bearer {WEBSITE_API_KEY}
Content-Type: application/json
Idempotency-Key: caster-request-{request_id}
```

```json
{
  "version": 1,
  "source": "crossfirebot",
  "request_id": "stream-abc123-xyz",
  "status": "approved",
  "event": { "title": "Team Alpha vs Team Beta", "starts_at": "2026-11-04T19:00:00.000Z" },
  "match": {
    "faceit_match_id": "1-0000...",
    "faceit_url": "https://www.faceit.com/en/cs2/room/1-0000...",
    "faceit_verified": true,
    "faceit_status": "SCHEDULED",
    "team_a": "Team Alpha",
    "team_b": "Team Beta",
    "scheduled_at": "2026-11-04T19:00:00.000Z"
  },
  "stream": {
    "url": "https://twitch.tv/somecaster",
    "platform": "twitch",
    "caster": { "discord_id": "1234", "discord_name": "somecaster", "social_url": "https://x.com/somecaster" }
  },
  "approved_at": "2026-10-30T15:41:12.000Z",
  "approved_by_discord_id": "9876",
  "sent_at": "2026-10-30T15:41:14.000Z"
}
```

- `status` is `approved`, `canceled`, `revoked`, or `completed`. The site should **upsert on `request_id`** and hide streams that are no longer `approved`.
- `starts_at` and `scheduled_at` are `null` until FACEIT schedules the match; a follow-up `approved` payload arrives when it does.
- Reply `2xx`, optionally `{"id": "..."}` which is stored on the request for audit. `5xx`, `429`, and timeouts are retried with exponential backoff up to `WEBSITE_MAX_ATTEMPTS`; any other `4xx` is a hard failure surfaced to staff immediately.
- To swap the integration, implement another publisher in `src/websitePublisher.js` with a single `publish(request, context)` method and select it in `createWebsitePublisher`. Nothing in the Discord code changes.

## Crossfire Arena 10mans voice (`/arena`)

Every `ARENA_POLL_SECONDS` (20) the bot checks the FACEIT **Arena Queue** hub (`ARENA_HUB_ID`, `ae1514c3-…`; the games live there, not in the Crossfire Arena club). When a game's captain draft is done (both teams full and past captain pick):

- Two team voice channels are made in the Arena category (`ARENA_CATEGORY_ID`), named after the teams: **🔵 Team Zoro** and **🔴 Team Beta**. Everyone can see them (so people know games are on, and who's playing), but only that team's linked players and the Arena staff roles (`ARENA_STAFF_ROLE_IDS`: 🛠️ Staff, Arena Admin, Arena Operations) can join each one; those roles can also use the staff `/arena` commands.
- Players can join their team's channel right away, but nobody is moved in until the game **goes live** (FACEIT shows it ONGOING: everyone has connected and the knife round starts; picked up within one check). Then linked players who are in any voice channel are dragged into their team's channel. Discord doesn't let bots pull in people who aren't in voice, so anyone on the game who **connects to voice later, or joins the Queue** (`ARENA_QUEUE_CHANNEL_ID`), is moved then. **Each player is moved once per game.** After that the bot never moves them again, so someone who steps out to talk in another channel is left alone; they keep permission to join their team channel and can walk back in. If that permission is ever lost (edited by hand, a failed update) the bot puts it back on its next check.
- Players the bot can't place get a post in arena-info (`ARENA_INFO_CHANNEL_ID`) with one button per unknown FACEIT name: **click your name**, you're linked and moved. The post shrinks as people claim and is deleted when the game ends.
- When FACEIT says the game is finished or cancelled, the bot posts "Game over" in both channels' chat, waits 30 seconds (`ARENA_END_DELAY_SECONDS`), then moves everyone still in them back to the Queue and deletes the channels. `/arena cleanup` does it straight away.

**Who is who.** A FACEIT account is linked to one Discord account (and the other way round) and remembered:
1. League players: their Steam ID (FACEIT sends it with each game) is looked up on Roster Tracking and the Discord cell found in the server.
2. Name match: a FACEIT name that exactly matches the Discord name of one person sitting in Arena voice (case and symbols ignored).
3. Clicking their name on the arena-info post, the **Link FACEIT** button (posted with `/arena panel`) or `/arena link faceit:<name>`.

Claiming a FACEIT account that's already linked to someone else is refused and posted to `ARENA_STAFF_LOG_CHANNEL_ID` (default: the calladmin channel).

**Reaction roles:** `/arena roles` (Arena staff) posts a message in the channel it's run in with 🎮 **Crossfire Arena** (`ARENA_ROLE_ID`) and 🔔 **Game Ping** (`ARENA_GAME_PING_ROLE_ID`); `message_link:` sets up an existing message instead, or right-click your own message > **Apps** > **Add Arena role reactions**. Right-click > **Apps** > **Repost with Link FACEIT button** posts a bot copy of a message (text and images) with the Link FACEIT / Unlink buttons (bots can't add buttons to someone else's message); role reactions on the original carry over. React to get the role, remove the reaction to drop it. When the bot starts it gives the role to anyone who reacted while it was offline (it never takes roles away on its own).

**Commands:** `/arena link faceit:` (staff add `user:` to link or move someone else's link), `/arena unlink` (staff: `user:` or `faceit:`), `/arena whois`, and for staff `/arena status` (live games, channels, how many are linked), `/arena panel`, `/arena cleanup` (ends finished games and deletes leftover Arena channels; `everything:true` ends every game it's tracking). `ARENA_ENABLED=false` turns it all off.

The bot needs Manage Channels, Manage Roles, Connect and Move Members in the Arena category (it's Administrator in the league server), and the Server Members and Voice States gateway intents (Voice States needs no approval).

## Crossfire Arena: match data, live games, stats and CF Rating

On top of the team voice channels, the bot keeps a record of every Arena match, runs a permanent rating, and shows the Arena in two channels. It reuses the Arena hub poller and the FACEIT ↔ Discord links from above (no second poller or link store). Nothing here pings anyone. `ARENA_HUB_FEATURES=false` turns it all off (the voice channels keep working).

Everything is keyed by FACEIT player id: players who never linked Discord still get records and a rating; Discord is only used for roles and display.

**Channel permissions (for staff):** in 🎮┃arena-games and 🤖┃arena-data, @everyone should be able to view and read but not send. The bot needs Send Messages, Embed Links and Manage Messages (to pin and edit), and Manage Roles for the rank roles.

### Match record

Every Arena hub match is saved in `arena-games.json` next to the bot's data file (`ARENA_GAMES_PATH` to move it): FACEIT match id, hub, Arena season (the FACEIT hub season it finished in), status (finished or cancelled), start and finish time, map, server, score, winner, FACEIT link, both teams with captain and players, each player's kills, deaths, assists, ADR, K/D, headshot %, MVPs and HLTV Rating 1.0, and voice activity (first joined a team channel, last seen in one, seconds). A match being drafted or played is tracked by the poller and saved when it ends. The rating fields of a match (team average before, win chance, each player's rating before/after/change, K, loss protection, placement) come from the rating replay below.

Older matches are loaded from the FACEIT hub in the background, a page at a time, backing off when FACEIT says to slow down. FACEIT's list only goes back so far (about 550 matches, to May 2026, when this was written).

### Match cards and pinned messages (🎮┃arena-games, `ARENA_GAMES_CHANNEL_ID`)

- **Match card:** one message per match, edited in place. Posted when the draft finishes with both teams, captains, each player's rank and rating (or `Placing 3/5`), each team's average rating and win chance, the map once known and the FACEIT link. Finished: winner, score, map, top fragger and each player's rating change, e.g. `Name  Blaze II  +16 → 1201`, `Name  Inferno III  −8 → 1291 (loss protected, carried)`. Cancelled: "Match cancelled, no rating change." FACEIT's API gives no running score, so the score appears when the match ends. If FACEIT has no stats yet at the end, the card shows the result and the rating changes follow when the stats arrive (after 30 minutes the match is rated without them).
- **Live games board:** one pinned message listing every match drafting or live, with a link to its card; "No Arena games live right now." when there are none.
- **Draft card:** when a game pops and the captains are picking, a card in arena-games lists the players not picked yet and each team so far, with CF rating, games, win %, K/D, ADR and Rating from Arena games. It is edited as players are picked and becomes the live match card when the draft is done. No pings. The "not picked yet" list shows only if FACEIT lists those players on the match during the draft; the bot logs what FACEIT sent once per draft (`[Arena] draft ...`). `ARENA_DRAFT_CARD=false` turns the card off.
- **Tables:** the draft, live and finished match cards and both pinned leaderboards use code-block tables so the columns line up. The finished card is a scoreboard per team (K, D, A, ADR, Rating and the CF rating change; `*` marks a protected loss). The server is not shown: Arena games are always in Chicago.
- **Gladiator role:** on (`ARENA_GLADIATORS=false` turns it off, and the votes with it). A role for people who keep playing Arena, given and removed by the bot to players with a linked account. Earned with at least 10 Arena games ever and 3 of the last 20 finished games. Who holds it on the day it is switched on is worked out from the match history; from that day everyone's missed games are counted from zero (the bot remembers the day). Once 20 games have finished without a holder, a 14-day timer starts: one game clears it, otherwise the role is removed. Players with 100 or more games get 40 games before the timer, and one game brings the role back after losing it. Nobody is messaged about it: the warning DMs (when a timer starts, and 3 days before it ends) are written but parked, off unless `ARENA_GLADIATOR_DMS=true`. A role named "Gladiator" is reused, a missing one is made (`ARENA_GLADIATOR_ROLE_ID` names it instead). When the bot gives someone the role it posts "Welcome to the pit" in the Gladiator channel (`ARENA_GLADIATOR_CHANNEL_ID`, `1578468384344113295`), pinging them, with what the role is for and how to keep it; when it takes the role away it posts that they left the pit and how to earn it back. Several changes at once share one post. Roles given or removed by hand are not announced. `ARENA_GLADIATOR_CHANNEL_ID=none` turns the posts off. The rules are in `src/gladiator.js`.
- **Arena votes:** need the Gladiator role on. Staff and Arena Admins run `/arena poll start` with a question, 2 to 5 options and how many hours it stays open (72 by default). The vote is posted in the Arena bulletin channel (`ARENA_POLL_CHANNEL_ID`) with a button per option. Only people who held Gladiator when it opened can vote, one vote each, changeable until it closes. The message shows the live split as a bar per option with its share and votes, like a Discord poll; when it closes (on time, or with `/arena poll close`) the bot adds the result and removes the buttons. `/arena poll cancel` ends it with no result. A vote that counts gets no reply: the bars just move. Someone who cannot vote gets a private note saying why. `/arena poll votes` shows staff who voted for what, only to them. No pings. The code is in `src/arenaPolls.js`.
- **Queue status:** off. FACEIT's API does not return who is waiting in the hub queue (its queue, matchmaking and hub endpoints were all tried against the real hub), and the Queue voice channel is not the same thing. `ARENA_QUEUE_STATUS=true` posts a pinned message with who is in the Queue voice channel; with it off, a queue message posted earlier is deleted.

After a restart the bot finds its own pinned messages and reuses them.

### CF Rating

A permanent Arena rating per FACEIT account; it never resets with seasons. All numbers are settings (`ARENA_RATING_*`): start 1000, K 48 for the first 5 games (placement) and 32 after, decay grace 7 days, 5 a day, floor 1000, at most 100 per inactive stretch, Rank X from 1400 with 10 slots, loss protection at 1.30 and 1.15.

- **Per match:** `expected = 1 / (1 + 10^((opponents' average − team average) / 400))`, from the ratings before the match. A win is `round(K × (1 − expected))`, a loss `round(−K × expected × multiplier)`. Performance never increases a win.
- **Loss protection** (losing team only): the player's HLTV Rating 1.0 for the match ÷ their own team's average. 1.30 or more halves the loss, 1.15 or more makes it three quarters. The rating is worked out from FACEIT's match stats (kills, deaths, rounds and multi-kill rounds: `(kills per round / 0.679 + 0.7 × rounds survived per round / 0.317 + (1K + 4×2K + 9×3K + 16×4K + 25×5K) per round / 1.277) / 2.7`); FACEIT's API gives neither RWS nor its own match rating. A match without those numbers falls back to ADR, and `ARENA_RATING_PROTECTION_STAT=adr` uses ADR for everything. No stats, no protection. Matches saved before this get their stats read again in the background. A team that played short (a player on the roster with no line in FACEIT's stats) loses half for those who stayed; the one who left takes the full loss.
- **Placement:** the first 5 rated games. The player is Unranked (`Placing N/5`), hidden from the leaderboard, has no rank role and does not decay.
- **Ranks:** Spark, Ember, Blaze, Inferno (three divisions each, 50 points apart from 850 to 1350), Rank X (the top 10 ratings at 1400 or more; ties by wins, then games) and Rank X 👑 (first of those). 1400+ outside the top 10 is Inferno I. Banned and placement players never take a Rank X slot.
- **Rank roles:** one role per rank (not per division); a linked player holds exactly one. Roles with those names are reused, missing ones are made and remembered (`ARENA_RANK_ROLE_IDS` names them instead). Roles are updated after every match, decay run and staff change.
- **Rank-up posts** in Arena chat (`ARENA_CHAT_CHANNEL_ID`; empty = the channel named arena-chat, found by name, else 🤖┃arena-data) when a player moves up into a higher rank ("Name just reached Blaze."). Everyone one game moved up is in one message ("🔥 Rank ups from Arena 12", a line each). The first Rank X and the first Rank X 👑 ever get a bigger line. Drops and finishing placement are not posted, and nothing is posted for old matches.
- **Decay:** once a day at `ARENA_DECAY_TIME` (05:00, `ARENA_TIME_ZONE` America/Chicago). Each whole day past the 7-day grace costs 5, never below 1000, at most 100 per stretch; a rated game ends the stretch. Each day's decay is a row in the rating history.

Ratings are never edited in place: they are always the result of replaying every stored match, staff adjustment and day of decay in time order from 1000. A new result, the daily decay and a staff recalc all run the same replay, so the same data always gives the same ratings.

### Leaderboard, recap and commands

- **Season leaderboard:** a pinned message in 🤖┃arena-data (`ARENA_DATA_CHANNEL_ID`) with the FACEIT hub's current-season standings, each row with the player's CF rating and rank: `#1  Name  Rank X 👑 · 1452  (32–14)`. Top 25 (`ARENA_LEADERBOARD_SIZE`), placement and banned players hidden, edited after every match. Between seasons it shows the last season's final standings. It gives out no role: Rank X 👑 is the only "#1" role.
- **CF Rating leaderboard:** a second pinned message in 🤖┃arena-data with the top 20 CF ratings of all time (`ARENA_RATING_BOARD_SIZE`), with rank and all-time wins and losses. It does not reset with seasons. Placement and banned players are hidden.
- **Weekly recap:** Mondays at `ARENA_RECAP_TIME` (12:00) in 🤖┃arena-data, for the Monday-to-Sunday before, current Arena season only: most games, most wins, best win streak, top fragger (most kills), biggest rating gain and newly reached ranks. No post for a week without games.
- **`/arena stats [player] [season]`** (`player:` an @mention or a FACEIT name, default you): only you see the reply, with a **Post in channel** button under it that posts the card for everyone (once every 30 seconds per person; `share:true` posts it straight away). It shows the FACEIT name and linked Discord, CF rating with rank and division (or `Placing N/5`), peak and the change over the last 5 games, all-time record, the chosen season's record and leaderboard position, the last 5 games with rating changes (🛡️ marks loss-protected ones) and a decay notice.
- **Staff (`/arena rating …`, 🛠️ Staff and Arena Admin, `ARENA_RATING_STAFF_ROLE_IDS`):** `history player:` every rating change, paged; `adjust player: amount: reason:` adds or takes points (logged with who and why); `recalc` rebuilds every rating and posts a summary (players, lowest/median/highest, count per rank, top 10); `ban player:` hides a banned player from the leaderboard and Rank X while keeping their rating (`banned:false` undoes it; `ARENA_BANNED_FACEIT_IDS` does the same from config).

## Join To Create voice

Joining **➕ Join To Create** makes a new voice channel called "<name>'s channel" in the same category, owned by that person, and moves them into it. A settings panel is posted in the channel's chat with buttons for the owner (staff can use them too):

- **Rename** (Discord allows 2 renames per channel every 10 minutes) and **Limit** (max people, 0 = no limit).
- **Lock / Unlock**: locked means nobody new can join except people the owner **Invites**.
- **Hide / Show**: hidden takes it off the channel list for everyone except the people in it and invited people.
- **Invite** lets picked people in even when it's locked or hidden. **Kick** disconnects picked people and keeps them out until they're invited again.
- **Transfer** hands the channel to someone in it. **Claim** lets anyone in the channel take it over once the owner has left.

The channel is deleted as soon as the last person leaves (and every 2 minutes the bot clears any empty ones, e.g. after a restart). Someone who already owns a channel and joins Join To Create again is sent back to theirs. Rejoining within 10 seconds of making one disconnects them, to stop spam. Arena players in a live game are moved to their team channel instead.

The first time the bot starts with this on, it makes a **🔊 Voice** category with **➕ Join To Create** in it and remembers them. If staff delete them, they aren't made again; set `JOIN_TO_CREATE_CHANNEL_ID` to use a different channel. New channels copy the category's permissions, and anyone who can join one can talk in it (Speak and Use Voice Activity are allowed for `@everyone`, unless the category denies them for `@everyone`; a muted role's own deny still applies). `JOIN_TO_CREATE_ENABLED=false` turns it off.

To have it in another server too (e.g. the staff Discord), make a voice channel there, in the category where the personal channels should appear, and put its ID in `JOIN_TO_CREATE_EXTRA_CHANNEL_IDS` (comma-separated for more than one). The bot needs Manage Channels, Manage Roles and Move Members in that category. These work alongside the main channel, and someone can own one channel per server.

## Playoff map veto

Runs in the match room for playoff matches (Rules 3.4); staff enter the result into FACEIT by hand.

- **Before the match:** 60 minutes before the approved match time both team roles are pinged that the veto happens in their match room (`VETO_NOTICE_MINUTES`). The veto starts 20 minutes before match time (`VETO_START_MINUTES`). Both teams are pinged once more 5 minutes before the veto starts (`VETO_SOON_MINUTES`, 0 = off). If seeds, the map pool or the Grand Final advantage team are missing, staff are told at the 60-minute mark.
- **Order:** the higher seed chooses who acts first. BO3: ban, ban, pick, pick, ban, ban, decider. Grand Final: ban, ban, pick, pick, pick, pick; the map left over is awarded to the Upper Bracket winner (1-0, not played). Ban buttons are red, pick buttons green.
- **Sides:** after a team picks a map, the other team chooses the side it starts on (CT or T). A decider map is a knife round.
- **Clock:** every turn (who acts first, ban, pick, side) has 2 minutes (`VETO_TURN_SECONDS`). The team whose turn it is gets pinged each turn; the ping starts with the last ban or pick ("Alpha banned Nuke."). When the next ping goes out, the old one is cut down to that line, so the match room keeps a list of the bans and picks and only the newest message pings anyone; a staff undo deletes the line of the step it takes back, and a reset clears them, and the last ban of the veto is posted on its own before the result. When the time runs out the team is pinged again and staff are pinged in the veto staff channel; nothing is chosen for the team.
- **Staff choosing for a team:** when staff click a team button (a ban, pick, side...), the bot asks "Make this choice for <team>?" and then makes it for the team whose turn it is. The staff member is named on the veto message ("Chosen by staff") and in the audit log.
- **Who chooses:** anyone with a team's role can make that team's choices. `VETO_CAPTAIN_ONLY=true` limits it to the team's mapped captain; a veto keeps the setting it started with.
- **Stand-in captain** (only with `VETO_CAPTAIN_ONLY=true`): `/cf veto action:standin user:@player` in the match room lets a player with that team's role act as captain for this match only (run it again to remove them; without `user:` it lists them). The team mapping is not changed.
- **Result:** when the veto finishes, the result (maps, sides) is posted in the staff channel and in the match room pinging both teams. Teams don't ban servers. Main stream crews get the maps in the match stats (prep) channel, not on the Schedule post. The caster prep pack shows the sides and knife round.
- **Staff:** the veto message has **Staff: Pause / Resume**, **Staff: Undo last step** and **Staff: Reset** buttons (reset asks first; Undo stays on a finished veto). `/cf veto action:` has `start` (also resumes a paused veto), `pause`, `resume`, `undo`, `reset`, `standin`, `inspect`, `cancel`, `seeds` and `maps` (`/cf veto action:maps maps:Dust2 Mirage Nuke Ancient Inferno Anubis Cache` sets the seven-map pool for every veto and replaces `VETO_MAP_POOL`; without `maps:` it shows the pool). While paused the clock is stopped and nobody can choose; on resume the team gets the full time again.
- **Website:** with `VETO_WEBSITE_ENDPOINT` set, every change to a veto (start, each ban, pick, side and server ban, pause, resume, a timed-out turn, undo, reset, cancel, the result) is sent to the website as it happens (src/vetoPublisher.js). If the site is down, the veto in Discord carries on and the bot sends the newest state again once a minute until the site takes it. At startup it sends every veto it has, so the site catches up on anything it missed. A veto nobody finished (still in progress 12 hours after both its last change and its match time) is canceled by the bot, so the site stops showing it as live; staff can still reset it. Empty = not sent. See "Veto website contract" below.

`node tools/veto-sim.js` opens a local page (http://localhost:3210) that runs the bot's real veto code (src/veto.js) against a pretend Discord: a match room and the veto staff channel with every message, edit, delete and ping the bot would make, buttons you click as either team's captain or player, staff, or someone on neither team, `/cf veto` and `/crossfire veto`, and a clock you move forward to see the reminders and the automatic start. It has its own data file in a temp folder, so the bot's data is never touched. Restart it after changing the veto code.

### Veto website contract

Each veto change is one request:

```
POST {VETO_WEBSITE_ENDPOINT}            e.g. https://www.crossfire.to/api/vetoes
Authorization: Bearer {VETO_WEBSITE_API_KEY, or CROSSFIREBOT_API_KEY}
Content-Type: application/json
Idempotency-Key: veto-{match_id}-{veto_version}
```

The body is always the whole veto as it stands (not just the last step), so the site only ever has to keep the latest one:

```json
{
  "version": 1,
  "source": "crossfirebot",
  "type": "veto",
  "match_id": "1-0000...",
  "veto_version": 14,
  "status": "complete",
  "paused": false,
  "match": {
    "faceit_match_id": "1-0000...",
    "faceit_url": "https://www.faceit.com/en/cs2/room/1-0000...",
    "round": "Upper Bracket Semifinal",
    "team_a": "Alpha",
    "team_b": "Bravo",
    "scheduled_at": "2026-12-05T20:00:00.000Z"
  },
  "format": "bo3",
  "best_of": 3,
  "seeds": { "team_a": 1, "team_b": 4 },
  "higher_seed": "team_a",
  "advantage_team": null,
  "map_pool": ["Ancient", "Anubis", "Dust2", "Inferno", "Mirage", "Nuke", "Train"],
  "first_action_team": "team_a",
  "current_turn": null,
  "steps": [
    { "number": 1, "team": "team_a", "team_name": "Alpha", "action": "ban", "map": "Ancient", "side_chosen_by": null, "side_chosen": null },
    { "number": 2, "team": "team_b", "team_name": "Bravo", "action": "ban", "map": "Anubis", "side_chosen_by": null, "side_chosen": null },
    { "number": 3, "team": "team_a", "team_name": "Alpha", "action": "pick", "map": "Mirage", "side_chosen_by": "team_b", "side_chosen": "CT" },
    { "number": 4, "team": "team_b", "team_name": "Bravo", "action": "pick", "map": "Nuke", "side_chosen_by": "team_a", "side_chosen": "T" },
    { "number": 5, "team": "team_a", "team_name": "Alpha", "action": "ban", "map": "Dust2", "side_chosen_by": null, "side_chosen": null },
    { "number": 6, "team": "team_b", "team_name": "Bravo", "action": "ban", "map": "Train", "side_chosen_by": null, "side_chosen": null }
  ],
  "server_bans": [],
  "server": null,
  "result": {
    "maps": [
      { "order": 1, "map": "Mirage", "picked_by": "team_a", "decider": false, "starting_sides": { "team_b": "CT", "team_a": "T" } },
      { "order": 2, "map": "Nuke", "picked_by": "team_b", "decider": false, "starting_sides": { "team_a": "T", "team_b": "CT" } },
      { "order": 3, "map": "Inferno", "picked_by": null, "decider": true, "starting_sides": null }
    ],
    "awarded_map": null,
    "starting_score": "0-0"
  },
  "started_at": "2026-12-05T19:40:00.000Z",
  "completed_at": "2026-12-05T19:52:31.000Z",
  "sent_at": "2026-12-05T19:52:31.500Z"
}
```

- **Keep one veto per `match_id`, and only take a payload whose `veto_version` is higher than the one you have.** Each veto's updates are sent in order, but the catch-up at startup and the retries can send one the site already has.
- `status`: `in_progress` (live), `complete`, `reset` (staff threw it away; a new veto for the same match follows straight away, with `steps` empty again) or `canceled` (no veto for this match: hide it; also sent for a veto left unfinished 12 hours after its match). A veto is only sent once it has started. An undo can take a `complete` veto back to `in_progress`.
- `current_turn` is set while `in_progress`: `{ team, team_name, action, map, deadline_at, timed_out }`. `action` is `first` (the higher seed chooses who acts first), `ban`, `pick`, `side` (choose a starting side on `map`) or `server` (ban a server location). `deadline_at` is when the turn's time runs out (null while paused). `timed_out` means the time ran out and staff are deciding.
- `steps` are the map bans and picks so far, in order. A pick gets `side_chosen_by` and `side_chosen` (the side that team starts on, `CT` or `T`) once it is chosen.
- `result` is only set once `complete`: the maps in play order. A decider has no starting sides (knife round). Grand Final (`format: bo5_advantage`, `best_of: 5`): four picked maps, `awarded_map` is the left-over map given to `advantage_team` and not played, and `starting_score` is like `"1-0 Alpha"`.
- `team` fields are `team_a` or `team_b` (the order of `match.team_a` / `match.team_b`); `team_name` is there too so the site doesn't need to look it up.
- Vetoes that never started are not sent. Nothing about Discord users is sent.
- Reply `2xx`. `5xx`, `429` and timeouts are tried again (`WEBSITE_MAX_ATTEMPTS`, then once a minute); any other `4xx` is logged and not tried again (the next change to the veto is sent as usual).

## Playoff bracket picks (`/picks`)

The brackets and their scores live on the website (`/picks`, `/picks/leaderboard`). The bot stores no picks; it reads the site's public API (`GET /api/picks/<PICKS_EVENT_ID>` and `/all`, no key) and posts in the Picks channel (`PICKS_CHANNEL_ID`, default `1571928258319097958`):

- **`/picks`** (anyone, only they see the reply): the link, the lock time in ET and how many brackets are in. After the lock: the leaderboard link and the top 3.
- **Lock reminders** 24 hours, 3 hours and 30 minutes before the lock, with the current count. The lock time is read from the site at startup, every 10 minutes and again before each post, so it follows the site if the lock moves. A reminder the bot was down for is skipped (grace: 60, 30 and 10 minutes).
- **"Picks are locked"** once, when the site reports the lock, with the final count.
- **Info and leaderboard**: two plain messages kept in the channel and pinned (the bot needs Manage Messages). The info message explains the picks and has the full scoring table. The leaderboard message has the top 10 in the site's order (each name opens that bracket), ▲n / ▼n for names that moved since the last update, and the link to view every bracket. After the lock the bot checks the leaderboard after every finished playoff game: it asks FACEIT every 2 minutes how many playoff games are finished, and when that goes up it checks the site every minute until the new result is scored there (20 minutes at most), then edits the leaderboard. A check every 30 minutes is kept as a safety net; if FACEIT can't be read the site is checked every 10 minutes. Nothing here pings anyone. If either message is deleted, or the channel changes, it is posted again. When first place changes hands the bot adds a one-line note (no ping). When the champion is crowned (the grand final is played) it posts "🏆 <team> are your <season> champions" with how many brackets called it, then the final top 10 with each person's champion pick and a count of champion picks per team.

What was already posted is kept in the bot's data file, so a restart doesn't post anything twice. The bracket counts as over only when the champion is crowned, so the champion pick's points are in: no bracket may have a pick still waiting on a match, and a full bracket whose champion is still in must have every pick decided (its grand final pick only settles when the final is played). The site counts a pick on an eliminated team as decided early, so one bracket being fully decided means nothing by itself. If nobody picked the winner, FACEIT's count of finished playoff games must reach the number of matches. A full bracket's pick count is the number of matches; set `PICKS_TOTAL_MATCHES` to use a fixed number instead. On start, if a final post was saved but the site still has picks open, the bot carries on updating the leaderboard. `PICKS_ENABLED=false` turns the scheduled posts off.

## Important FACEIT Note

The documented FACEIT Data API exposes public read operations; no documented schedule-write or veto-write operation was verified for this bot. Keep `FACEIT_SCHEDULE_ENDPOINT` unset. Discord scheduling and vetoes are stored locally, and staff must enter them into FACEIT manually.
