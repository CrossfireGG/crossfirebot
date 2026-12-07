// Team registration in Discord (the rules, sheet rows and texts are in registration.js):
//   the panel      a message in the register channel (staff post it once a season with
//                  `/cf registration`); its "Register Your Team" button opens the form.
//   the form       private to the captain, saved as they go (they can close it and come back):
//                  team details (with the logo upload) pop up first, then one form per player,
//                  then the emails and the two agreements. Submitting puts the team on the waitlist.
//   the review     a card per sign-up in the review channel: Accept (DMs the captain the payment
//                  link), Decline (with a reason), Mark paid (adds the team to the season's Roster
//                  Tracking tab and gives the captain the Team Captain role), Move back to waitlist.
// Each season has three tabs on the registration spreadsheet, made when registration opens: every
// sign-up for staff (with a timestamped REGISTRATION LOG), the public list, and the season's Roster
// Tracking. Every change is written to the first two.

import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  CheckboxGroupBuilder,
  EmbedBuilder,
  FileUploadBuilder,
  LabelBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';

import { faceitNicknameFromUrl, playerFromFaceit, validateNewPlayer } from './rosterChange.js';
import { countryFromText } from './countries.js';
import { formatLongDate } from './season.js';
import { normalizeHandle } from './socialInfo.js';
import { findOrCreateRole } from './sheetRoles.js';
import { readPng, writePng } from './pngImage.js';
import {
  ACTIVE_STATUSES,
  STATUS_INFO,
  STATUS_MOVES,
  agreementOptions,
  birthDateText,
  buildRegistration,
  captainMessage,
  captainStatusText,
  conflictLines,
  parseDiscordName,
  playersNotJoined,
  captainMention,
  draftMissing,
  draftProblems,
  emptyDraft,
  testDraftAnswers,
  parsePlayerAnswers,
  playerQuestionsText,
  LOGO_RULE,
  logoFileName,
  logoFolder,
  SHEET_LOOK,
  rosterBlock,
  ROSTER_HISTORY_COLUMN,
  gidFromUrl,
  logoImageProblems,
  logoProblem,
  discordTime,
  panelCard,
  parseBirthDate,
  paymentNote,
  planRegistrationSettings,
  playerConflicts,
  playersMissingFromFaceitTeam,
  registrationActions,
  registrationCard,
  registrationConflict,
  registrationCounts,
  registrationLinks,
  publicRegistrationBlocks,
  registrationBlock,
  registrationLogLine,
  registrationSheetName,
  registrationState,
  rosterTeamFromRegistration,
  seasonTabNames,
  settingsChanges,
  settingsLines,
  spreadsheetIdFromUrl,
  setupFormValues,
  setupOptionsFromForm,
  slotLabel,
  SLOT_LABELS,
  teamDetailsDone,
  validateEmail,
  validateTeam,
  vrsLabel,
  wizardView
} from './registration.js';
import {
  appendAuditLog,
  createRegistrationRecord,
  deleteRegistrationSeason,
  getRegistration,
  getRegistrationDraft,
  getRegistrationSettings,
  listRegistrations,
  saveRegistrationSettings,
  updateRegistration,
  updateRegistrationDraft
} from './store.js';

const noPings = { parse: [] };

// The test logo for 🧪 Fill with test answers: an orange ring on a transparent 500 × 500 PNG.
function testLogo() {
  return writePng(500, 500, (x, y) => {
    const distance = Math.hypot(x - 249.5, y - 249.5);
    return distance > 150 && distance < 220 ? [242, 140, 40, 255] : [0, 0, 0, 0];
  });
}

