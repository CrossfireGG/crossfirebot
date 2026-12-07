// Team registration in Discord (the rules, sheet rows and texts are in registration.js):
//   the panel      a message in the register channel (staff post it once a season with
//                  `/cf registration action:open`); its "Register Your Team" button opens the form.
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
  UserSelectMenuBuilder
} from 'discord.js';

import { faceitNicknameFromUrl, playerFromFaceit, validateNewPlayer } from './rosterChange.js';
import { countryFromText } from './countries.js';
import { readPng } from './pngImage.js';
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
  draftMissing,
  draftProblems,
  emptyDraft,
  LOGO_RULE,
  logoFileName,
  logoImageProblems,
  logoProblem,
  discordTime,
  panelCard,
  parseBirthDate,
  paymentNote,
  planRegistrationSettings,
  playerConflicts,
  playersMissingFromFaceitTeam,
  readHltvOrBirth,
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
  setupFormValues,
  setupOptionsFromForm,
  slotLabel,
  teamDetailsDone,
  validateEmail,
  validateTeam,
  wizardView
} from './registration.js';
import {
  appendAuditLog,
  createRegistrationRecord,
  getRegistration,
  getRegistrationDraft,
  getRegistrationSettings,
  listRegistrations,
  saveRegistrationSettings,
  updateRegistration,
  updateRegistrationDraft
} from './store.js';