export function createRegistration({ client, config, faceit = null, scheduleSheet, isStaff = () => false, now = () => Date.now() }) {
  const nowIso = () => new Date(now()).toISOString();
  const row = (...components) => new ActionRowBuilder().addComponents(...components);
  const button = (id, label, style = ButtonStyle.Secondary, { disabled = false, emoji = null } = {}) => {
    const built = new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style).setDisabled(disabled);
    if (emoji) built.setEmoji(emoji);
    return built;
  };
  const textInput = (id, label, { value = '', placeholder = '', required = true, max = 100, description = null, style = TextInputStyle.Short } = {}) => {
    const input = new TextInputBuilder().setCustomId(id).setStyle(style).setRequired(required).setMaxLength(max);
    if (placeholder) input.setPlaceholder(placeholder.slice(0, 100));
    if (value) input.setValue(String(value).slice(0, max));
    const labelled = new LabelBuilder().setLabel(label.slice(0, 45)).setTextInputComponent(input);
    if (description) labelled.setDescription(description.slice(0, 100));
    return labelled;
  };
  const fieldText = (interaction, id) => {
    try {
      return String(interaction.fields.getTextInputValue(id) ?? '').trim();
    } catch {
      return '';
    }
  };
  // An optional box answered "N/A", "none" or "-" is empty.
  const optionalText = (text) => (/^(n\/?a|none|no|nope|-+|\.|x)$/i.test(text) ? '' : text);

  async function respond(interaction, payload) {
    if (interaction.deferred || interaction.replied) return interaction.editReply(payload);
    if (interaction.isMessageComponent?.()) return interaction.update(payload);
    return interaction.reply({ ...payload, ephemeral: true });
  }

  // Tells the team by DM: the captain, or whoever submitted the form when the captain isn't in the
  // server yet or has DMs closed. Returns the ID that was told, or null.
  async function tellCaptain(registration, content) {
    for (const id of [...new Set([registration.captainId, registration.registrantId].filter(Boolean))]) {
      if (await dm(id, content)) return id;
    }
    return null;
  }
  const toldText = (registration, id) => `<@${id}>${id === registration.captainId ? '' : ' (who submitted the form)'}`;

  async function dm(userId, content) {
    if (!userId || !content) return false;
    try {
      const user = await client.users.fetch(userId);
      await user.send({ content, allowedMentions: noPings });
      return true;
    } catch {
      return false;
    }
  }

  async function fetchMessage(channelId, messageId) {
    if (!channelId || !messageId) return null;
    const channel = await client.channels.fetch(channelId).catch(() => null);
    return channel?.messages ? channel.messages.fetch(messageId).catch(() => null) : null;
  }

  // --- The panel ------------------------------------------------------------------------------

  // The panel for the season's registrations (its "Teams paid" count and list of registered teams).
  function panelPayload(settings, registrations) {
    const card = panelCard(settings, registrationCounts(registrations, settings.season), now(), registrations);
    const embed = new EmbedBuilder().setTitle(card.title).setDescription(card.description).setColor(card.color).setFooter({ text: card.footer });
    if (card.fields.length) embed.addFields(card.fields);
    return {
      embeds: [embed],
      components: [row(button('reg_start', card.buttonLabel, ButtonStyle.Primary, { disabled: !card.open }), ...linkButtons(settings, { panel: true }))],
      allowedMentions: noPings
    };
  }

  // What the panel shows: 'upcoming' (button off until the opening time), 'open' or 'closed'.
  const panelState = (settings) => {
    const state = registrationState(settings, now());
    return state.open ? 'open' : state.upcoming ? 'upcoming' : 'closed';
  };
  let shownState = null; // what the panel showed when the bot last posted or edited it
  let openTimer = null;
  let clock = null;

  // Turns the button on right at the opening time (the once-a-minute check is the backup).
  function armOpenTimer(settings) {
    clearTimeout(openTimer);
    openTimer = null;
    const wait = Date.parse(settings?.opensAt || '') - now();
    if (!settings?.open || !(wait > 0) || wait > 2 ** 31 - 1) return;
    openTimer = setTimeout(() => {
      openTimer = null;
      refreshPanel().catch((error) => console.error('[Registration] Opening the panel failed:', error?.message || error));
    }, wait + 250);
    openTimer.unref?.();
  }

  // --- The roster tab -------------------------------------------------------------------------------
  // Roster changes, captain checks, duplicate checks and the Arena's Steam lookup all read the tab in
  // config.rosterSpreadsheetId / config.rosterSheetName. ROSTER_SPREADSHEET_ID / ROSTER_SHEET_NAME
  // set it until a season starts; at the season's start time (setup step 1) the bot switches it to
  // that season's Roster Tracking tab and keeps that (settings.rosterTab), so a restart doesn't undo it.
  const envRosterTab = { spreadsheetId: config.rosterSpreadsheetId, sheetName: config.rosterSheetName };
  function useRosterTab(tab) {
    config.rosterSpreadsheetId = tab?.spreadsheetId || envRosterTab.spreadsheetId;
    config.rosterSheetName = tab?.sheetName || envRosterTab.sheetName;
  }
  const rosterTabName = () => `"${config.rosterSheetName}"`;

  // Once the season's start time has passed: roster changes move to its Roster Tracking tab, and
  // staff are told in the review channel. Only with the sheet script connected (it made the tab).
  async function switchRosterAtSeasonStart(settings) {
    const startsAt = Date.parse(settings.seasonStartsAt || '');
    if (!settings.season || !Number.isFinite(startsAt) || now() < startsAt) return;
    if (settings.rosterTab?.season === settings.season || scheduleSheet.mode !== 'apps-script') return;
    const target = seasonSheet(settings.season, settings);
    // Staff's own sheet: the roster changes tab they linked (found by its gid; roster changes use its
    // name), or nothing to switch to.
    let ownName = null;
    if (target.ownTab) {
      if (target.rosterGid === null) return;
      const ready = await queued(async () => scheduleSheet.setupRosterTab({ spreadsheetId: target.rosterSpreadsheetId, sheetGid: target.rosterGid, column: ROSTER_HISTORY_COLUMN, look: SHEET_LOOK }));
      if (!ready.ok || !ready.sheetName) {
        console.error(`[Registration] Roster changes tab for ${settings.season} not ready: ${ready.error || 'no tab name'}`);
        return;
      }
      ownName = ready.sheetName;
    }
    const before = rosterTabName();
    const tab = ownName
      ? { spreadsheetId: target.rosterSpreadsheetId, sheetName: ownName, season: settings.season, since: nowIso() }
      : { spreadsheetId: target.spreadsheetId, sheetName: target.tabs.roster, season: settings.season, since: nowIso() };
    await saveRegistrationSettings({ rosterTab: tab });
    useRosterTab(tab);
    await appendAuditLog({ type: 'roster_tab_switched', season: settings.season, spreadsheetId: tab.spreadsheetId, sheetName: tab.sheetName }).catch(() => null);
    const review = settings.reviewChannelId ? await client.channels.fetch(settings.reviewChannelId).catch(() => null) : null;
    await review?.send?.({ content: `📋 **${settings.season}** has started. Roster changes now use the "${tab.sheetName}" tab (before: ${before}).`, allowedMentions: noPings }).catch(() => null);
  }

  // Once a minute: the roster tab switches at the season's start, and the panel turns on at the
  // opening time and off after the closing time.
  async function tick() {
    const settings = await getRegistrationSettings();
    await switchRosterAtSeasonStart(settings).catch((error) => console.error('[Registration] Switching the roster tab failed:', error?.message || error));
    if (!settings.season || !settings.panelMessageId) return;
    if (panelState(settings) !== shownState) await refreshPanel(settings);
    armOpenTimer(settings);
  }

  function start() {
    if (clock) return;
    // The roster tab a season switched to stays after a restart.
    getRegistrationSettings().then((settings) => useRosterTab(settings.rosterTab)).catch(() => null);
    tick().catch((error) => console.error('[Registration] Panel check failed:', error?.message || error));
    clock = setInterval(() => tick().catch((error) => console.error('[Registration] Panel check failed:', error?.message || error)), 60_000);
    clock.unref?.();
  }

  // Rules and VRS standings as link buttons: always clickable, on the message and the form.
  function linkButtons(settings, options = {}) {
    return registrationLinks(settings, options).map((link) => new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(link.label).setURL(link.url));
  }

  // Keeps the panel's "Teams paid" count and its open/closed state current.
  async function refreshPanel(settings = null) {
    const current = settings || await getRegistrationSettings();
    const message = await fetchMessage(current.panelChannelId, current.panelMessageId);
    if (!message) return;
    const showing = panelState(current);
    await message.edit(panelPayload(current, await listRegistrations({ season: current.season })))
      .then(() => { shownState = showing; })
      .catch((error) => console.error('[Registration] Panel update failed:', error?.message || error));
  }

  // --- The captain's form -----------------------------------------------------------------------

  function wizardPayload(draft, settings, notice = null) {
    const view = wizardView(draft, settings);
    const embed = new EmbedBuilder().setTitle(view.title).setDescription(view.description).setColor(view.complete ? 0x2ecc71 : 0x5865f2);
    const components = [row(new StringSelectMenuBuilder().setCustomId('reg_slot').setPlaceholder('Add or edit a player…').addOptions(view.slotOptions))];
    if (view.removeOptions.length) {
      components.push(row(new StringSelectMenuBuilder().setCustomId('reg_remove').setPlaceholder('Remove a player…').addOptions(view.removeOptions)));
    }
    components.push(row(
      button('reg_team', view.teamDone ? 'Edit team details' : 'Team details', view.teamDone ? ButtonStyle.Secondary : ButtonStyle.Primary),
      button('reg_review', 'Review & submit', ButtonStyle.Success, { disabled: !view.startersIn }),
      button('reg_discard', 'Discard', ButtonStyle.Danger),
      ...linkButtons(settings)
    ));
    // Copy the player questions to send to the team, then paste each player's reply back in.
    components.push(row(
      button('reg_questions', 'Questions for players', ButtonStyle.Secondary, { emoji: '📋' }),
      button('reg_paste', 'Paste player answers', ButtonStyle.Secondary, { emoji: '📥' }),
      ...(draft.tester ? [button('reg_testfill', 'Fill with test answers', ButtonStyle.Secondary, { emoji: '🧪' })] : [])
    ));
    return { content: notice ? String(notice).slice(0, 2000) : '', embeds: [embed], components, allowedMentions: noPings };
  }

  function saveDraft(userId, change) {
    return updateRegistrationDraft(userId, (draft) => (draft ? change(draft) : null));
  }

  // The settings and this person's saved form, or null (after telling them) when it's gone.
  async function formContext(interaction) {
    const settings = await getRegistrationSettings();
    const draft = await getRegistrationDraft(interaction.user.id);
    if (!settings.season || !draft || draft.season !== settings.season) {
      await respond(interaction, { content: 'This form is out of date. Click **Register Your Team** in the register channel to start again.', embeds: [], components: [] });
      return null;
    }
    return { settings, draft };
  }

  function statusPayload(registration, settings) {
    const components = STATUS_MOVES.withdraw.from.includes(registration.status)
      ? [row(button(`reg_withdraw:${registration.id}`, 'Withdraw registration', ButtonStyle.Danger))]
      : [];
    return { content: captainStatusText(registration, settings), embeds: [], components, allowedMentions: noPings };
  }

  async function startSignUp(interaction) {
    const settings = await getRegistrationSettings();
    if (settings.season) {
      const mine = (await listRegistrations({ season: settings.season }))
        .filter((entry) => ACTIVE_STATUSES.includes(entry.status) && [entry.captainId, entry.registrantId].includes(interaction.user.id))
        .sort((a, b) => b.number - a.number)[0];
      if (mine) {
        await interaction.reply({ ...statusPayload(mine, settings), ephemeral: true });
        return;
      }
    }
    const state = registrationState(settings, now());
    if (!state.open) {
      await interaction.reply({ content: state.reason, ephemeral: true });
      return;
    }
    let draft = await getRegistrationDraft(interaction.user.id);
    if (!draft || draft.season !== settings.season) draft = await updateRegistrationDraft(interaction.user.id, () => emptyDraft(settings.season, interaction.user.id));
    // Staff get the 🧪 Fill with test answers button, so they can try the whole sign-up live.
    const tester = isStaff(interaction.member);
    if (Boolean(draft.tester) !== tester) draft = await saveDraft(interaction.user.id, (current) => ({ ...current, tester }));
    // A new sign-up goes straight to the team form (staff: the form, for the test button); one
    // already started shows where it's at.
    if (!teamDetailsDone(draft.team || {}) && !tester) {
      const title = `${settings.season} Registration`;
      await interaction.showModal(teamModal(draft.team || {}, 'reg_team_new', title.length <= 45 ? title : 'Team registration', settings));
      return;
    }
    await interaction.reply({ ...wizardPayload(draft, settings), ephemeral: true });
  }

  async function showTeamModal(interaction) {
    const context = await formContext(interaction);
    if (!context) return;
    await interaction.showModal(teamModal(context.draft.team || {}, 'reg_team_submit', 'Team details', context.settings));
  }

  // reg_team_new: opened from the Register button (the answer is a new private message);
  // reg_team_submit: from the captain's form (the answer replaces it).
  function teamModal(team, customId, title = 'Team details', settings = {}) {
    const needLogo = !team.logo && !team.logoError;
    const upload = new FileUploadBuilder().setCustomId('logo').setRequired(needLogo).setMinValues(needLogo ? 1 : 0).setMaxValues(1);
    const logo = new LabelBuilder()
      .setLabel('Team logo')
      .setDescription(team.logo ? `Already uploaded. To replace it: ${LOGO_RULE}.` : `${LOGO_RULE}.`)
      .setFileUploadComponent(upload);
    return new ModalBuilder().setCustomId(customId).setTitle(title).addLabelComponents(
      textInput('teamName', 'Team name', { value: team.name, max: 60 }),
      textInput('teamFaceit', 'Team FACEIT link', { value: team.faceitUrl, placeholder: 'https://www.faceit.com/en/teams/…', max: 200, description: "Your team's page on FACEIT." }),
      textInput('teamTwitter', 'Team Twitter / X (optional)', { value: team.twitter, placeholder: '@handle or link', required: false }),
      textInput('vrs', vrsLabel(settings), { value: team.vrs, placeholder: 'N/A', description: settings.vrsDate ? `Your team's name in the VRS standings on ${formatLongDate(settings.vrsDate)}, or N/A if not ranked then.` : "Your team's name in the VRS standings (see the VRS standings button), or N/A if not ranked." }),
      logo
    );
  }

  // Checks the logo (a PNG, at least 500 × 500, transparent background), then saves it in Drive through the
  // sheet script: { ok, id, url } | { ok: false, problems: [what to fix] } | { ok: false, error }.
  async function saveLogo(file, season, teamName) {
    try {
      const response = await fetch(file.url);
      if (!response.ok) return { ok: false, error: `couldn't download it (HTTP ${response.status})` };
      const bytes = Buffer.from(await response.arrayBuffer());
      const problems = logoImageProblems(readPng(bytes));
      if (problems.length) return { ok: false, problems };
      return await saveLogoBytes(bytes, season, teamName);
    } catch (error) {
      return { ok: false, error: error?.message || String(error) };
    }
  }

  function saveLogoBytes(bytes, season, teamName) {
    return scheduleSheet.saveRegistrationLogo({
      fileName: logoFileName(season, teamName),
      mimeType: 'image/png',
      base64: bytes.toString('base64'),
      ...logoFolder(config.registrationLogoFolder)
    });
  }

  // 🧪 Fill with test answers (staff only): the team, a logo and 5 starters filled in at once, so
  // staff can press Review & submit and try the rest live (the sheet, the review card, Accept, Mark
  // paid). The logo is a plain 500 × 500 PNG saved in the logo folder like any team's.
  async function testFill(interaction) {
    if (!isStaff(interaction.member)) {
      await interaction.reply({ content: 'Only staff can fill the form with test answers.', ephemeral: true });
      return;
    }
    await interaction.deferUpdate();
    const context = await formContext(interaction);
    if (!context) return;
    const { settings } = context;
    const answers = testDraftAnswers();
    const team = { ...answers.team };
    const notes = [`🧪 Filled in **${team.name}** with 5 test players (no Discord accounts, so nobody gets roles but you as captain).`];
    try {
      const saved = await saveLogoBytes(testLogo(), settings.season, team.name);
      if (saved.ok && saved.url) {
        Object.assign(team, { logo: saved.url, logoId: saved.id || null, logoError: false });
        notes.push(`🖼️ Test logo saved in the logo folder: ${saved.url}`);
      } else {
        team.logoError = true;
        notes.push(`⚠️ Couldn't save the test logo (${saved.error || 'unknown error'}). Real captains would see this too: check the logo folder and the sheet script.`);
      }
    } catch (error) {
      team.logoError = true;
      notes.push(`⚠️ Couldn't save the test logo (${error?.message || error}).`);
    }
    notes.push('Next: **Review & submit**, tick both boxes and submit. Then try Accept and Mark paid on the review card. Decline or withdraw it (or Delete season) to test again.');
    const draft = await saveDraft(interaction.user.id, (current) => ({ ...current, ...answers, team, pending: null }));
    await interaction.editReply(wizardPayload(draft, settings, notes.join('\n')));
  }

  async function teamSubmitted(interaction) {
    if (interaction.customId === 'reg_team_new') await interaction.deferReply({ ephemeral: true });
    else await interaction.deferUpdate();
    const context = await formContext(interaction);
    if (!context) return;
    const { settings } = context;
    const checked = validateTeam({
      name: fieldText(interaction, 'teamName'),
      faceit: fieldText(interaction, 'teamFaceit'),
      twitter: fieldText(interaction, 'teamTwitter'),
      vrs: fieldText(interaction, 'vrs')
    });
    const notes = checked.errors.map((error) => `⚠️ ${error}`);
    const team = { ...(context.draft.team || {}), ...checked.team, faceitName: null };
    // The team's name on FACEIT (shown to staff); a link to a team that doesn't exist is caught now.
    if (checked.team.faceitTeamId && faceit) {
      try {
        team.faceitName = (await faceit.getTeam(checked.team.faceitTeamId))?.name || null;
      } catch (error) {
        if (/^FACEIT 404:/.test(String(error?.message || ''))) {
          team.faceitTeamId = null;
          notes.push("⚠️ There's no FACEIT team at that link. Check it (open it in a browser to be sure).");
        }
      }
    }
    let file = null;
    try {
      file = interaction.fields.getUploadedFiles('logo')?.first() || null;
    } catch {
      file = null;
    }
    if (file) {
      // Not a PNG, too big, the wrong size or not transparent: what to fix, and the logo isn't saved.
      const refused = (problems) => notes.push(...problems.map((problem) => `⚠️ ${problem}`), team.logo ? 'Your earlier logo is kept.' : 'Fix the logo and upload it again in **Team details**.');
      const problem = logoProblem(file);
      if (problem) {
        refused([problem]);
      } else {
        const saved = await saveLogo(file, settings.season, team.name);
        if (saved.ok && saved.url) {
          Object.assign(team, { logo: saved.url, logoId: saved.id || null, logoError: false });
          notes.push('🖼️ Logo saved.');
        } else if (saved.problems) {
          refused(saved.problems);
        } else {
          console.error(`[Registration] Logo for ${interaction.user.id} not saved: ${saved.error}`);
          if (!team.logo) team.logoError = true;
          notes.push(`⚠️ Couldn't save the logo (${saved.error || 'unknown error'}). ${team.logo ? 'Your earlier logo is kept.' : 'You can still submit and staff will ask you for it, or try again later.'}`);
        }
      }
    }
    const draft = await saveDraft(interaction.user.id, (current) => ({ ...current, team }));
    await interaction.editReply(wizardPayload(draft, settings, notes.length ? notes.join('\n') : '✅ Team details saved.'));
  }

  // A player's two forms show what was typed last (a pending, unfinished entry), else the saved player.
  function playerValues(draft, index) {
    if (draft.pending?.index === index) return draft.pending;
    const player = draft.players?.[index];
    return player
      ? {
          fullName: player.fullName,
          alias: player.alias,
          nationality: player.nationality,
          dobInput: birthDateText(player.dob),
          pickedId: player.discordId,
          pickedName: player.discord || null,
          hltvInput: player.hltv,
          faceitInput: player.faceit,
          steamIdInput: player.steamId,
          twitterInput: normalizeHandle(player.twitter) || player.twitter
        }
      : {};
  }

  // Page 1 of a player: who they are. (A form holds five questions, so a player is two forms.)
  async function showPlayerModal(interaction, index) {
    if (!slotLabel(index)) return;
    const context = await formContext(interaction);
    if (!context) return;
    const values = playerValues(context.draft, index);
    await interaction.showModal(new ModalBuilder()
      .setCustomId(`reg_player:${index}`)
      .setTitle(`${slotLabel(index)} · page 1 of 2`.slice(0, 45))
      .addLabelComponents(
        textInput('fullName', 'Full name', { value: values.fullName, placeholder: 'First and last name', max: 80, description: 'Only staff see it.' }),
        textInput('alias', 'Alias / IGN', { value: values.alias, placeholder: 'Their in-game name', max: 64 }),
        textInput('nationality', 'Nationality', { value: values.nationalityInput ?? values.nationality, placeholder: 'e.g. United States', max: 60, description: 'Full country name. "USA" or "American" is saved as United States.' }),
        textInput('dob', 'Date of birth', { value: values.dobInput, placeholder: 'MM/DD/YYYY, e.g. 03/14/2007', max: 30, description: 'Only staff see it.' })
      ));
  }

  // Buttons under a message about one player: on to page 2, or back to fix a page.
  const pageButtons = (index, { next = false, pageTwo = false } = {}) => row(...[
    next ? button(`reg_p2:${index}`, 'Next: page 2', ButtonStyle.Primary) : null,
    button(`reg_edit:${index}`, next ? 'Back to page 1' : 'Fix page 1', next ? ButtonStyle.Secondary : ButtonStyle.Primary),
    pageTwo ? button(`reg_p2:${index}`, 'Fix page 2', ButtonStyle.Primary) : null,
    button('reg_back', 'Back to the form')
  ].filter(Boolean));

  const fixMessage = (index, lines, buttons) => ({
    content: [`**${slotLabel(index)}**: some details need fixing.`, ...lines.map((line) => (/^[•*]/.test(line) ? line : `• ${line}`)), '', 'Your answers are kept.'].join('\n').slice(0, 2000),
    embeds: [],
    components: [buttons],
    allowedMentions: noPings
  });

  // Page 1's answers ({ fullName, alias, nationality, dob }) on top of `pending` -> { pending, problems }.
  function checkPageOne(pending, answers) {
    Object.assign(pending, {
      fullName: String(answers.fullName || '').trim().replace(/\s+/g, ' '),
      alias: String(answers.alias || '').trim(),
      nationalityInput: String(answers.nationality || '').trim(),
      dobInput: String(answers.dob || '').trim(),
      pageOne: false
    });
    const country = validateNewPlayer({ nationality: pending.nationalityInput }).errors.filter((error) => error.startsWith('Nationality'));
    const birth = parseBirthDate(pending.dobInput, now());
    const problems = [
      pending.fullName ? null : 'Full name is missing.',
      pending.alias ? null : 'Alias / IGN is missing.',
      ...country,
      birth.ok ? null : birth.error
    ].filter(Boolean);
    if (!problems.length) Object.assign(pending, { nationality: countryFromText(pending.nationalityInput), nationalityInput: countryFromText(pending.nationalityInput), dob: birth.iso, pageOne: true });
    return { pending, problems };
  }

  async function playerSubmitted(interaction, index) {
    await interaction.deferUpdate();
    if (!slotLabel(index)) return;
    const context = await formContext(interaction);
    if (!context) return;
    const userId = interaction.user.id;
    // Page 2's answers so far (an unfinished entry, or the saved player being edited) are kept.
    const { pending, problems } = checkPageOne({ ...playerValues(context.draft, index), index }, {
      fullName: fieldText(interaction, 'fullName'),
      alias: fieldText(interaction, 'alias'),
      nationality: fieldText(interaction, 'nationality'),
      dob: fieldText(interaction, 'dob')
    });
    if (problems.length) {
      await saveDraft(userId, (draft) => ({ ...draft, pending }));
      await interaction.editReply(fixMessage(index, problems, pageButtons(index)));
      return;
    }
    await saveDraft(userId, (draft) => ({ ...draft, pending }));
    await interaction.editReply({
      content: [
        `**${slotLabel(index)}** · page 1 of 2 saved: ${pending.alias} (${pending.fullName}) · ${pending.nationality} · born ${birthDateText(pending.dob)}`,
        'Press **Next: page 2** for their Discord, HLTV, FACEIT, SteamID64 and Twitter / X.'
      ].join('\n'),
      embeds: [],
      components: [pageButtons(index, { next: true })],
      allowedMentions: noPings
    });
  }

  // Page 2 of a player: their accounts.
  async function showPlayerModalB(interaction, index) {
    const context = await formContext(interaction);
    if (!context) return;
    const pending = context.draft.pending;
    if (pending?.index !== index || !pending.pageOne) {
      await interaction.update(wizardPayload(context.draft, context.settings, 'That step expired. Pick the player again.'));
      return;
    }
    await interaction.showModal(new ModalBuilder()
      .setCustomId(`reg_player2:${index}`)
      .setTitle(`${slotLabel(index)} · page 2 of 2`.slice(0, 45))
      .addLabelComponents(
        textInput('discord', 'Discord username', { value: pending.discordInput ?? pending.pickedName, placeholder: 'e.g. bigntallmatt', max: 40, description: "Not in this server yet? That's fine: they get their roles when they join." }),
        textInput('hltv', 'HLTV profile link', { value: pending.hltvInput, placeholder: 'https://www.hltv.org/player/… (blank if they have none)', required: false, max: 200 }),
        textInput('faceit', 'FACEIT profile link', { value: pending.faceitInput, placeholder: 'https://www.faceit.com/en/players/…', max: 200 }),
        textInput('steamId', 'SteamID64', { value: pending.steamIdInput, placeholder: '7656119xxxxxxxxxx', max: 25, description: 'Required. 17 digits: paste their Steam profile link into steamid.io to find it.' }),
        textInput('twitter', 'Twitter / X (optional)', { value: pending.twitterInput, placeholder: '@handle', required: false, max: 100 })
      ));
  }

  async function playerPageTwoSubmitted(interaction, index) {
    await interaction.deferUpdate();
    const context = await formContext(interaction);
    if (!context) return;
    const userId = interaction.user.id;
    if (context.draft.pending?.index !== index || !context.draft.pending.pageOne) {
      await interaction.editReply(wizardPayload(context.draft, context.settings, 'That step expired. Pick the player again.'));
      return;
    }
    const { pending, problems } = await checkPageTwo(interaction, { ...context.draft.pending }, {
      discord: fieldText(interaction, 'discord'),
      hltv: fieldText(interaction, 'hltv'),
      faceit: fieldText(interaction, 'faceit'),
      steamId: fieldText(interaction, 'steamId'),
      twitter: fieldText(interaction, 'twitter')
    });
    await saveDraft(userId, (draft) => ({ ...draft, pending }));
    if (problems.length) {
      await interaction.editReply(fixMessage(index, problems, pageButtons(index, { pageTwo: true })));
      return;
    }
    await finishPlayer(interaction, context.settings, index);
  }

  // Page 2's answers as typed ({ discord, hltv, faceit, steamId, twitter }), without checking them:
  // what page 2 shows filled in.
  function pageTwoInputs(pending, answers) {
    return Object.assign(pending, {
      discordInput: String(answers.discord || '').trim(),
      hltvInput: optionalText(String(answers.hltv || '').trim()),
      faceitInput: String(answers.faceit || '').trim(),
      steamIdInput: optionalText(String(answers.steamId || '').trim()).replace(/\s/g, ''),
      twitterInput: optionalText(String(answers.twitter || '').trim())
    });
  }

  // Page 2's answers on top of `pending` -> { pending, problems }: the Discord username matched to a
  // member of the server (now, or when they join), the SteamID64 (required) and FACEIT checked.
  async function checkPageTwo(interaction, pending, answers) {
    pageTwoInputs(pending, answers);
    const typedName = parseDiscordName(pending.discordInput);
    const guild = typedName.ok ? await findGuild(interaction.guildId) : null;
    const member = typedName.ok ? await findMember(guild, typedName) : null;
    const user = member?.user || null;
    Object.assign(pending, { pickedId: user?.id || null, pickedName: user?.username || typedName.username || null });
    const fix = (lines) => ({ pending, problems: lines });
    const nickname = faceitNicknameFromUrl(pending.faceitInput);
    const problems = [
      !typedName.ok ? typedName.error : typedName.id && !user ? "No one with that Discord ID is in this server. Type their Discord username instead." : user?.bot ? "That's a bot. Type the player's own Discord username." : null,
      nickname ? null : "That FACEIT link isn't a player profile. It should look like `https://www.faceit.com/en/players/<name>`.",
      pending.hltvInput && !/hltv\.org/i.test(pending.hltvInput) ? 'The HLTV link must be an hltv.org profile (leave it blank if they have none).' : null,
      !pending.steamIdInput ? 'SteamID64 is required (paste their Steam profile link into https://steamid.io to find it).'
        : !/^7656119\d{10}$/.test(pending.steamIdInput) ? 'SteamID64 must be 17 digits and start with 7656119 (paste their Steam profile link into https://steamid.io to find it).' : null
    ].filter(Boolean);
    if (problems.length) return fix(problems);
    // FACEIT confirms the account exists.
    let found = null;
    let faceitDown = !faceit;
    pending.faceitId = '';
    if (faceit) {
      try {
        const account = await faceit.getPlayerByNickname(nickname);
        found = playerFromFaceit(account);
        // Their FACEIT ID (player_id): it stays the same when they change their nickname.
        pending.faceitId = String(account?.player_id || '');
      } catch {
        faceitDown = true;
      }
    }
    if (!found && !faceitDown) return fix([`There's no FACEIT player called **${nickname}**. Check the link (open it in a browser to be sure).`]);
    pending.faceit = found?.faceit || pending.faceitInput;
    pending.steamId = pending.steamIdInput;
    return { pending, problems: [] };
  }

  // 📋 Questions for players: the questions as one block to copy and send to each player.
  async function showPlayerQuestions(interaction) {
    const context = await formContext(interaction);
    if (!context) return;
    const { draft, settings } = context;
    await interaction.reply({
      content: [
        '📋 **Copy this and send it to each player.** When one sends it back filled in, press **📥 Paste player answers**, pick their spot and paste their whole reply.',
        '```',
        playerQuestionsText(draft.team?.name, settings.season),
        '```'
      ].join('\n'),
      ephemeral: true,
      allowedMentions: noPings
    });
  }

  // 📥 Paste player answers: which spot, and the player's filled-in questions.
  async function showPasteModal(interaction) {
    const context = await formContext(interaction);
    if (!context) return;
    const players = context.draft.players || [];
    const firstEmpty = SLOT_LABELS.findIndex((label, index) => !players[index]);
    const slot = new StringSelectMenuBuilder().setCustomId('slot').setMinValues(1).setMaxValues(1).addOptions(SLOT_LABELS.map((label, index) => ({
      label: (players[index] ? `${label} · ${players[index].alias} (replaces them)` : label).slice(0, 100),
      value: String(index),
      default: index === (firstEmpty < 0 ? 0 : firstEmpty)
    })));
    await interaction.showModal(new ModalBuilder().setCustomId('reg_pasted').setTitle('Paste player answers').addLabelComponents(
      new LabelBuilder().setLabel('Which player is this?').setStringSelectMenuComponent(slot),
      textInput('answers', 'Their answers', { style: TextInputStyle.Paragraph, max: 4000, placeholder: 'Paste the whole reply: Full name: …, IGN: …, Nationality: …', description: 'The questions from 📋 Questions for players, filled in. Any order is fine.' })
    ));
  }

  // The pasted answers go through the same checks as the player's two forms; anything to fix opens
  // that form filled in with what was pasted.
  async function pastedAnswers(interaction) {
    await interaction.deferUpdate();
    const context = await formContext(interaction);
    if (!context) return;
    const userId = interaction.user.id;
    let picked = [];
    try {
      picked = interaction.fields.getStringSelectValues('slot') || [];
    } catch {
      picked = [];
    }
    const index = Number(picked[0]);
    if (!slotLabel(index)) {
      await interaction.editReply(wizardPayload(context.draft, context.settings, 'Pick which player it is, then paste their answers.'));
      return;
    }
    const answers = parsePlayerAnswers(fieldText(interaction, 'answers'));
    if (!Object.values(answers).some(Boolean)) {
      await interaction.editReply(wizardPayload(context.draft, context.settings, "⚠️ Couldn't find any answers in that. Paste the player's filled-in questions from **📋 Questions for players** (lines like `IGN: johnny`)."));
      return;
    }
    const one = checkPageOne(pageTwoInputs({ index }, answers), answers);
    if (one.problems.length) {
      await saveDraft(userId, (draft) => ({ ...draft, pending: one.pending }));
      await interaction.editReply(fixMessage(index, one.problems, pageButtons(index)));
      return;
    }
    const two = await checkPageTwo(interaction, one.pending, answers);
    await saveDraft(userId, (draft) => ({ ...draft, pending: two.pending }));
    if (two.problems.length) {
      await interaction.editReply(fixMessage(index, two.problems, pageButtons(index, { pageTwo: true })));
      return;
    }
    await finishPlayer(interaction, context.settings, index);
  }

  // Checks the typed player, and that they aren't on this roster or another team's already.
  async function finishPlayer(interaction, settings, index) {
    const userId = interaction.user.id;
    const draft = await getRegistrationDraft(userId);
    const pending = draft?.pending;
    if (!pending || pending.index !== index) {
      await interaction.editReply(wizardPayload(draft || emptyDraft(settings.season, userId), settings, 'That step expired. Pick the player again.'));
      return;
    }
    const checked = validateNewPlayer({
      alias: pending.alias,
      fullName: pending.fullName,
      faceit: pending.faceit || pending.faceitInput,
      hltv: pending.hltvInput,
      steamId: pending.steamId,
      nationality: pending.nationality,
      twitter: pending.twitterInput,
      discordId: pending.pickedId,
      discord: pending.pickedName || ''
    }, { hltvOptional: true });
    const birth = parseBirthDate(pending.dob, now());
    const errors = [...checked.errors, ...(birth.ok ? [] : [birth.error])];
    if (errors.length) {
      await interaction.editReply(fixMessage(index, errors, pageButtons(index, { pageTwo: true })));
      return;
    }
    const conflicts = playerConflicts(checked.player, {
      draftPlayers: draft.players || [],
      index,
      registrations: await listRegistrations({ season: settings.season }),
      season: settings.season
    });
    if (conflicts.length) {
      await interaction.editReply(fixMessage(index, [`**${checked.player.alias}** can only be on one roster:`, ...conflictLines(conflicts)], pageButtons(index, { pageTwo: true })));
      return;
    }
    const player = { ...checked.player, discord: String(checked.player.discord).replace(/^@/, ''), dob: birth.iso, faceitId: pending.faceitId || '' };
    const saved = await saveDraft(userId, (current) => {
      const players = [...(current.players || [])];
      players[index] = player;
      return { ...current, players, pending: null };
    });
    const notice = `✅ **${slotLabel(index)}:** ${player.alias} (${player.fullName}) · ${player.nationality} · born ${birthDateText(player.dob)} · SteamID64 \`${player.steamId}\`${player.hltv ? '' : ' · no HLTV'}${player.discordId ? '' : `\n⏳ **@${player.discord}** isn't in this Discord yet. That's fine: they get their roles when they join. Check the username is spelled right.`}`;
    await interaction.editReply(wizardPayload(saved, settings, notice));
  }

  async function removePlayer(interaction, index) {
    const context = await formContext(interaction);
    if (!context) return;
    const draft = await saveDraft(interaction.user.id, (current) => {
      const players = [...(current.players || [])];
      players[index] = null;
      return { ...current, players, pending: current.pending?.index === index ? null : current.pending };
    });
    await interaction.update(wizardPayload(draft, context.settings, `Removed ${slotLabel(index)}.`));
  }

  async function backToForm(interaction) {
    const context = await formContext(interaction);
    if (!context) return;
    await interaction.update(wizardPayload(context.draft, context.settings));
  }

  async function showFinalModal(interaction) {
    const context = await formContext(interaction);
    if (!context) return;
    const { draft, settings } = context;
    if (draftMissing(draft).length) {
      const fix = ['**Almost there. Fix this first:**', ...draftProblems(draft).map((problem) => `⚠️ ${problem}`)];
      if (!teamDetailsDone(draft.team || {}) || (!draft.team?.logo && !draft.team?.logoError)) fix.push('Press **Team details** to fix the team.');
      await interaction.update(wizardPayload(draft, settings, fix.join('\n')));
      return;
    }
    const agree = new CheckboxGroupBuilder().setCustomId('agree').setRequired(true).setMinValues(2).setMaxValues(2).addOptions(agreementOptions(settings));
    await interaction.showModal(new ModalBuilder().setCustomId('reg_final').setTitle('Submit your registration').addLabelComponents(
      textInput('paypalEmail', 'PayPal email for payout', { value: draft.paypalEmail, placeholder: 'paypal@example.com', description: 'Prize money is paid to this PayPal. Only staff see it.' }),
      textInput('captain', "Team captain's Discord username", { value: draft.captainInput, required: false, placeholder: 'e.g. bigntallmatt', max: 40, description: "Leave it empty if that's you. They don't have to be in this Discord yet." }),
      new LabelBuilder().setLabel('Before you submit').setCheckboxGroupComponent(agree)
    ));
  }

  async function finalSubmitted(interaction) {
    await interaction.deferUpdate();
    const context = await formContext(interaction);
    if (!context) return;
    const { settings } = context;
    // The captain: whoever is submitting, or a typed Discord username (in the server or not yet).
    const captainInput = fieldText(interaction, 'captain');
    const typed = captainInput ? parseDiscordName(captainInput) : null;
    const member = typed?.ok ? await findMember(await findGuild(interaction.guildId), typed) : null;
    const captain = !typed
      ? { id: interaction.user.id, username: interaction.user.username }
      : member ? { id: member.id, username: member.user.username } : { id: null, username: typed.username || '' };
    let agreed = [];
    try {
      agreed = interaction.fields.getCheckboxGroup('agree') || [];
    } catch {
      agreed = [];
    }
    const paypalEmail = fieldText(interaction, 'paypalEmail');
    const draft = await saveDraft(interaction.user.id, (current) => ({ ...current, paypalEmail, captainInput }));
    const problems = [];
    if (!validateEmail(paypalEmail)) problems.push("• The PayPal email doesn't look right.");
    if (typed && !typed.ok) problems.push(`• Team captain: ${typed.error}`);
    else if (typed?.id && !member) problems.push("• Team captain: no one with that Discord ID is in this server. Type their Discord username instead.");
    else if (member?.user?.bot) problems.push("• The team captain can't be a bot.");
    if (!['rules', 'fee'].every((value) => agreed.includes(value))) problems.push('• Tick both boxes to submit.');
    if (problems.length) {
      await interaction.editReply(wizardPayload(draft, settings, ['Not submitted yet:', ...problems, '', 'Press **Review & submit** to fix it. Your answers are kept.'].join('\n')));
      return;
    }
    await submit(interaction, settings, draft, captain);
  }

  async function submit(interaction, settings, draft, captainUser) {
    const userId = interaction.user.id;
    const state = registrationState(settings, now());
    if (!state.open) {
      await interaction.editReply(wizardPayload(draft, settings, `⚠️ Not submitted: ${state.reason}`));
      return;
    }
    const fields = buildRegistration(draft, {
      captainId: captainUser.id,
      captainName: captainUser.username,
      registrantId: userId,
      registrantName: interaction.user.username,
      guildId: interaction.guildId,
      nowIso: nowIso()
    });
    const created = await createRegistrationRecord(fields, (all) => registrationConflict(all, fields));
    if (!created.ok) {
      await interaction.editReply(wizardPayload(draft, settings, `⚠️ Not submitted: ${created.error}`));
      return;
    }
    await updateRegistrationDraft(userId, () => null);
    let registration = created.registration;
    const notes = await faceitTeamNotes(registration);
    if (notes.length) registration = (await updateRegistration(registration.id, (current) => ({ ...current, notes }))).registration || registration;
    registration = await syncSheet(registration, 'submitted');
    registration = await postCard(registration, settings);
    await refreshPanel(settings);
    await appendAuditLog({ type: 'registration_submitted', actorId: userId, registrationId: registration.id, team: registration.team.name, season: registration.season }).catch(() => null);
    const captainSent = await dm(registration.captainId, captainMessage('submitted', registration, settings));
    const registrantSent = registration.registrantId !== registration.captainId ? await dm(registration.registrantId, captainMessage('submitted', registration, settings)) : captainSent;
    const captainTold = registration.captainId ? captainSent : registrantSent;
    await interaction.editReply({
      content: [
        `✅ **${registration.team.name}** is registered for **${registration.season}** (#${registration.number}) and is on the waitlist.`,
        `Staff will review it. When your team is accepted, the payment link is DMed to ${registration.captainId === userId ? 'you' : registration.captainId ? `<@${registration.captainId}>` : 'you'}.`,
        registration.captainId ? null : `⏳ **@${registration.captainName}** (your captain) isn't in this Discord yet. That's fine: they get their roles when they join. Check the username is spelled right.`,
        captainTold ? null : `⚠️ I couldn't DM ${registration.captainId && registration.captainId !== userId ? 'the captain' : 'you'}. Turn on DMs from server members, or the payment link can't reach you.`,
        '',
        'Click **Register Your Team** again any time to see where it stands.'
      ].filter((line) => line !== null).join('\n'),
      embeds: [],
      components: [],
      allowedMentions: noPings
    });
  }

  async function confirmDiscard(interaction) {
    await interaction.update({
      content: "Discard everything you've filled in? This can't be undone.",
      embeds: [],
      components: [row(button('reg_discardyes', 'Yes, discard', ButtonStyle.Danger), button('reg_back', 'No, go back'))]
    });
  }

  async function discard(interaction) {
    await updateRegistrationDraft(interaction.user.id, () => null);
    await interaction.update({ content: 'Discarded. Click **Register Your Team** to start again.', embeds: [], components: [] });
  }

  // --- After submitting ---------------------------------------------------------------------------

  // Players who aren't on the FACEIT team yet (the coach isn't checked), for staff.
  async function faceitTeamNotes(registration) {
    if (!faceit || !registration.team?.faceitTeamId) return [];
    try {
      const missing = playersMissingFromFaceitTeam((registration.players || []).slice(0, 7), await faceit.getTeam(registration.team.faceitTeamId));
      return missing.length ? [`Not on the FACEIT team yet: ${missing.join(', ')}`] : [];
    } catch {
      return ["Couldn't check who is on the FACEIT team."];
    }
  }

  // Where a season's tabs are: the registration spreadsheet (the public tab may be in its own), and
  // Roster Tracking, whose look the new tabs copy.
  // Where the season's tabs go. The public tab goes on the public team list sheet when staff linked
  // one (settings.teamListUrl), else REGISTRATION_PUBLIC_SPREADSHEET_ID, else the registration sheet.
  // The registration spreadsheet is the one picked in setup (settings.spreadsheetId), else REGISTRATION_SPREADSHEET_ID.
  // ownTab: staff linked a tab of their own in step 3 (sheetGid): sign-ups go on it as it is, and the
  // bot makes no season tabs, adds no roster block when a team pays, and never switches roster changes.
  function seasonSheet(season, settings = {}) {
    const spreadsheetId = settings.spreadsheetId || config.registrationSpreadsheetId;
    const sheetGid = settings.spreadsheetId ? gidFromUrl(settings.sheetUrl) : null;
    return {
      spreadsheetId,
      sheetGid,
      ownTab: sheetGid !== null,
      publicSheetGid: gidFromUrl(settings.teamListUrl),
      // Tabs staff made get their blocks painted (blue labels, orange player header, black dividers).
      look: sheetGid !== null ? SHEET_LOOK : null,
      publicLook: gidFromUrl(settings.teamListUrl) !== null ? SHEET_LOOK : null,
      // The roster changes tab staff made (S8 Roster changes): paid teams are added to it, and roster
      // changes use it from the season start.
      rosterGid: sheetGid !== null ? gidFromUrl(settings.rosterUrl) : null,
      rosterSpreadsheetId: spreadsheetIdFromUrl(settings.rosterUrl) || spreadsheetId,
      publicSpreadsheetId: spreadsheetIdFromUrl(settings.teamListUrl) || config.registrationPublicSpreadsheetId || spreadsheetId,
      templateSpreadsheetId: config.rosterSpreadsheetId,
      templateSheetName: config.rosterSheetName,
      linkLabel: config.rosterLinkLabel || '…',
      tabs: seasonTabNames(season)
    };
  }

  // Sheet writes go one at a time, each with the registrations as they are when it runs, so a slow
  // write never puts an older public tab back.
  let sheetQueue = Promise.resolve();
  function queued(task) {
    const run = sheetQueue.then(task, task);
    sheetQueue = run.catch(() => null);
    return run;
  }

  // Writes the registration's block on the season's registrations tab (added, or updated in place),
  // a line in its REGISTRATION LOG for `event` (submitted, accept, paid, decline, withdraw, reopen),
  // and the public tab.
  async function syncSheet(registration, event = null) {
    const result = await queued(async () => {
      const current = (await getRegistration(registration.id)) || registration;
      const target = seasonSheet(current.season, await getRegistrationSettings());
      const block = registrationBlock(current, { linkLabel: target.linkLabel });
      return scheduleSheet.syncRegistration({
        spreadsheetId: target.spreadsheetId,
        sheetName: target.tabs.registrations,
        sheetGid: target.sheetGid,
        key: block.key,
        keyColumn: block.keyColumn,
        keyOnHeader: block.keyOnHeader,
        rows: block.rows,
        statusColumn: block.statusColumn,
        statusColor: block.statusColor,
        logLine: event ? registrationLogLine(current, event) : '',
        publicSpreadsheetId: target.publicSpreadsheetId,
        publicSheetName: target.tabs.public,
        publicSheetGid: target.publicSheetGid,
        look: target.look,
        publicLook: target.publicLook,
        publicBlocks: publicRegistrationBlocks(await listRegistrations({ season: current.season }), { linkLabel: target.linkLabel }),
        templateSpreadsheetId: target.templateSpreadsheetId,
        templateSheetName: target.templateSheetName,
        linkLabel: target.linkLabel
      });
    }).catch((error) => ({ ok: false, error: error?.message || String(error) }));
    if (!result.ok && !result.skipped) console.error(`[Registration] Sheet for ${registration.id} failed: ${result.error}`);
    if (result.publicError) console.error(`[Registration] Public tab for ${registration.id} failed: ${result.publicError}`);
    const sheet = {
      ok: Boolean(result.ok),
      error: result.ok ? null : result.error || 'unknown error',
      row: result.row ?? registration.sheet?.row ?? null,
      publicError: result.ok ? result.publicError || null : null
    };
    return (await updateRegistration(registration.id, (current) => ({ ...current, sheet }))).registration || registration;
  }

  const CARD_BUTTONS = {
    accept: ['Accept', ButtonStyle.Success],
    decline: ['Decline', ButtonStyle.Danger],
    paid: ['Mark paid', ButtonStyle.Success],
    reopen: ['Move back to waitlist', ButtonStyle.Secondary]
  };

  function cardPayload(registration) {
    const card = registrationCard(registration);
    const embed = new EmbedBuilder().setTitle(card.title).setDescription(card.description).setColor(card.color).setFooter({ text: card.footer });
    if (card.thumbnail) embed.setThumbnail(card.thumbnail);
    const buttons = registrationActions(registration.status).map((action) => button(`reg_${action}:${registration.id}`, ...CARD_BUTTONS[action]));
    return { embeds: [embed], components: buttons.length ? [row(...buttons)] : [], allowedMentions: noPings };
  }

  async function postCard(registration, settings) {
    const channel = settings.reviewChannelId ? await client.channels.fetch(settings.reviewChannelId).catch(() => null) : null;
    if (!channel?.isTextBased?.()) {
      console.error(`[Registration] Review channel ${settings.reviewChannelId} not found; ${registration.id} has no card.`);
      return registration;
    }
    const message = await channel.send(cardPayload(registration)).catch((error) => {
      console.error(`[Registration] Couldn't post the card for ${registration.id}:`, error?.message || error);
      return null;
    });
    if (!message) return registration;
    return (await updateRegistration(registration.id, (current) => ({ ...current, reviewGuildId: channel.guildId || null, reviewChannelId: channel.id, reviewMessageId: message.id }))).registration || registration;
  }

  async function refreshCard(registration) {
    const message = await fetchMessage(registration.reviewChannelId, registration.reviewMessageId);
    if (message) await message.edit(cardPayload(registration)).catch(() => null);
    return message;
  }

  function moveStatus(id, action, user, extra = {}) {
    const move = STATUS_MOVES[action];
    const at = nowIso();
    return updateRegistration(id, (registration) => {
      if (!move.from.includes(registration.status)) return null;
      return {
        ...registration,
        ...extra,
        status: move.to,
        statusChangedAt: at,
        statusChangedBy: user.id,
        statusChangedByName: user.username,
        ...(move.to === 'accepted' ? { acceptedAt: at, acceptedBy: user.id } : {}),
        ...(move.to === 'paid' ? { paidAt: at, paidBy: user.id } : {}),
        ...(move.to === 'waitlist' ? { declineReason: '' } : {})
      };
    });
  }

  const findGuild = async (guildId) => {
    const id = guildId || config.discordGuildId;
    return (id && (client.guilds.cache.get(id) || await client.guilds.fetch(id).catch(() => null))) || null;
  };

  // The server member for { id } or { username } (the exact username), or null.
  async function findMember(guild, { id = null, username = null } = {}) {
    if (!guild) return null;
    if (id) return guild.members.fetch(id).catch(() => null);
    if (!username) return null;
    const found = await guild.members.search({ query: username.slice(0, 32), limit: 10 }).catch(() => null);
    return (found ? [...found.values()] : []).find((member) => String(member.user?.username || '').toLowerCase() === username) || null;
  }

  // Season Participant and the team's role (made if there isn't one yet), for a paid team.
  async function playerRoles(guild, registration) {
    await guild.roles.fetch().catch(() => null);
    const participantName = String(config.seasonParticipantRoleName || '').toLowerCase();
    const participant = (config.seasonParticipantRoleId && guild.roles.cache.get(config.seasonParticipantRoleId))
      || guild.roles.cache.find((role) => participantName && role.name.toLowerCase() === participantName) || null;
    const team = await findOrCreateRole(guild, registration.team?.name || '', true, config, { preferredRoleId: registration.teamRoleId || null, reason: `Registration ${registration.id} paid` })
      .catch(() => ({ role: null, created: false }));
    return { participant, team: team.role, created: team.created };
  }

  const giveRoles = (member, roles, reason) => {
    const add = roles.filter((role) => role && !member.roles.cache.has(role.id));
    return add.length ? member.roles.add(add, reason).then(() => true).catch(() => false) : Promise.resolve(true);
  };

  // Mark paid: every player (and the captain) gets Season Participant and the team role. Players
  // who haven't joined the server yet get them when they join (memberJoined). Returns
  // { registration, lines }.
  async function givePlayerRoles(registration) {
    const guild = await findGuild(registration.guildId);
    if (!guild) return { registration, lines: ["⚠️ Couldn't find the server, so the players' roles weren't given."] };
    const roles = await playerRoles(guild, registration);
    const lines = [];
    if (!roles.participant) lines.push(`⚠️ No **${config.seasonParticipantRoleName || 'Season Participant'}** role was found, so it wasn't given.`);
    if (!roles.team) lines.push(`⚠️ Couldn't find or make a role for **${registration.team?.name}**, so the team role wasn't given.`);
    else if (roles.created) lines.push(`🎭 Made the **${roles.team.name}** role.`);
    // Someone typed by username may have joined since: link them now.
    const players = [];
    for (const player of registration.players || []) {
      const member = player ? await findMember(guild, player.discordId ? { id: player.discordId } : { username: String(player.discord || '').toLowerCase() }) : null;
      players.push(player && member && !player.discordId ? { ...player, discordId: member.id, discord: member.user?.username || player.discord } : player);
    }
    const updated = (await updateRegistration(registration.id, (current) => ({ ...current, players, teamRoleId: roles.team?.id || current.teamRoleId || null }))).registration || registration;
    const wanted = [roles.team, roles.participant].filter(Boolean);
    const ids = [...new Set([updated.captainId, ...players.filter((player) => player?.discordId).map((player) => player.discordId)].filter(Boolean))];
    let given = 0;
    const failed = [];
    const gone = [];
    for (const id of ids) {
      const member = await guild.members.fetch(id).catch(() => null);
      if (!member) gone.push(id);
      else if (await giveRoles(member, wanted, `Registration ${registration.id} paid`)) given += 1;
      else failed.push(id);
    }
    if (wanted.length && given) lines.push(`🎭 ${given} ${given === 1 ? 'person has' : 'people have'} ${wanted.map((role) => `**${role.name}**`).join(' and ')}.`);
    if (failed.length) lines.push(`⚠️ Couldn't give ${failed.map((id) => `<@${id}>`).join(', ')} their roles (the bot's role must be above them).`);
    const waiting = [...playersNotJoined(updated).map((player) => `@${player.discord}`), ...gone.map((id) => `<@${id}>`)];
    if (waiting.length) lines.push(`⏳ Not in the Discord yet: ${waiting.join(', ')}. They get their roles when they join.`);
    return { registration: updated, lines };
  }

  // Someone joined the server: a player typed by username is linked to their account, and gets
  // their roles if their team has paid.
  async function memberJoined(member) {
    if (!member?.user || member.user.bot) return;
    const username = String(member.user.username || '').toLowerCase();
    const settings = await getRegistrationSettings();
    if (!settings.season) return;
    const isThem = (player) => player && (player.discordId ? player.discordId === member.id : String(player.discord || '').toLowerCase() === username);
    for (const entry of await listRegistrations({ season: settings.season })) {
      if (!['waitlist', 'accepted', 'paid'].includes(entry.status)) continue;
      const isCaptain = entry.captainId ? entry.captainId === member.id : String(entry.captainName || '').toLowerCase() === username;
      if (!(entry.players || []).some(isThem) && !isCaptain) continue;
      const linked = (isCaptain && !entry.captainId) || (entry.players || []).some((player) => isThem(player) && !player.discordId);
      let registration = entry;
      if (linked) {
        registration = (await updateRegistration(entry.id, (current) => ({
          ...current,
          ...(isCaptain && !current.captainId ? { captainId: member.id, captainName: member.user.username } : {}),
          players: (current.players || []).map((player) => (isThem(player) && !player.discordId ? { ...player, discordId: member.id, discord: member.user.username } : player))
        }))).registration || entry;
      }
      if (registration.status === 'paid') {
        const roles = await playerRoles(member.guild, registration);
        const ok = await giveRoles(member, [roles.team, roles.participant], `Registration ${registration.id}: joined the server`);
        if (!ok) console.error(`[Registration] Couldn't give ${member.user.username} their roles for ${registration.id} (the bot's role must be above them).`);
        if (isCaptain) {
          const captain = await giveCaptainRole(registration);
          if (captain.line.startsWith('⚠️')) console.error(`[Registration] ${registration.id}: ${captain.line}`);
        }
      }
      if (linked) {
        registration = await syncSheet(registration).catch(() => registration);
        await refreshCard(registration).catch(() => null);
      }
    }
  }

  // The Team Captain role, once paid. A captain typed by username who has joined since is linked
  // first; one who still hasn't gets it when they join (memberJoined). Returns { registration, line }.
  async function giveCaptainRole(entry) {
    let registration = entry;
    const done = (line) => ({ registration, line });
    const guild = await findGuild(registration.guildId);
    if (!guild) return done("⚠️ Couldn't find the server, so the Team Captain role wasn't given.");
    if (!registration.captainId) {
      const joined = await findMember(guild, { username: String(registration.captainName || '').toLowerCase() });
      if (joined) registration = (await updateRegistration(registration.id, (current) => ({ ...current, captainId: joined.id, captainName: joined.user?.username || current.captainName }))).registration || registration;
    }
    await guild.roles.fetch().catch(() => null);
    const roleName = String(config.teamCaptainRoleName || '').toLowerCase();
    const role = (config.teamCaptainRoleId && guild.roles.cache.get(config.teamCaptainRoleId))
      || guild.roles.cache.find((entry) => roleName && entry.name.toLowerCase() === roleName) || null;
    if (!role) return done("⚠️ No Team Captain role was found, so it wasn't given.");
    if (!registration.captainId) return done(`⏳ The captain, @${registration.captainName}, isn't in the Discord yet. They get **${role.name}** when they join.`);
    const member = await guild.members.fetch(registration.captainId).catch(() => null);
    if (!member) return done(`⚠️ <@${registration.captainId}> isn't in the server, so they didn't get **${role.name}**.`);
    if (member.roles.cache.has(role.id)) return done(`🎭 <@${member.id}> already has **${role.name}**.`);
    const ok = await member.roles.add(role, `Registration ${registration.id} paid`).then(() => true).catch(() => false);
    return done(ok ? `🎭 Gave <@${member.id}> **${role.name}**.` : `⚠️ Couldn't give <@${member.id}> **${role.name}** (the bot's role must be above it).`);
  }

  async function staffDenied(interaction) {
    if (isStaff(interaction.member)) return false;
    await interaction.reply({ content: 'Only staff can review registrations.', ephemeral: true });
    return true;
  }

  async function notMoved(interaction, result) {
    if (result.registration) await interaction.editReply(cardPayload(result.registration)).catch(() => null);
    const status = STATUS_INFO[result.registration?.status]?.label.toLowerCase();
    await interaction.followUp({ content: result.registration ? `It's ${status} now, so that wasn't done.` : 'That registration is gone.', ephemeral: true });
  }

  // Accept, Mark paid, Move back to waitlist (the card's buttons).
  async function staffMove(interaction, action, id) {
    if (await staffDenied(interaction)) return;
    const settings = await getRegistrationSettings();
    if (action === 'accept' && !settings.paymentLink) {
      await interaction.reply({ content: 'Set the payment link first: `/cf registration`, then **2. Payment & links**. Accepting a team DMs it to the captain.', ephemeral: true });
      return;
    }
    await interaction.deferUpdate();
    const result = await moveStatus(id, action, interaction.user);
    if (!result.changed) {
      await notMoved(interaction, result);
      return;
    }
    let registration = result.registration;
    const name = `**${registration.team?.name}**`;
    const captain = captainMention(registration);
    const lines = [];
    if (action === 'accept') {
      const told = await tellCaptain(registration, captainMessage('accepted', registration, settings));
      lines.push(told
        ? `✅ Accepted ${name}. ${toldText(registration, told)} was DMed the payment link.${registration.captainId ? '' : ` The captain, ${captain}, can't be DMed.`}`
        : `✅ Accepted ${name}, but I couldn't DM ${captain} or whoever submitted the form (their DMs are closed). Send them the payment link yourself: ${settings.paymentLink}, and ask them to put \`${paymentNote(registration)}\` in the PayPal note.`);
      const counts = registrationCounts(await listRegistrations({ season: registration.season }), registration.season);
      if (settings.cap && counts.accepted + counts.paid > settings.cap) lines.push(`⚠️ That makes ${counts.accepted + counts.paid} accepted or paid teams; the cap is ${settings.cap}.`);
    }
    if (action === 'paid') {
      // The season's own Roster Tracking tab (made from Roster Tracking if it isn't there yet), unless
      // staff use their own registration tab: then paying only marks it PAID (in green).
      const target = seasonSheet(registration.season, await getRegistrationSettings());
      const tab = target.tabs.roster;
      const ownRoster = target.ownTab && target.rosterGid !== null;
      const roster = ownRoster
        ? await queued(async () => scheduleSheet.addRosterBlock({
          spreadsheetId: target.rosterSpreadsheetId,
          sheetGid: target.rosterGid,
          ...rosterBlock(registration, { linkLabel: target.linkLabel }),
          look: SHEET_LOOK,
          linkLabel: target.linkLabel
        })).then((result) => ({ ...result, headerRow: result.row ?? null })).catch((error) => ({ ok: false, error: error?.message || String(error) }))
        : target.ownTab ? { ok: true, skipped: true } : await scheduleSheet.addRosterTeam({
        spreadsheetId: target.spreadsheetId,
        sheetName: tab,
        templateSpreadsheetId: target.templateSpreadsheetId,
        templateSheetName: target.templateSheetName,
        team: rosterTeamFromRegistration(registration),
        linkLabel: target.linkLabel
      }).catch((error) => ({ ok: false, error: error?.message || String(error) }));
      if (ownRoster) lines.push(roster.ok ? `📋 Added ${name} to the roster changes tab (row ${roster.headerRow}).` : `⚠️ Couldn't add ${name} to the roster changes tab: ${roster.error}. Add it by hand.`);
      else if (!roster.skipped) lines.push(roster.ok
        ? roster.existing
          ? `📋 ${name} was already on the ${tab} tab (row ${roster.headerRow}), so it was left as it is.`
          : `📋 Added ${name} to the ${tab} tab (row ${roster.headerRow}).`
        : `⚠️ Couldn't add ${name} to the ${tab} tab: ${roster.error}. Add it by hand.`);
      registration = (await updateRegistration(id, (current) => ({
        ...current,
        roster: { ok: Boolean(roster.ok), headerRow: roster.headerRow ?? null, existing: Boolean(roster.existing), error: roster.ok ? null : roster.error || 'unknown error' }
      }))).registration || registration;
      const captainRole = await giveCaptainRole(registration);
      registration = captainRole.registration;
      lines.push(captainRole.line);
      const given = await givePlayerRoles(registration);
      registration = given.registration;
      lines.push(...given.lines);
      const told = await tellCaptain(registration, captainMessage('paid', registration, settings));
      lines.push(told ? `💰 ${toldText(registration, told)} was told the payment is in.` : `⚠️ Couldn't DM ${captainMention(registration)} that the payment is in.`);
    }
    if (action === 'reopen') lines.push(`🕒 ${name} is back on the waitlist.`);
    registration = await syncSheet(registration, action);
    if (!registration.sheet?.ok) lines.push(`⚠️ The registrations tab wasn't updated: ${registration.sheet?.error}`);
    await interaction.editReply(cardPayload(registration));
    await refreshPanel(settings);
    await appendAuditLog({ type: `registration_${action}`, actorId: interaction.user.id, registrationId: id, team: registration.team?.name }).catch(() => null);
    await interaction.followUp({ content: lines.join('\n').slice(0, 2000), ephemeral: true, allowedMentions: noPings });
  }

  async function showDeclineModal(interaction, id) {
    if (await staffDenied(interaction)) return;
    const registration = await getRegistration(id);
    if (!registration || !STATUS_MOVES.decline.from.includes(registration.status)) {
      await interaction.reply({ content: "That registration can't be declined now.", ephemeral: true });
      return;
    }
    await interaction.showModal(new ModalBuilder()
      .setCustomId(`reg_declined:${id}`)
      .setTitle(`Decline ${registration.team?.name || 'registration'}`.slice(0, 45))
      .addLabelComponents(textInput('reason', 'Reason (sent to the captain)', { required: false, max: 300, style: TextInputStyle.Paragraph, placeholder: 'Optional' })));
  }

  async function declineSubmitted(interaction, id) {
    if (await staffDenied(interaction)) return;
    await interaction.deferUpdate();
    const result = await moveStatus(id, 'decline', interaction.user, { declineReason: fieldText(interaction, 'reason') });
    if (!result.changed) {
      await notMoved(interaction, result);
      return;
    }
    const settings = await getRegistrationSettings();
    const sent = await tellCaptain(result.registration, captainMessage('declined', result.registration, settings));
    const registration = await syncSheet(result.registration, 'decline');
    await interaction.editReply(cardPayload(registration));
    await refreshPanel(settings);
    await appendAuditLog({ type: 'registration_decline', actorId: interaction.user.id, registrationId: id, team: registration.team?.name }).catch(() => null);
    await interaction.followUp({ content: `❌ Declined **${registration.team?.name}**.${sent ? ` ${toldText(result.registration, sent)} was DMed.` : " I couldn't DM the captain."}`, ephemeral: true, allowedMentions: noPings });
  }

  async function confirmWithdraw(interaction, id) {
    const registration = await getRegistration(id);
    if (!registration || ![registration.captainId, registration.registrantId].includes(interaction.user.id)) {
      await interaction.update({ content: "That registration isn't yours.", components: [] });
      return;
    }
    await interaction.update({
      content: `Withdraw **${registration.team?.name}** from ${registration.season}? Staff are told, and you can register again while registration is open.`,
      components: [row(button(`reg_withdrawyes:${id}`, 'Yes, withdraw', ButtonStyle.Danger), button(`reg_keep:${id}`, 'No, keep it'))]
    });
  }

  async function keep(interaction, id) {
    const registration = await getRegistration(id);
    if (!registration) {
      await interaction.update({ content: 'That registration is gone.', components: [] });
      return;
    }
    await interaction.update(statusPayload(registration, await getRegistrationSettings()));
  }

  async function withdraw(interaction, id) {
    await interaction.deferUpdate();
    const current = await getRegistration(id);
    if (!current || ![current.captainId, current.registrantId].includes(interaction.user.id)) {
      await interaction.editReply({ content: "That registration isn't yours.", components: [] });
      return;
    }
    const result = await moveStatus(id, 'withdraw', interaction.user);
    if (!result.changed) {
      await interaction.editReply({ content: `It's ${STATUS_INFO[result.registration?.status]?.label.toLowerCase() || 'gone'} now, so it can't be withdrawn here. Open a ticket instead.`, components: [] });
      return;
    }
    const registration = await syncSheet(result.registration, 'withdraw');
    const card = await refreshCard(registration);
    if (card) await card.reply({ content: `↩️ **${registration.team?.name}** was withdrawn by <@${interaction.user.id}>.`, allowedMentions: noPings }).catch(() => null);
    await refreshPanel();
    await appendAuditLog({ type: 'registration_withdraw', actorId: interaction.user.id, registrationId: id, team: registration.team?.name }).catch(() => null);
    await interaction.editReply({ content: `↩️ **${registration.team?.name}** is withdrawn. You can register again while registration is open.`, components: [] });
  }

  // --- /cf registration -------------------------------------------------------------------------

  // The settings staff start from: the review channel and the rules link are the bot's
  // REGISTRATION_REVIEW_CHANNEL_ID and CROSSFIRE_RULES_URL until staff set them (or clear them).
  function withDefaults(existing) {
    return {
      ...existing,
      reviewChannelId: existing.reviewChannelId || config.registrationReviewChannelId || null,
      rulesUrl: existing.rulesUrl ?? (/^https?:\/\/\S+$/i.test(String(config.rulesUrl || '')) ? config.rulesUrl : undefined)
    };
  }

  // Settings as named options (the ones left out are null). /cf registration has no options in
  // Discord any more (everything is set in the setup); openSeason takes them for the tests and the
  // simulator, which post a season in one go.
  function commandOptions(interaction) {
    return {
      season: interaction.options.getString('season'),
      fee: interaction.options.getString('fee'),
      paymentLink: interaction.options.getString('payment_link'),
      opens: interaction.options.getString('opens'),
      closes: interaction.options.getString('closes'),
      seasonStarts: interaction.options.getString('season_starts'),
      sheetUrl: interaction.options.getString('sheet'),
      cap: interaction.options.getInteger('cap'),
      reviewChannelId: interaction.options.getChannel('review_channel')?.id || null,
      rulesUrl: interaction.options.getString('rules'),
      vrsUrl: interaction.options.getString('vrs_standings'),
      vrsDate: interaction.options.getString('vrs_date'),
      teamListUrl: interaction.options.getString('team_list'),
      rosterUrl: interaction.options.getString('roster_tab')
    };
  }

  async function openSeason(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const result = await applyOpen({ userId: interaction.user.id, options: commandOptions(interaction), channel: interaction.channel, here: true });
    await interaction.editReply(result.text);
  }

  // Saves the settings (only the options given change), posts the panel in `channel` (or updates
  // it there, or moves it there) and makes the season's sheet tabs. Used by openSeason and by
  // the setup panel's Post button (fromSetup). -> { ok, text: the reply for staff }.
  async function applyOpen({ userId, options, channel, here = false, fromSetup = false }) {
    const existing = await getRegistrationSettings();
    const plan = planRegistrationSettings(withDefaults(existing), options, { now: now() });
    if (!plan.ok) return { ok: false, text: ['Nothing was changed:', ...plan.errors.map((error) => `• ${error}`)].join('\n') };
    if (!channel?.isTextBased?.() || typeof channel.send !== 'function') {
      return { ok: false, text: fromSetup ? 'Pick the channel the Register panel goes in (a text channel).' : 'Run this in the channel where the Register panel should go.' };
    }
    const review = await client.channels.fetch(plan.settings.reviewChannelId).catch(() => null);
    if (!review?.isTextBased?.()) {
      return { ok: false, text: `I can't see the review channel <#${plan.settings.reviewChannelId}>. Pick another one${fromSetup ? '' : ' with `review_channel:`'}.` };
    }
    const settings = { ...plan.settings, open: true, openedBy: userId, openedAt: nowIso() };
    const payload = panelPayload(settings, await listRegistrations({ season: settings.season }));
    let message = existing.panelChannelId === channel.id ? await fetchMessage(channel.id, existing.panelMessageId) : null;
    const updatedInPlace = Boolean(message);
    if (message) {
      await message.edit(payload);
    } else {
      try {
        message = await channel.send(payload);
      } catch (error) {
        return { ok: false, text: `I couldn't post the panel in <#${channel.id}> (${error?.message || error}). Check that I can send messages there.` };
      }
      // An older panel somewhere else stops taking sign-ups.
      const old = await fetchMessage(existing.panelChannelId, existing.panelMessageId);
      if (old && old.id !== message.id) await old.edit({ components: [] }).catch(() => null);
    }
    const saved = await saveRegistrationSettings({ ...settings, panelChannelId: channel.id, panelMessageId: message.id });
    shownState = panelState(saved);
    armOpenTimer(saved);
    await appendAuditLog({ type: 'registration_opened', actorId: userId, season: saved.season, opensAt: saved.opensAt || null }).catch(() => null);
    const tabs = scheduleSheet.mode === 'apps-script' ? await setupSeasonTabs(saved.season) : null;
    const warnings = [
      saved.paymentLink ? null : `⚠️ No payment link yet: add ${fromSetup ? 'one (Season, fee & cap)' : '`payment_link:`'} before accepting teams.`,
      scheduleSheet.mode === 'apps-script' ? null : "⚠️ No Google Sheet is connected, so sign-ups won't be written to a sheet or the roster tab."
    ].filter(Boolean);
    const state = registrationState(saved, now());
    const place = here ? 'here' : `in <#${channel.id}>`;
    const where = updatedInPlace ? `The panel ${place} is updated` : `The panel is posted ${place}`;
    return {
      ok: true,
      text: [
        state.upcoming
          ? `🗓️ **${saved.season}** registration opens ${discordTime(state.opensMs)}. ${where}: teams can see it now, and its Register button turns on by itself at that time.`
          : `📝 **${saved.season}** registration is open. ${where}.`,
        plan.newSeason ? `New season: sign-ups count from #1 again and go on the new "${registrationSheetName(saved.season)}" tab.` : null,
        tabs,
        ...(fromSetup ? [] : ['', ...settingsLines(saved, now())]),
        ...(warnings.length ? ['', ...warnings] : [])
      ].filter((line) => line !== null).join('\n')
    };
  }

  // Makes the season's tabs on the registration spreadsheet (the ones missing): a line for staff.
  async function setupSeasonTabs(season) {
    const target = seasonSheet(season, await getRegistrationSettings());
    // Staff's own tabs: nothing to make.
    if (target.ownTab) {
      const lines = ["📄 Sign-ups go on the registration tab you linked, and on the public team list's tab as soon as they submit."];
      if (target.rosterGid !== null) {
        const roster = await queued(async () => scheduleSheet.setupRosterTab({ spreadsheetId: target.rosterSpreadsheetId, sheetGid: target.rosterGid, column: ROSTER_HISTORY_COLUMN, look: SHEET_LOOK }))
          .catch((error) => ({ ok: false, error: error?.message || String(error) }));
        lines.push(roster.ok
          ? `📋 Paid teams go on the roster changes tab ("${roster.sheetName}")${roster.created ? ', which now has its ROSTER CHANGE HISTORY box' : ''}. Roster changes use it from the season start.`
          : `⚠️ Couldn't get the roster changes tab ready: ${roster.error}`);
      }
      return lines.join('\n');
    }
    const result = await queued(async () => scheduleSheet.setupRegistrationSeason({
      ...target,
      blank: {
        registrations: registrationBlock(null, { linkLabel: target.linkLabel }).rows,
        public: publicRegistrationBlocks([], { linkLabel: target.linkLabel })[0]
      }
    })).catch((error) => ({ ok: false, error: error?.message || String(error), created: [] }));
    if (!result.ok) {
      console.error(`[Registration] Season tabs for ${season} failed: ${result.error}`);
      if (/unknown action/i.test(String(result.error))) return "⚠️ The sheet script is out of date, so the season's tabs weren't made and sign-ups won't reach the sheet. Redeploy it (Deploy > Manage deployments > Edit > New version), then run this again.";
      return `⚠️ Couldn't make the season's sheet tabs: ${result.error}. They're made with the first sign-up instead.`;
    }
    const names = [target.tabs.registrations, target.tabs.public, target.tabs.roster];
    return result.created.length
      ? `📄 Made ${result.created.map((name) => `"${name}"`).join(', ')} on the registration sheet.`
      : `📄 The season's tabs are on the registration sheet: ${names.map((name) => `"${name}"`).join(', ')}.`;
  }

  async function applyClose(userId) {
    const existing = await getRegistrationSettings();
    if (!existing.season || !existing.open) return "Registration isn't open.";
    const settings = await saveRegistrationSettings({ open: false, closedBy: userId, closedAt: nowIso() });
    armOpenTimer(settings);
    await refreshPanel(settings);
    await appendAuditLog({ type: 'registration_closed', actorId: userId, season: settings.season }).catch(() => null);
    return `🔒 **${settings.season}** registration is closed: the panel's button is off. Staff can still accept, decline and mark teams paid. To open it again, press **Reopen sign-ups** (or run \`/cf registration\`).`;
  }

  // Delete season (setup panel, after a confirm): takes the season away as if it was never made.
  // Gone: the Register panel message, every sign-up and its review card, the captains' unfinished
  // forms, the season's name, dates and #1, #2, ... count; roster changes go back to the usual tab
  // if the season had switched them. Kept: the fee, links, channels and sheet (for the next season),
  // the sheet tabs (staff delete those in the sheet) and roles already given.
  async function deleteSeasonSummary() {
    const settings = await getRegistrationSettings();
    const all = await listRegistrations({ season: settings.season });
    const paid = all.filter((entry) => entry.status === 'paid').length;
    return { settings, count: all.length, paid };
  }

  async function applyDelete(userId) {
    const settings = await getRegistrationSettings();
    const season = settings.season;
    if (!season) return 'There is no season to delete.';
    const panel = await fetchMessage(settings.panelChannelId, settings.panelMessageId);
    await panel?.delete?.().catch(() => null);
    const removed = await deleteRegistrationSeason(season);
    for (const entry of removed) {
      const card = await fetchMessage(entry.reviewChannelId, entry.reviewMessageId);
      await card?.delete?.().catch(() => null);
    }
    const switched = settings.rosterTab?.season === season;
    const saved = await saveRegistrationSettings({
      season: null, open: false, opensAt: null, closesAt: null, closesOn: null, seasonStartsAt: null, vrsDate: null,
      panelMessageId: null, openedBy: null, openedAt: null, closedBy: null, closedAt: null,
      ...(switched ? { rosterTab: null } : {})
    });
    if (switched) useRosterTab(null);
    armOpenTimer(saved);
    shownState = null;
    await appendAuditLog({ type: 'registration_season_deleted', actorId: userId, season, registrations: removed.length }).catch(() => null);
    const tabs = seasonTabNames(season);
    return [
      `🗑️ **${season}** is deleted: the Register panel${removed.length ? `, ${removed.length} sign-up${removed.length === 1 ? '' : 's'} and their review cards` : ''} and its dates are gone.${switched ? ` Roster changes are back on ${rosterTabName()}.` : ''}`,
      `Kept: the fee, links, channels and registration sheet, for the next season. The sheet tabs ("${tabs.registrations}", "${tabs.public}", "${tabs.roster}") are still on the sheet: delete them there if you don't want them. Roles already given stay.`,
      'Run `/cf registration` to set up a season.'
    ].join('\n');
  }

  // Every sign-up of the season by status, with links to the review cards.
  async function signUpsPayload() {
    const settings = await getRegistrationSettings();
    if (!settings.season) return { content: 'Registration has never been opened. Run `/cf registration` to set it up.' };
    const all = (await listRegistrations({ season: settings.season })).sort((a, b) => a.number - b.number);
    const counts = registrationCounts(all, settings.season);
    const state = registrationState(settings, now());
    const cardLink = (entry) => (entry.reviewGuildId && entry.reviewMessageId ? ` · [card](https://discord.com/channels/${entry.reviewGuildId}/${entry.reviewChannelId}/${entry.reviewMessageId})` : '');
    const groups = ['waitlist', 'accepted', 'paid', 'declined', 'withdrawn'].map((status) => {
      const entries = all.filter((entry) => entry.status === status);
      if (!entries.length) return null;
      return [
        `${STATUS_INFO[status].emoji} **${STATUS_INFO[status].label} (${entries.length})**`,
        ...entries.slice(0, 30).map((entry) => `#${entry.number} ${entry.team?.name} · ${captainMention(entry)}${cardLink(entry)}`),
        entries.length > 30 ? `…and ${entries.length - 30} more (all of them are on the registrations tab)` : null
      ].filter(Boolean).join('\n');
    }).filter(Boolean);
    const text = [
      `**${settings.season}** · ${state.open ? 'open' : state.upcoming ? `not open yet: opens ${discordTime(state.opensMs)}` : `closed: ${state.reason}`}`,
      `Signed up: ${counts.total} · Paid: ${counts.paid}${settings.cap ? `/${settings.cap}` : ''}`,
      '',
      ...settingsLines(settings, now()),
      '',
      ...(groups.length ? groups : ['No sign-ups yet.'])
    ].join('\n');
    return { embeds: [new EmbedBuilder().setTitle('📝 Registration').setDescription(text.slice(0, 4096)).setColor(0x5865f2)], allowedMentions: noPings };
  }

  // --- The setup: /cf registration on its own ----------------------------------------------------
  // Three steps, each a form already filled in with what's set (Discord shows a form only after a
  // click, so each step ends with a Next button):
  //   1. Season & dates: season name, sign-ups open at, sign-ups close at, season starts, team cap
  //   2. Payment & links: entry fee, payment link, rules link, VRS standings link, VRS date
  //   3. Sheets & channels: registration sheet, public team list, Register panel channel, review channel
  // Then a summary with anything wrong, and Post, which puts it all live. Changes wait here, per
  // person, until Post (or a bot restart).
  const setups = new Map(); // userId -> { options, channelId, commandChannelId, step }
  const STEP_KINDS = ['reg_set_main', 'reg_set_more', 'reg_set_sheets'];

  // /cf registration (no options). The first time ever, step 1 pops up. Once a season is set up,
  // the setup panel shows straight away with every button: a step to change, Update the panel,
  // Close / Reopen sign-ups and See sign-ups.
  async function showSetup(interaction) {
    const existing = await getRegistrationSettings();
    const firstTime = !existing.season;
    setups.set(interaction.user.id, { options: {}, channelId: null, commandChannelId: interaction.channelId || interaction.channel?.id || null, step: firstTime ? 0 : STEP_KINDS.length });
    if (firstTime) {
      await interaction.showModal(await setupModal(interaction.user.id, 'reg_set_main'));
      return;
    }
    await interaction.reply({ ...(await setupPayload(interaction.user.id)), ephemeral: true });
  }

  // Where the Register panel goes: the channel picked in step 3, else where it is, else where the
  // command was run.
  async function panelTarget(setup) {
    const existing = await getRegistrationSettings();
    return setup.channelId || existing.panelChannelId || setup.commandChannelId || null;
  }

  async function setupModal(userId, kind) {
    const form = SETUP_FORMS[kind];
    const setup = setups.get(userId);
    const values = await setupFormValuesFor(userId);
    const plan = planRegistrationSettings(withDefaults(await getRegistrationSettings()), setup.options, { now: now() });
    const current = { panelChannel: await panelTarget(setup), reviewChannel: plan.settings.reviewChannelId };
    const parts = form.fields.map(([id, label, options]) => {
      if (options.channel) {
        const menu = new ChannelSelectMenuBuilder().setCustomId(id).setChannelTypes(ChannelType.GuildText).setMinValues(1).setMaxValues(1).setRequired(true);
        if (current[id]) menu.setDefaultChannels([current[id]]);
        return new LabelBuilder().setLabel(label).setDescription(options.description).setChannelSelectMenuComponent(menu);
      }
      return textInput(id, label, { ...options, value: values[id] });
    });
    return new ModalBuilder().setCustomId(kind.replace('reg_set_', 'reg_setm_')).setTitle(form.title).addLabelComponents(...parts);
  }

  // The settings' messages name the /cf options; the setup names its boxes.
  const SETUP_WORDS = [
    ['`season:`', 'the season name'], ['`review_channel:`', 'the review channel (step 3)'], ['`opens:`', '**Sign-ups open at**'],
    ['`closes:`', '**Sign-ups close at**'], ['`season_starts:`', '**Season starts**'], ['`sheet:`', '**Registration sheet**'],
    ['`payment_link:`', '**Payment link**'], ['`rules:`', '**Rules link**'], ['`vrs_standings:`', '**VRS standings link**'], ['`vrs_date:`', '**VRS date**'],
    ['`team_list:`', '**Public team list**'], ['`roster_tab:`', '**Roster changes tab**']
  ];
  const setupWords = (text) => SETUP_WORDS.reduce((out, [from, to]) => out.split(from).join(to), String(text));

  async function setupPayload(userId, notice = null) {
    const setup = setups.get(userId);
    const existing = await getRegistrationSettings();
    const before = withDefaults(existing);
    const plan = planRegistrationSettings(before, setup.options, { now: now() });
    const preview = plan.settings;
    const targetId = await panelTarget(setup);
    const live = registrationState(existing, now());
    const samePlace = Boolean(existing.panelMessageId) && targetId === existing.panelChannelId;
    const changes = settingsChanges(before, preview);
    const reopen = Boolean(existing.season) && !existing.open && samePlace && !changes.includes('season');
    const postLabel = existing.open && samePlace ? 'Update the panel' : existing.open && existing.panelMessageId ? 'Move the panel there' : reopen ? 'Reopen sign-ups' : 'Post the panel';
    if (existing.panelMessageId && targetId !== existing.panelChannelId) changes.push('panel channel');
    const done = setup.step >= STEP_KINDS.length;
    // Until step 3, the review channel isn't asked yet, so it isn't a problem yet.
    const errors = plan.errors.filter((error) => done || !/review_channel/.test(error));
    const liveLine = !existing.season
      ? '**Live now:** nothing yet: registration has never been opened.'
      : `**Live now:** ${existing.season} · ${live.open ? 'open' : live.upcoming ? `opens ${discordTime(live.opensMs)}` : 'closed'}${existing.panelChannelId ? ` · panel in <#${existing.panelChannelId}>` : ''}`;
    const steps = STEP_KINDS.map((kind, index) => `${index < setup.step ? '✅' : index === setup.step ? '➡️' : '⬜'} ${index + 1}. ${SETUP_FORMS[kind].name}`).join('   ');
    const previewSheet = seasonSheet(preview.season, preview);
    const switching = preview.seasonStartsAt && preview.rosterTab?.season !== preview.season && (!previewSheet.ownTab || previewSheet.rosterGid !== null)
      ? ` · switches to ${previewSheet.ownTab ? 'the roster changes tab you linked' : `"${seasonTabNames(preview.season).roster}"`} when the season starts`
      : '';
    const description = [
      steps,
      '',
      liveLine,
      done
        ? (changes.length
          ? `✏️ **Changed here, not live yet:** ${changes.join(', ')}. Press **${postLabel}** to put them live.`
          : `Nothing changed. Edit a step below, or press **${postLabel}**.`)
        : `Press **Next** for step ${setup.step + 1} of ${STEP_KINDS.length}. Nothing is live until you post.`,
      '',
      `**Panel channel:** ${targetId ? `<#${targetId}>` : 'pick one in step 3'}`,
      ...settingsLines(preview, now()),
      `**Roster changes use:** ${rosterTabName()}${switching}`,
      ...(errors.length ? ['', ...errors.map((error) => `⚠️ ${setupWords(error)}`)] : [])
    ].join('\n');
    const editRow = row(...STEP_KINDS.map((kind, index) => button(kind, `${index + 1}. ${SETUP_FORMS[kind].name}`, ButtonStyle.Secondary, { emoji: '✏️' })));
    const components = done
      ? [
        editRow,
        row(
          button('reg_set_post', postLabel, ButtonStyle.Success, { disabled: !plan.ok || !targetId }),
          ...(existing.open ? [button('reg_set_close', 'Close sign-ups', ButtonStyle.Danger)] : []),
          button('reg_set_list', 'See sign-ups'),
          ...(changes.length ? [button('reg_set_undo', 'Undo changes')] : []),
          ...(existing.season ? [button('reg_set_delete', 'Delete season', ButtonStyle.Danger, { emoji: '🗑️' })] : [])
        )
      ]
      : [row(
        button(STEP_KINDS[setup.step], `Next: ${setup.step + 1}. ${SETUP_FORMS[STEP_KINDS[setup.step]].name}`, ButtonStyle.Primary, { emoji: '▶️' }),
        ...(setup.step > 0 ? [button(STEP_KINDS[setup.step - 1], `Edit ${setup.step}. ${SETUP_FORMS[STEP_KINDS[setup.step - 1]].name}`, ButtonStyle.Secondary, { emoji: '✏️' })] : [])
      )];
    return {
      content: notice ? String(notice).slice(0, 2000) : '',
      embeds: [new EmbedBuilder().setTitle(`📝 Registration setup${done ? '' : `: step ${setup.step} of ${STEP_KINDS.length} done`}`).setDescription(description.slice(0, 4096)).setColor(done && !changes.length ? 0x5865f2 : 0xf1c40f)],
      components,
      allowedMentions: noPings
    };
  }

  const SETUP_FORMS = {
    reg_set_main: {
      name: 'Season & dates',
      title: 'Step 1 of 3: Season & dates',
      fields: [
        ['season', 'Season name', { placeholder: 'Crossfire Season 8', max: 60, description: 'A new name starts a new season: sign-ups count from #1 and get new sheet tabs.' }],
        ['opens', 'Sign-ups open at (Eastern time)', { placeholder: 'e.g. 1/5 7pm (blank = open as soon as it is posted)', required: false, max: 60, description: 'Teams see the panel before this; its button turns on at this time.' }],
        ['closes', 'Sign-ups close at (Eastern time)', { placeholder: 'e.g. 1/15 11:59pm, or 1/15 (blank = no end)', required: false, max: 60, description: 'A date alone closes at 11:59 PM that day.' }],
        ['seasonStarts', 'Season starts at (Eastern time)', { placeholder: 'e.g. 1/20 7pm (blank = no switch)', required: false, max: 60, description: "Roster changes switch to this season's Roster Tracking tab then." }],
        ['cap', 'Team cap', { placeholder: 'e.g. 32 (blank = no cap)', required: false, max: 3, description: 'The panel shows Teams paid: X/cap.' }]
      ]
    },
    reg_set_more: {
      name: 'Payment & links',
      title: 'Step 2 of 3: Payment & links',
      fields: [
        ['fee', 'Entry fee, as teams see it', { placeholder: '$200 per team + $8 PayPal fee', required: false }],
        ['paymentLink', 'Payment link', { placeholder: 'https://www.paypal.com/ncp/payment/…', required: false, max: 300, description: 'DMed to each team when staff accept it.' }],
        ['rulesUrl', 'Rules link', { placeholder: 'https://…', required: false, max: 300, description: 'A button on the panel and the form.' }],
        ['vrsUrl', 'VRS standings link', { placeholder: 'https://…', required: false, max: 300, description: 'For the VRS team question.' }],
        ['vrsDate', 'VRS date', { placeholder: 'e.g. 1/5 (blank = no date)', required: false, max: 30, description: 'Teams are asked for their VRS team as of this date.' }]
      ]
    },
    reg_set_sheets: {
      name: 'Sheets & channels',
      title: 'Step 3 of 3: Sheets & channels',
      fields: [
        ['sheetUrl', 'Registration tab (Google Sheet link)', { placeholder: 'https://docs.google.com/spreadsheets/d/…/edit#gid=0', required: false, max: 300, description: 'Open the tab and copy the address bar. Every sign-up is written on it.' }],
        ['teamListUrl', 'Public team list tab (Google Sheet link)', { placeholder: 'https://docs.google.com/spreadsheets/d/…/edit#gid=0', required: false, max: 300, description: 'Every team is listed on it once it submits. A "Registered teams" button on the panel.' }],
        ['rosterUrl', 'Roster changes tab (Google Sheet link)', { placeholder: 'https://docs.google.com/spreadsheets/d/…/edit#gid=…', required: false, max: 300, description: 'Paid teams are added here. Roster changes use it from the season start.' }],
        ['panelChannel', 'Post the Register panel in', { channel: true, description: 'Where captains press Register Your Team.' }],
        ['reviewChannel', 'Staff review sign-ups in', { channel: true, description: 'Accept, Decline and Mark paid happen here.' }]
      ]
    }
  };

  async function setupFormValuesFor(userId) {
    const setup = setups.get(userId);
    const plan = planRegistrationSettings(withDefaults(await getRegistrationSettings()), setup.options, { now: now() });
    return setupFormValues(plan.settings, now());
  }

  // The channel picked in a form's channel menu, or null.
  const pickedChannel = (interaction, id) => {
    try {
      return interaction.fields.getSelectedChannels?.(id)?.first?.()?.id || null;
    } catch {
      return null;
    }
  };

  async function setupAction(interaction, kind) {
    if (!isStaff(interaction.member)) {
      await interaction.reply({ content: 'Only staff can set up registration.', ephemeral: true });
      return;
    }
    const userId = interaction.user.id;
    const setup = setups.get(userId);
    if (!setup) {
      await respond(interaction, { content: 'This setup is out of date (the bot restarted). Run `/cf registration` again.', embeds: [], components: [] });
      return;
    }
    if (SETUP_FORMS[kind]) {
      await interaction.showModal(await setupModal(userId, kind));
      return;
    }
    if (kind === 'reg_set_list') {
      await interaction.reply({ ...(await signUpsPayload()), ephemeral: true });
      return;
    }
    // The first form comes straight from the command, so its answer is a new private message;
    // everything else changes the setup message it came from.
    if (kind.startsWith('reg_setm_') && !interaction.isFromMessage?.()) await interaction.deferReply({ ephemeral: true });
    else await interaction.deferUpdate();
    let notice = null;
    if (kind.startsWith('reg_setm_')) {
      const formKind = kind.replace('reg_setm_', 'reg_set_');
      const fields = (SETUP_FORMS[formKind]?.fields || []).filter(([, , options]) => !options.channel);
      const before = await setupFormValuesFor(userId);
      const typed = Object.fromEntries(fields.map(([id]) => [id, fieldText(interaction, id)]));
      setup.options = { ...setup.options, ...setupOptionsFromForm(before, typed) };
      if (formKind === 'reg_set_sheets') {
        setup.channelId = pickedChannel(interaction, 'panelChannel') || setup.channelId;
        const review = pickedChannel(interaction, 'reviewChannel');
        if (review) setup.options = { ...setup.options, reviewChannelId: review };
      }
      setup.step = Math.max(setup.step, STEP_KINDS.indexOf(formKind) + 1);
    } else if (kind === 'reg_set_undo') {
      setup.options = {};
      setup.channelId = null;
    } else if (kind === 'reg_set_close') {
      notice = await applyClose(userId);
    } else if (kind === 'reg_set_delete') {
      const { settings, count, paid } = await deleteSeasonSummary();
      if (!settings.season) notice = 'There is no season to delete.';
      else {
        await interaction.editReply({
          content: '',
          embeds: [new EmbedBuilder().setTitle(`🗑️ Delete ${settings.season}?`).setColor(0xed4245).setDescription([
            'This takes the season away as if it was never made:',
            `• the Register panel${settings.panelChannelId ? ` in <#${settings.panelChannelId}>` : ''} is deleted`,
            `• ${count ? `all ${count} sign-up${count === 1 ? '' : 's'}${paid ? ` (**${paid} paid**)` : ''} and their review cards are deleted` : 'no teams have signed up'}`,
            "• captains' unfinished forms, the season's name and dates are cleared",
            '',
            "Kept: the fee, links, channels and registration sheet. The season's sheet tabs and any roles already given are not touched.",
            '',
            "**This can't be undone.**"
          ].join('\n'))],
          components: [row(
            button('reg_set_delyes', `Yes, delete ${settings.season}`.slice(0, 80), ButtonStyle.Danger),
            button('reg_set_delno', 'Keep it')
          )],
          allowedMentions: noPings
        });
        return;
      }
    } else if (kind === 'reg_set_delyes') {
      const text = await applyDelete(userId);
      setups.delete(userId);
      await interaction.editReply({ content: text, embeds: [], components: [], allowedMentions: noPings });
      return;
    } else if (kind === 'reg_set_post') {
      const targetId = await panelTarget(setup);
      const channel = targetId ? await client.channels.fetch(targetId).catch(() => null) : null;
      const result = await applyOpen({ userId, options: setup.options, channel, here: targetId === setup.commandChannelId, fromSetup: true });
      notice = result.text;
      if (result.ok) {
        setup.options = {};
        setup.channelId = null;
      }
    }
    await interaction.editReply(await setupPayload(userId, notice));
  }

  async function handleCommand(interaction) {
    return showSetup(interaction);
  }

  async function handleComponent(interaction) {
    const [kind, arg] = String(interaction.customId || '').split(':');
    const index = Number(['reg_slot', 'reg_remove'].includes(kind) ? interaction.values?.[0] : arg);
    if (kind.startsWith('reg_set')) return setupAction(interaction, kind);
    switch (kind) {
      case 'reg_start': return startSignUp(interaction);
      case 'reg_team': return showTeamModal(interaction);
      case 'reg_team_new':
      case 'reg_team_submit': return teamSubmitted(interaction);
      case 'reg_slot':
      case 'reg_edit': return showPlayerModal(interaction, index);
      case 'reg_player': return playerSubmitted(interaction, index);
      case 'reg_p2': return showPlayerModalB(interaction, index);
      case 'reg_player2': return playerPageTwoSubmitted(interaction, index);
      case 'reg_remove': return removePlayer(interaction, index);
      case 'reg_back': return backToForm(interaction);
      case 'reg_review': return showFinalModal(interaction);
      case 'reg_final': return finalSubmitted(interaction);
      case 'reg_discard': return confirmDiscard(interaction);
      case 'reg_testfill': return testFill(interaction);
      case 'reg_questions': return showPlayerQuestions(interaction);
      case 'reg_paste': return showPasteModal(interaction);
      case 'reg_pasted': return pastedAnswers(interaction);
      case 'reg_discardyes': return discard(interaction);
      case 'reg_withdraw': return confirmWithdraw(interaction, arg);
      case 'reg_withdrawyes': return withdraw(interaction, arg);
      case 'reg_keep': return keep(interaction, arg);
      case 'reg_accept': return staffMove(interaction, 'accept', arg);
      case 'reg_paid': return staffMove(interaction, 'paid', arg);
      case 'reg_reopen': return staffMove(interaction, 'reopen', arg);
      case 'reg_decline': return showDeclineModal(interaction, arg);
      case 'reg_declined': return declineSubmitted(interaction, arg);
      default: return undefined;
    }
  }

  return { handleCommand, handleComponent, memberJoined, refreshPanel, tick, start, openSeason };
}