const noPings = { parse: [] };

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
  const pickedUser = (interaction, id) => {
    try {
      return interaction.fields.getSelectedUsers(id)?.first() || null;
    } catch {
      return null;
    }
  };

  async function respond(interaction, payload) {
    if (interaction.deferred || interaction.replied) return interaction.editReply(payload);
    if (interaction.isMessageComponent?.()) return interaction.update(payload);
    return interaction.reply({ ...payload, ephemeral: true });
  }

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

  function panelPayload(settings, counts) {
    const card = panelCard(settings, counts, now());
    const embed = new EmbedBuilder().setTitle(card.title).setDescription(card.description).setColor(card.color).setFooter({ text: card.footer });
    if (card.fields.length) embed.addFields(card.fields);
    return {
      embeds: [embed],
      components: [row(button('reg_start', card.buttonLabel, ButtonStyle.Primary, { disabled: !card.open }), ...linkButtons(settings))],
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

  // Once a minute: the panel turns on at the opening time and off after the close date.
  async function tick() {
    const settings = await getRegistrationSettings();
    if (!settings.season || !settings.panelMessageId) return;
    if (panelState(settings) !== shownState) await refreshPanel(settings);
    armOpenTimer(settings);
  }

  function start() {
    if (clock) return;
    tick().catch((error) => console.error('[Registration] Panel check failed:', error?.message || error));
    clock = setInterval(() => tick().catch((error) => console.error('[Registration] Panel check failed:', error?.message || error)), 60_000);
    clock.unref?.();
  }

  // Rules and VRS standings as link buttons: always clickable, on the message and the form.
  function linkButtons(settings) {
    return registrationLinks(settings).map((link) => new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(link.label).setURL(link.url));
  }

  // Keeps the panel's "Teams paid" count and its open/closed state current.
  async function refreshPanel(settings = null) {
    const current = settings || await getRegistrationSettings();
    const message = await fetchMessage(current.panelChannelId, current.panelMessageId);
    if (!message) return;
    const counts = registrationCounts(await listRegistrations({ season: current.season }), current.season);
    const showing = panelState(current);
    await message.edit(panelPayload(current, counts))
      .then(() => { shownState = showing; })
      .catch((error) => console.error('[Registration] Panel update failed:', error?.message || error));
  }

  // --- The captain's form -----------------------------------------------------------------------

  function wizardPayload(draft, settings, notice = null) {
    const view = wizardView(draft, settings);
    const embed = new EmbedBuilder().setTitle(view.title).setDescription(view.description).setColor(view.complete ? 0x2ecc71 : 0x5865f2);
    const components = [row(new StringSelectMenuBuilder().setCustomId('reg_slot').setPlaceholder('Add or edit a player…').addOptions(view.slotOptions))];
    if (view.checkOptions.length) {
      components.push(row(new StringSelectMenuBuilder().setCustomId('reg_check').setPlaceholder("Check or fix a player's IGN, nationality, SteamID64…").addOptions(view.checkOptions)));
    }
    if (view.removeOptions.length) {
      components.push(row(new StringSelectMenuBuilder().setCustomId('reg_remove').setPlaceholder('Remove a player…').addOptions(view.removeOptions)));
    }
    components.push(row(
      button('reg_team', view.teamDone ? 'Edit team details' : 'Team details', view.teamDone ? ButtonStyle.Secondary : ButtonStyle.Primary),
      button('reg_review', 'Review & submit', ButtonStyle.Success, { disabled: !view.startersIn }),
      button('reg_discard', 'Discard', ButtonStyle.Danger),
      ...linkButtons(settings)
    ));
    return { content: notice ? String(notice).slice(0, 2000) : '', embeds: [embed], components, allowedMentions: noPings };
  }

  function fixPayload(index, lines, pending = null) {
    const buttons = [button(`reg_edit:${index}`, 'Fix the details', ButtonStyle.Primary)];
    if (pending?.needs && Object.values(pending.needs).some(Boolean)) buttons.push(button(`reg_p2:${index}`, 'Fix page 2', ButtonStyle.Primary));
    buttons.push(button('reg_back', 'Back to the form'));
    return {
      content: [`**${slotLabel(index)}**: some details need fixing.`, ...lines, '', 'Your answers are kept.'].join('\n').slice(0, 2000),
      embeds: [],
      components: [row(...buttons)],
      allowedMentions: noPings
    };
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
    // A new sign-up goes straight to the team form; one already started shows where it's at.
    if (!teamDetailsDone(draft.team || {})) {
      const title = `${settings.season} Registration`;
      await interaction.showModal(teamModal(draft.team || {}, 'reg_team_new', title.length <= 45 ? title : 'Team registration'));
      return;
    }
    await interaction.reply({ ...wizardPayload(draft, settings), ephemeral: true });
  }

  async function showTeamModal(interaction) {
    const context = await formContext(interaction);
    if (!context) return;
    await interaction.showModal(teamModal(context.draft.team || {}, 'reg_team_submit'));
  }

  // reg_team_new: opened from the Register button (the answer is a new private message);
  // reg_team_submit: from the captain's form (the answer replaces it).
  function teamModal(team, customId, title = 'Team details') {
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
      textInput('vrs', 'VRS team', { value: team.vrs, placeholder: 'N/A', description: "Your team's name in the VRS standings (see the VRS standings button), or N/A if not ranked." }),
      logo
    );
  }

  // Checks the logo (a PNG, 1000 × 1000, transparent background), then saves it in Drive through the
  // sheet script: { ok, id, url } | { ok: false, problems: [what to fix] } | { ok: false, error }.
  async function saveLogo(file, season, teamName) {
    try {
      const response = await fetch(file.url);
      if (!response.ok) return { ok: false, error: `couldn't download it (HTTP ${response.status})` };
      const bytes = Buffer.from(await response.arrayBuffer());
      const problems = logoImageProblems(readPng(bytes));
      if (problems.length) return { ok: false, problems };
      return await scheduleSheet.saveRegistrationLogo({
        fileName: logoFileName(season, teamName),
        mimeType: 'image/png',
        base64: bytes.toString('base64'),
        folderName: config.registrationLogoFolder
      });
    } catch (error) {
      return { ok: false, error: error?.message || String(error) };
    }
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

  // A player form shows what was typed last (a pending, unfinished entry), else the saved player.
  function playerValues(draft, index) {
    if (draft.pending?.index === index) return draft.pending;
    const player = draft.players?.[index];
    return player ? { faceitInput: player.faceit, pickedId: player.discordId, fullName: player.fullName, hltvInput: player.hltv || birthDateText(player.dob), twitterInput: player.twitter } : {};
  }

  async function showPlayerModal(interaction, index) {
    if (!slotLabel(index)) return;
    const context = await formContext(interaction);
    if (!context) return;
    const values = playerValues(context.draft, index);
    const picker = new UserSelectMenuBuilder().setCustomId('discordUser').setRequired(true).setMinValues(1).setMaxValues(1);
    if (values.pickedId) picker.setDefaultUsers(values.pickedId);
    await interaction.showModal(new ModalBuilder()
      .setCustomId(`reg_player:${index}`)
      .setTitle(`${slotLabel(index)} · ${context.draft.team?.name || 'your team'}`.slice(0, 45))
      .addLabelComponents(
        textInput('faceit', 'FACEIT profile link', { value: values.faceitInput, placeholder: 'https://www.faceit.com/en/players/…', max: 200, description: 'Their IGN, SteamID64 and nationality are filled in from FACEIT.' }),
        new LabelBuilder().setLabel('Discord account').setDescription('They must be in this server.').setUserSelectMenuComponent(picker),
        textInput('fullName', 'Full name', { value: values.fullName, placeholder: 'First and last name' }),
        // One box for both (a form holds only five questions): an HLTV link, or a date of birth.
        textInput('hltv', 'HLTV link or date of birth', { value: values.hltvInput ?? values.hltv, placeholder: 'https://www.hltv.org/player/… or 03/14/2007', max: 200, description: 'No HLTV profile? Type their date of birth instead (MM/DD/YYYY).' }),
        textInput('twitter', 'Twitter / X (optional)', { value: values.twitterInput, placeholder: '@handle or link', required: false })
      ));
  }

  async function playerSubmitted(interaction, index) {
    await interaction.deferUpdate();
    if (!slotLabel(index)) return;
    const context = await formContext(interaction);
    if (!context) return;
    const userId = interaction.user.id;
    const user = pickedUser(interaction, 'discordUser');
    // What was typed on page 2 before: from the unfinished entry, or the saved player being edited.
    const saved = context.draft.players?.[index];
    const previous = context.draft.pending?.index === index
      ? { ...context.draft.pending, checking: false }
      : saved ? { nationality: saved.nationality, steamId: saved.steamId } : {};
    const pending = {
      ...previous,
      index,
      faceitInput: fieldText(interaction, 'faceit'),
      fullName: fieldText(interaction, 'fullName'),
      hltvInput: fieldText(interaction, 'hltv'),
      twitterInput: optionalText(fieldText(interaction, 'twitter')),
      pickedId: user?.id || null,
      pickedName: user?.username || null
    };
    // The "HLTV link or date of birth" box: one or the other.
    const answer = readHltvOrBirth(pending.hltvInput, now());
    Object.assign(pending, { hltv: answer.hltv, dob: answer.dob });
    const fix = async (lines) => {
      await saveDraft(userId, (draft) => ({ ...draft, pending }));
      await interaction.editReply(fixPayload(index, lines.map((line) => `• ${line}`), pending));
    };
    const nickname = faceitNicknameFromUrl(pending.faceitInput);
    const problems = [
      !user ? 'Pick their Discord account. Everyone on the roster must be in this server.' : user.bot ? "That's a bot. Pick the player's own Discord account." : null,
      nickname ? null : "That FACEIT link isn't a player profile. It should look like `https://www.faceit.com/en/players/<name>`.",
      answer.ok ? null : answer.error
    ].filter(Boolean);
    if (problems.length) return fix(problems);
    let found = null;
    let faceitDown = !faceit;
    if (faceit) {
      try {
        found = playerFromFaceit(await faceit.getPlayerByNickname(nickname));
      } catch {
        faceitDown = true;
      }
    }
    if (!found && !faceitDown) return fix([`There's no FACEIT player called **${nickname}**. Check the link (open it in a browser to be sure).`]);
    if (found) {
      Object.assign(pending, { alias: found.alias, steamId: found.steamId || previous.steamId || '', nationality: found.nationality || previous.nationality || '', faceit: found.faceit, fromFaceit: true });
    } else {
      Object.assign(pending, { faceit: pending.faceitInput, fromFaceit: false });
    }
    pending.needs = found
      ? { alias: false, nationality: !found.nationality, steamId: !found.steamId }
      : { alias: true, nationality: true, steamId: true };
    await saveDraft(userId, (draft) => ({ ...draft, pending }));
    if (Object.values(pending.needs).some(Boolean)) {
      const why = [
        found ? `Found **${found.alias}** on FACEIT${found.nationality ? ` (${found.nationality})` : ''}.` : "Couldn't reach FACEIT, so type their IGN, nationality and SteamID64.",
        found && !found.steamId ? 'Their FACEIT has no Steam account linked, so type their SteamID64 (paste their Steam profile link into https://steamid.io to find it).' : null,
        found && !found.nationality ? 'FACEIT has no country for them, so type their nationality.' : null
      ].filter(Boolean);
      await interaction.editReply({ content: why.join('\n'), embeds: [], components: [row(button(`reg_p2:${index}`, 'Next', ButtonStyle.Primary), button('reg_back', 'Back to the form'))], allowedMentions: noPings });
      return;
    }
    await finishPlayer(interaction, context.settings, index);
  }

  async function showPlayerModalB(interaction, index) {
    const context = await formContext(interaction);
    if (!context) return;
    const pending = context.draft.pending;
    const modal = pending?.index === index ? pageTwoModal(index, pending) : null;
    if (!modal) {
      await interaction.update(wizardPayload(context.draft, context.settings, 'That step expired. Pick the player again.'));
      return;
    }
    await interaction.showModal(modal);
  }

  // Page 2 of a player: what FACEIT couldn't give (a new player), or all of what it gave, to check
  // and correct (a saved player, from "Check or fix"). null when there's nothing to ask.
  function pageTwoModal(index, pending) {
    const needs = pending.needs || {};
    const checking = Boolean(pending.checking);
    const hint = checking ? "From FACEIT. Change it only if it's wrong." : null;
    const fields = [];
    if (needs.alias) fields.push(textInput('alias', 'In-game name (IGN)', { value: pending.alias, max: 64, description: hint }));
    if (needs.nationality) fields.push(textInput('nationality', 'Nationality', { value: pending.nationality, placeholder: 'e.g. United States', max: 60, description: `${checking ? 'From FACEIT. ' : ''}Full country name. "USA" or "American" is saved as United States.` }));
    if (needs.steamId) fields.push(textInput('steamId', 'SteamID64', { value: pending.steamId, placeholder: '7656119xxxxxxxxxx', max: 25, description: `${checking ? 'From FACEIT. ' : ''}Paste their Steam profile link into steamid.io to find it.` }));
    if (!fields.length) return null;
    const title = checking ? `${slotLabel(index)}: check their details` : `${slotLabel(index)}: a few more details`;
    return new ModalBuilder().setCustomId(`reg_player2:${index}`).setTitle(title.slice(0, 45)).addLabelComponents(...fields);
  }

  // "Check or fix": a saved player's IGN, nationality and SteamID64 in a form to correct. Saving goes
  // through the same checks as a new player (formats, and not on another roster).
  async function showCheckModal(interaction, index) {
    if (!slotLabel(index)) return;
    const context = await formContext(interaction);
    if (!context) return;
    const player = context.draft.players?.[index];
    if (!player) {
      await interaction.update(wizardPayload(context.draft, context.settings, `${slotLabel(index)} is empty now.`));
      return;
    }
    const pending = {
      index,
      faceitInput: player.faceit,
      faceit: player.faceit,
      pickedId: player.discordId,
      pickedName: player.discord || null,
      fullName: player.fullName,
      hltv: player.hltv,
      twitterInput: player.twitter,
      alias: player.alias,
      nationality: player.nationality,
      steamId: player.steamId,
      hltvInput: player.hltv || birthDateText(player.dob),
      dob: player.dob || '',
      fromFaceit: Boolean(player.fromFaceit),
      needs: { alias: true, nationality: true, steamId: true },
      checking: true
    };
    await saveDraft(interaction.user.id, (draft) => ({ ...draft, pending }));
    await interaction.showModal(pageTwoModal(index, pending));
  }

  async function playerPageTwoSubmitted(interaction, index) {
    await interaction.deferUpdate();
    const context = await formContext(interaction);
    if (!context) return;
    const typed = {};
    for (const id of ['alias', 'nationality', 'steamId']) {
      try {
        typed[id] = String(interaction.fields.getTextInputValue(id) ?? '').trim();
      } catch {
        // Not on this page.
      }
    }
    const draft = await saveDraft(interaction.user.id, (current) => {
      if (current.pending?.index !== index) return current;
      // Changed by hand: no longer "from FACEIT" ("USA" for "United States" is no change).
      const same = (id, a, b) => (id === 'nationality' ? (countryFromText(a) || a) === (countryFromText(b) || b) : a === b);
      const changed = Boolean(current.pending.checking) && Object.entries(typed).some(([id, value]) => !same(id, value, String(current.pending[id] || '')));
      return { ...current, pending: { ...current.pending, ...typed, fromFaceit: Boolean(current.pending.fromFaceit) && !changed } };
    });
    if (draft?.pending?.index !== index) {
      await interaction.editReply(wizardPayload(draft || context.draft, context.settings, 'That step expired. Pick the player again.'));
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
      hltv: pending.hltv,
      steamId: pending.steamId,
      nationality: pending.nationality,
      twitter: pending.twitterInput,
      discordId: pending.pickedId,
      discord: pending.pickedName || ''
    }, { hltvOptional: true });
    // No HLTV profile: a date of birth instead.
    const birth = checked.player.hltv ? null : parseBirthDate(pending.dob, now());
    const errors = [...checked.errors, ...(birth && !birth.ok ? [birth.error] : [])];
    if (errors.length) {
      await interaction.editReply(fixPayload(index, errors.map((error) => `• ${error}`), pending));
      return;
    }
    const conflicts = playerConflicts(checked.player, {
      draftPlayers: draft.players || [],
      index,
      registrations: await listRegistrations({ season: settings.season }),
      season: settings.season
    });
    if (conflicts.length) {
      await interaction.editReply(fixPayload(index, [`**${checked.player.alias}** can only be on one roster:`, ...conflictLines(conflicts)], pending));
      return;
    }
    const player = { ...checked.player, dob: birth?.iso || '', fromFaceit: Boolean(pending.fromFaceit) };
    const saved = await saveDraft(userId, (current) => {
      const players = [...(current.players || [])];
      players[index] = player;
      return { ...current, players, pending: null };
    });
    const details = `IGN **${player.alias}** · **${player.nationality}** · SteamID64 \`${player.steamId}\``;
    const born = player.dob ? ` · no HLTV, born **${birthDateText(player.dob)}**` : '';
    const notice = pending.checking
      ? `✅ **${slotLabel(index)}:** ${player.alias} (${player.fullName}) · saved: ${details}${born}`
      : [
          `✅ **${slotLabel(index)}:** ${player.alias} (${player.fullName})${born}`,
          player.fromFaceit ? `From FACEIT: ${details}. Something wrong? Fix it with **Check or fix a player's IGN, nationality, SteamID64** below.` : null
        ].filter(Boolean).join('\n');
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
    const captain = new UserSelectMenuBuilder().setCustomId('captain').setRequired(false).setMinValues(0).setMaxValues(1);
    if (draft.captainId && draft.captainId !== interaction.user.id) captain.setDefaultUsers(draft.captainId);
    const agree = new CheckboxGroupBuilder().setCustomId('agree').setRequired(true).setMinValues(2).setMaxValues(2).addOptions(agreementOptions(settings));
    await interaction.showModal(new ModalBuilder().setCustomId('reg_final').setTitle('Submit your registration').addLabelComponents(
      textInput('contactEmail', 'Email address', { value: draft.contactEmail, placeholder: 'you@example.com', description: 'Where staff can reach the team. Only staff see it.' }),
      textInput('paypalEmail', 'PayPal email for payout', { value: draft.paypalEmail, placeholder: 'paypal@example.com', description: 'Prize money is paid to this PayPal. Only staff see it.' }),
      new LabelBuilder().setLabel('Team captain').setDescription("Leave it empty if that's you.").setUserSelectMenuComponent(captain),
      new LabelBuilder().setLabel('Before you submit').setCheckboxGroupComponent(agree)
    ));
  }

  async function finalSubmitted(interaction) {
    await interaction.deferUpdate();
    const context = await formContext(interaction);
    if (!context) return;
    const { settings } = context;
    const captain = pickedUser(interaction, 'captain');
    let agreed = [];
    try {
      agreed = interaction.fields.getCheckboxGroup('agree') || [];
    } catch {
      agreed = [];
    }
    const contactEmail = fieldText(interaction, 'contactEmail');
    const paypalEmail = fieldText(interaction, 'paypalEmail');
    const draft = await saveDraft(interaction.user.id, (current) => ({ ...current, contactEmail, paypalEmail, captainId: captain?.id || null }));
    const problems = [];
    if (!validateEmail(contactEmail)) problems.push("• The email address doesn't look right.");
    if (!validateEmail(paypalEmail)) problems.push("• The PayPal email doesn't look right.");
    if (captain?.bot) problems.push("• The team captain can't be a bot.");
    if (!['rules', 'fee'].every((value) => agreed.includes(value))) problems.push('• Tick both boxes to submit.');
    if (problems.length) {
      await interaction.editReply(wizardPayload(draft, settings, ['Not submitted yet:', ...problems, '', 'Press **Review & submit** to fix it. Your answers are kept.'].join('\n')));
      return;
    }
    await submit(interaction, settings, draft, captain || interaction.user);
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
    const captainTold = await dm(registration.captainId, captainMessage('submitted', registration, settings));
    if (registration.registrantId !== registration.captainId) await dm(registration.registrantId, captainMessage('submitted', registration, settings));
    await interaction.editReply({
      content: [
        `✅ **${registration.team.name}** is registered for **${registration.season}** (#${registration.number}) and is on the waitlist.`,
        `Staff will review it. When your team is accepted, the payment link is DMed to ${registration.captainId === userId ? 'you' : `<@${registration.captainId}>`}.`,
        captainTold ? null : "⚠️ I couldn't DM the captain. Turn on DMs from server members, or the payment link can't reach you.",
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
  function seasonSheet(season) {
    return {
      spreadsheetId: config.registrationSpreadsheetId,
      publicSpreadsheetId: config.registrationPublicSpreadsheetId || config.registrationSpreadsheetId,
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
      const target = seasonSheet(current.season);
      const block = registrationBlock(current, { linkLabel: target.linkLabel });
      return scheduleSheet.syncRegistration({
        spreadsheetId: target.spreadsheetId,
        sheetName: target.tabs.registrations,
        key: block.key,
        keyColumn: block.keyColumn,
        rows: block.rows,
        logLine: event ? registrationLogLine(current, event) : '',
        publicSpreadsheetId: target.publicSpreadsheetId,
        publicSheetName: target.tabs.public,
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

  async function giveCaptainRole(registration) {
    const guildId = registration.guildId || config.discordGuildId;
    const guild = client.guilds.cache.get(guildId) || await client.guilds.fetch(guildId).catch(() => null);
    if (!guild) return "⚠️ Couldn't find the server, so the Team Captain role wasn't given.";
    await guild.roles.fetch().catch(() => null);
    const roleName = String(config.teamCaptainRoleName || '').toLowerCase();
    const role = (config.teamCaptainRoleId && guild.roles.cache.get(config.teamCaptainRoleId))
      || guild.roles.cache.find((entry) => roleName && entry.name.toLowerCase() === roleName) || null;
    if (!role) return "⚠️ No Team Captain role was found, so it wasn't given.";
    const member = await guild.members.fetch(registration.captainId).catch(() => null);
    if (!member) return `⚠️ <@${registration.captainId}> isn't in the server, so they didn't get **${role.name}**.`;
    if (member.roles.cache.has(role.id)) return `🎭 <@${member.id}> already has **${role.name}**.`;
    const ok = await member.roles.add(role, `Registration ${registration.id} paid`).then(() => true).catch(() => false);
    return ok ? `🎭 Gave <@${member.id}> **${role.name}**.` : `⚠️ Couldn't give <@${member.id}> **${role.name}** (the bot's role must be above it).`;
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
      await interaction.reply({ content: 'Set the payment link first: `/cf registration action:open payment_link:<link>`. Accepting a team DMs it to the captain.', ephemeral: true });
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
    const captain = `<@${registration.captainId}>`;
    const lines = [];
    if (action === 'accept') {
      const sent = await dm(registration.captainId, captainMessage('accepted', registration, settings));
      lines.push(sent
        ? `✅ Accepted ${name}. ${captain} was DMed the payment link.`
        : `✅ Accepted ${name}, but I couldn't DM ${captain} (their DMs are closed). Send them the payment link yourself: ${settings.paymentLink}, and ask them to put \`${paymentNote(registration)}\` in the PayPal note.`);
      const counts = registrationCounts(await listRegistrations({ season: registration.season }), registration.season);
      if (settings.cap && counts.accepted + counts.paid > settings.cap) lines.push(`⚠️ That makes ${counts.accepted + counts.paid} accepted or paid teams; the cap is ${settings.cap}.`);
    }
    if (action === 'paid') {
      // The season's own Roster Tracking tab (made from Roster Tracking if it isn't there yet).
      const target = seasonSheet(registration.season);
      const tab = target.tabs.roster;
      const roster = await scheduleSheet.addRosterTeam({
        spreadsheetId: target.spreadsheetId,
        sheetName: tab,
        templateSpreadsheetId: target.templateSpreadsheetId,
        templateSheetName: target.templateSheetName,
        team: rosterTeamFromRegistration(registration),
        linkLabel: target.linkLabel
      }).catch((error) => ({ ok: false, error: error?.message || String(error) }));
      lines.push(roster.ok
        ? roster.existing
          ? `📋 ${name} was already on the ${tab} tab (row ${roster.headerRow}), so it was left as it is.`
          : `📋 Added ${name} to the ${tab} tab (row ${roster.headerRow}).`
        : `⚠️ Couldn't add ${name} to the ${tab} tab: ${roster.error}. Add it by hand.`);
      registration = (await updateRegistration(id, (current) => ({
        ...current,
        roster: { ok: Boolean(roster.ok), headerRow: roster.headerRow ?? null, existing: Boolean(roster.existing), error: roster.ok ? null : roster.error || 'unknown error' }
      }))).registration || registration;
      lines.push(await giveCaptainRole(registration));
      const sent = await dm(registration.captainId, captainMessage('paid', registration, settings));
      lines.push(sent ? `💰 ${captain} was told the payment is in.` : `⚠️ Couldn't DM ${captain} that the payment is in.`);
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
    const sent = await dm(result.registration.captainId, captainMessage('declined', result.registration, settings));
    const registration = await syncSheet(result.registration, 'decline');
    await interaction.editReply(cardPayload(registration));
    await refreshPanel(settings);
    await appendAuditLog({ type: 'registration_decline', actorId: interaction.user.id, registrationId: id, team: registration.team?.name }).catch(() => null);
    await interaction.followUp({ content: `❌ Declined **${registration.team?.name}**.${sent ? ' The captain was DMed.' : " I couldn't DM the captain."}`, ephemeral: true });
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

  // The options typed with /cf registration (the ones left out are null).
  function commandOptions(interaction) {
    return {
      season: interaction.options.getString('season'),
      fee: interaction.options.getString('fee'),
      paymentLink: interaction.options.getString('payment_link'),
      opens: interaction.options.getString('opens'),
      closes: interaction.options.getString('closes'),
      cap: interaction.options.getInteger('cap'),
      reviewChannelId: interaction.options.getChannel('review_channel')?.id || null,
      rulesUrl: interaction.options.getString('rules'),
      vrsUrl: interaction.options.getString('vrs_standings')
    };
  }

  async function openRegistration(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const result = await applyOpen({ userId: interaction.user.id, options: commandOptions(interaction), channel: interaction.channel, here: true });
    await interaction.editReply(result.text);
  }

  // Saves the settings (only the options given change), posts the panel in `channel` (or updates
  // it there, or moves it there) and makes the season's sheet tabs. Used by `action:open` and by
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
    const counts = registrationCounts(await listRegistrations({ season: settings.season }), settings.season);
    const payload = panelPayload(settings, counts);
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
    const target = seasonSheet(season);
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

  async function closeRegistration(interaction) {
    await interaction.deferReply({ ephemeral: true });
    await interaction.editReply(await applyClose(interaction.user.id));
  }

  async function applyClose(userId) {
    const existing = await getRegistrationSettings();
    if (!existing.season || !existing.open) return "Registration isn't open.";
    const settings = await saveRegistrationSettings({ open: false, closedBy: userId, closedAt: nowIso() });
    armOpenTimer(settings);
    await refreshPanel(settings);
    await appendAuditLog({ type: 'registration_closed', actorId: userId, season: settings.season }).catch(() => null);
    return `🔒 **${settings.season}** registration is closed: the panel's button is off. Staff can still accept, decline and mark teams paid. To open it again, run \`/cf registration\` and press **Post the panel**.`;
  }

  async function showStatus(interaction) {
    await interaction.deferReply({ ephemeral: true });
    await interaction.editReply(await signUpsPayload());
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
        ...entries.slice(0, 30).map((entry) => `#${entry.number} ${entry.team?.name} · <@${entry.captainId}>${cardLink(entry)}`),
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

  // --- The setup form and panel: /cf registration on its own ------------------------------------
  // `/cf registration` pops up one form with what changes each season (season, fee, payment link,
  // opening time, close date), filled in with what's set. Sending it shows the setup panel: the
  // summary, two menus for the channels (kept from last time), More options (cap, rules, VRS) and
  // Post, which puts it all live. Changes wait here, per person, until Post (or a bot restart).
  // A Discord form holds five boxes at most, hence the second form.
  const setups = new Map(); // userId -> { options, channelId, commandChannelId }

  async function showSetup(interaction) {
    // Options typed with the command start the setup off.
    const typed = Object.fromEntries(Object.entries(commandOptions(interaction)).filter(([, value]) => value != null));
    setups.set(interaction.user.id, { options: typed, channelId: null, commandChannelId: interaction.channelId || interaction.channel?.id || null });
    await interaction.showModal(await setupModal(interaction.user.id, 'reg_set_main'));
  }

  async function setupModal(userId, kind) {
    const form = SETUP_FORMS[kind];
    const values = await setupFormValuesFor(userId);
    return new ModalBuilder().setCustomId(kind.replace('reg_set_', 'reg_setm_')).setTitle(form.title).addLabelComponents(
      ...form.fields.map(([id, label, options]) => textInput(id, label, { ...options, value: values[id] }))
    );
  }

  // The settings' messages name the /cf options; the setup panel names its boxes and menus.
  const SETUP_WORDS = [
    ['`season:`', 'the season name'], ['`review_channel:`', 'the review channel (the second menu)'], ['`opens:`', '**Sign-ups open at**'],
    ['`closes:`', '**Last day to register**'], ['`payment_link:`', '**Payment link**'], ['`rules:`', '**Rules link**'], ['`vrs_standings:`', '**VRS standings link**']
  ];
  const setupWords = (text) => SETUP_WORDS.reduce((out, [from, to]) => out.split(from).join(to), String(text));

  async function setupPayload(userId, notice = null) {
    const setup = setups.get(userId);
    const existing = await getRegistrationSettings();
    const before = withDefaults(existing);
    const plan = planRegistrationSettings(before, setup.options, { now: now() });
    const preview = plan.settings;
    const targetId = setup.channelId || existing.panelChannelId || setup.commandChannelId;
    const live = registrationState(existing, now());
    const samePlace = Boolean(existing.panelMessageId) && targetId === existing.panelChannelId;
    const postLabel = existing.open && samePlace ? 'Update the panel' : existing.open && existing.panelMessageId ? 'Move the panel there' : 'Post the panel';
    const changes = settingsChanges(before, preview);
    if (existing.panelMessageId && targetId !== existing.panelChannelId) changes.push('panel channel');
    const liveLine = !existing.season
      ? '**Live now:** nothing yet: registration has never been opened.'
      : `**Live now:** ${existing.season} · ${live.open ? 'open' : live.upcoming ? `opens ${discordTime(live.opensMs)}` : 'closed'}${existing.panelChannelId ? ` · panel in <#${existing.panelChannelId}>` : ''}`;
    const description = [
      liveLine,
      changes.length
        ? `✏️ **Changed here, not live yet:** ${changes.join(', ')}. Press **${postLabel}** to put them live.`
        : `Change anything with the menus and buttons below, then press **${postLabel}**.`,
      '',
      `**Panel channel:** ${targetId ? `<#${targetId}>` : 'pick one below'}`,
      ...settingsLines(preview, now()),
      ...(plan.errors.length ? ['', ...plan.errors.map((error) => `⚠️ ${setupWords(error)}`)] : [])
    ].join('\n');
    const channelMenu = (id, placeholder, current) => {
      const menu = new ChannelSelectMenuBuilder().setCustomId(id).setPlaceholder(placeholder).setChannelTypes(ChannelType.GuildText);
      if (current) menu.setDefaultChannels([current]);
      return row(menu);
    };
    return {
      content: notice ? String(notice).slice(0, 2000) : '',
      embeds: [new EmbedBuilder().setTitle('📝 Registration setup').setDescription(description.slice(0, 4096)).setColor(changes.length ? 0xf1c40f : 0x5865f2)],
      components: [
        channelMenu('reg_set_where', 'Post the Register panel in…', targetId),
        channelMenu('reg_set_review', 'Staff review sign-ups in…', preview.reviewChannelId),
        row(
          button('reg_set_main', 'Edit season, fee & dates', ButtonStyle.Primary, { emoji: '📝' }),
          button('reg_set_more', 'More: cap, rules, VRS', ButtonStyle.Secondary, { emoji: '⚙️' })
        ),
        row(
          button('reg_set_post', postLabel, ButtonStyle.Success, { disabled: !plan.ok || !targetId }),
          ...(existing.open ? [button('reg_set_close', 'Close sign-ups', ButtonStyle.Danger)] : []),
          button('reg_set_list', 'See sign-ups'),
          ...(changes.length ? [button('reg_set_undo', 'Undo changes')] : [])
        )
      ],
      allowedMentions: noPings
    };
  }

  const SETUP_FORMS = {
    reg_set_main: {
      title: 'Registration setup',
      fields: [
        ['season', 'Season name', { placeholder: 'Crossfire Season 8', max: 60, description: 'A new name starts a new season: sign-ups count from #1 and get new sheet tabs.' }],
        ['fee', 'Entry fee, as teams see it', { placeholder: '$200 per team + $8 PayPal fee', required: false }],
        ['paymentLink', 'Payment link', { placeholder: 'https://www.paypal.com/ncp/payment/…', required: false, max: 300, description: 'DMed to each team when staff accept it.' }],
        ['opens', 'Sign-ups open at (Eastern time)', { placeholder: 'e.g. 1/5 7pm (blank = open as soon as it is posted)', required: false, max: 60, description: 'Teams see the panel before this; its button turns on at this time.' }],
        ['closes', 'Last day to register', { placeholder: 'e.g. 1/15 (blank = no end date)', required: false, max: 30, description: 'Sign-ups stop at the end of this day, Eastern time.' }]
      ]
    },
    reg_set_more: {
      title: 'More options',
      fields: [
        ['cap', 'Team cap', { placeholder: 'e.g. 32 (blank = no cap)', required: false, max: 3, description: 'The panel shows Teams paid: X/cap.' }],
        ['rulesUrl', 'Rules link', { placeholder: 'https://…', required: false, max: 300, description: 'A button on the panel and the form.' }],
        ['vrsUrl', 'VRS standings link', { placeholder: 'https://…', required: false, max: 300, description: 'For the VRS team question.' }]
      ]
    }
  };

  async function setupFormValuesFor(userId) {
    const setup = setups.get(userId);
    const plan = planRegistrationSettings(withDefaults(await getRegistrationSettings()), setup.options, { now: now() });
    return setupFormValues(plan.settings, now());
  }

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
    // everything else changes the setup panel it came from.
    if (kind.startsWith('reg_setm_') && !interaction.isFromMessage?.()) await interaction.deferReply({ ephemeral: true });
    else await interaction.deferUpdate();
    let notice = null;
    if (kind.startsWith('reg_setm_')) {
      const fields = SETUP_FORMS[kind.replace('reg_setm_', 'reg_set_')]?.fields || [];
      const before = await setupFormValuesFor(userId);
      const typed = Object.fromEntries(fields.map(([id]) => [id, fieldText(interaction, id)]));
      setup.options = { ...setup.options, ...setupOptionsFromForm(before, typed) };
    } else if (kind === 'reg_set_where') {
      setup.channelId = interaction.values?.[0] || null;
    } else if (kind === 'reg_set_review') {
      if (interaction.values?.[0]) setup.options = { ...setup.options, reviewChannelId: interaction.values[0] };
    } else if (kind === 'reg_set_undo') {
      setup.options = {};
      setup.channelId = null;
    } else if (kind === 'reg_set_close') {
      notice = await applyClose(userId);
    } else if (kind === 'reg_set_post') {
      const existing = await getRegistrationSettings();
      const targetId = setup.channelId || existing.panelChannelId || setup.commandChannelId;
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
    const action = interaction.options.getString('action') || 'setup';
    if (action === 'close') return closeRegistration(interaction);
    if (action === 'status') return showStatus(interaction);
    if (action === 'setup') return showSetup(interaction);
    return openRegistration(interaction);
  }

  async function handleComponent(interaction) {
    const [kind, arg] = String(interaction.customId || '').split(':');
    const index = Number(['reg_slot', 'reg_remove', 'reg_check'].includes(kind) ? interaction.values?.[0] : arg);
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
      case 'reg_check': return showCheckModal(interaction, index);
      case 'reg_back': return backToForm(interaction);
      case 'reg_review': return showFinalModal(interaction);
      case 'reg_final': return finalSubmitted(interaction);
      case 'reg_discard': return confirmDiscard(interaction);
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

  return { handleCommand, handleComponent, refreshPanel, tick, start };
}
