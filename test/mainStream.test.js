import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  buildRequestIpMessage,
  mainStreamMatchChoices,
  mainStreamPickerOptions,
  parseFaceitMatchRoomLinks,
  parseMainStreamCommand,
  parseSendIpCommand,
  sendIpTarget
} from '../src/streamRequest.js';

const ROOM_A = '1-0a1b2c3d-0000-4000-8000-00000000000a';
const ROOM_B = '1-0a1b2c3d-0000-4000-8000-00000000000b';

test('several matchroom links in one /cf mainstream match: option', () => {
  const text = `https://www.faceit.com/en/cs2/room/${ROOM_A}, <https://www.faceit.com/en/cs2/room/${ROOM_B}/scoreboard>\nhttps://www.faceit.com/en/cs2/room/${ROOM_A}`;
  const { links, invalid } = parseFaceitMatchRoomLinks(text);
  assert.deepEqual(links.map((link) => link.matchId), [ROOM_A, ROOM_B], 'in order, repeats dropped');
  assert.equal(links[1].url, `https://www.faceit.com/en/cs2/room/${ROOM_B}`);
  assert.deepEqual(invalid, []);
  assert.deepEqual(parseFaceitMatchRoomLinks(`https://www.faceit.com/en/cs2/room/${ROOM_A} tonight`).invalid, ['tonight']);
  assert.deepEqual(parseFaceitMatchRoomLinks(''), { links: [], invalid: [] });
});

test('the /cf mainstream picker lists upcoming matches not on the main stream, soonest first', () => {
  const options = mainStreamPickerOptions([
    { matchId: ROOM_A, matchup: 'Alpha vs Bravo', round: 'Upper Bracket - Round 5', startIso: '2026-12-05T02:30:00.000Z', mainStream: false },
    { matchId: ROOM_B, matchup: 'Charlie vs Delta', round: null, startIso: '2026-12-05T01:00:00.000Z', mainStream: true }
  ]);
  assert.deepEqual(options, [{ label: 'Alpha vs Bravo', description: 'Fri, Dec 4 · 9:30 PM ET · Upper Bracket - Round 5', value: ROOM_A }]);
  const many = Array.from({ length: 30 }, (_, index) => ({ matchId: `m${index}`, matchup: `Team ${index}`, startIso: '2026-12-05T02:30:00.000Z' }));
  assert.equal(mainStreamPickerOptions(many).length, 25, 'a select menu holds 25');
});

test('/cf mainstream match: suggests upcoming games by date, time and teams, and fills in the link', () => {
  const open = [
    { matchId: ROOM_B, matchup: 'Charlie vs Delta', round: null, startIso: '2026-12-05T01:00:00.000Z', mainStream: true },
    { matchId: ROOM_A, matchup: 'Alpha vs Bravo', round: 'Upper Bracket - Round 5', startIso: '2026-12-05T02:30:00.000Z', mainStream: false }
  ];
  assert.deepEqual(mainStreamMatchChoices(open, ''), [
    { name: 'Fri, Dec 4 · 8:00 PM ET · Charlie vs Delta · 📺 on main stream', value: `https://www.faceit.com/en/cs2/room/${ROOM_B}` },
    { name: 'Fri, Dec 4 · 9:30 PM ET · Alpha vs Bravo', value: `https://www.faceit.com/en/cs2/room/${ROOM_A}` }
  ]);
  assert.deepEqual(mainStreamMatchChoices(open, 'bravo alp').map((choice) => choice.value), [`https://www.faceit.com/en/cs2/room/${ROOM_A}`], 'typing narrows by team');
  assert.deepEqual(mainStreamMatchChoices(open, 'upper').length, 1, 'or by round');
  assert.deepEqual(mainStreamMatchChoices(open, `https://www.faceit.com/en/cs2/room/${ROOM_A}`), [], 'a pasted link is left alone');
  assert.deepEqual(mainStreamMatchChoices(open, ROOM_A), [], 'a pasted room ID too');
  const parsed = parseFaceitMatchRoomLinks(mainStreamMatchChoices(open, 'alpha')[0].value);
  assert.deepEqual(parsed.links.map((link) => link.matchId), [ROOM_A], 'the picked value reads back as the match');
});

test('parseMainStreamCommand accepts the main stream spellings', () => {
  assert.deepEqual(parseMainStreamCommand('!request mainstream https://www.faceit.com/en/cs2/room/1-abc'), { rest: 'https://www.faceit.com/en/cs2/room/1-abc' });
  assert.deepEqual(parseMainStreamCommand('!request main stream'), { rest: '' });
  assert.deepEqual(parseMainStreamCommand('!REQUEST Main-Stream link'), { rest: 'link' });
  assert.deepEqual(parseMainStreamCommand('!request main'), { rest: '' });
});

test('parseMainStreamCommand leaves ordinary caster requests alone', () => {
  assert.equal(parseMainStreamCommand('!request'), null);
  assert.equal(parseMainStreamCommand('!request stream'), null);
  assert.equal(parseMainStreamCommand('!request maintenance'), null);
  assert.equal(parseMainStreamCommand('!requestmainstream'), null);
});

test('main stream post puts a one-line connect command in a code span', () => {
  const text = buildRequestIpMessage({
    matchup: 'Alpha vs Bravo',
    faceitUrl: 'https://www.faceit.com/en/cs2/room/1-abc',
    value: 'connect 1.2.3.4:27020',
    enteredBy: '42',
    mainStream: true
  });
  assert.equal(text, [
    '📺 **MAIN STREAM: Alpha vs Bravo**',
    '`connect 1.2.3.4:27020`',
    'FACEIT: <https://www.faceit.com/en/cs2/room/1-abc>',
    'Entered by <@42> · main stream'
  ].join('\n'));
});

test('every other IP is posted with who it was sent to', () => {
  const text = buildRequestIpMessage({
    matchup: 'Alpha vs Bravo',
    value: 'connect 1.2.3.4:27020',
    enteredBy: '42',
    casterCount: 2,
    delivered: 1
  });
  assert.equal(text, [
    '🔌 **IP: Alpha vs Bravo**',
    '`connect 1.2.3.4:27020`',
    'Entered by <@42> · DMed to 1/2 approved caster(s)'
  ].join('\n'));
});

test('multi-line instructions are posted as written', () => {
  const text = buildRequestIpMessage({ matchup: 'A vs B', value: 'connect 1.2.3.4:27020\npassword: x' });
  assert.match(text, /\nconnect 1\.2\.3\.4:27020\npassword: x$/);
});

test('parseSendIpCommand reads main / community after the link and keeps the rest as typed', () => {
  const link = 'https://www.faceit.com/en/cs2/room/1-abc';
  assert.deepEqual(parseSendIpCommand(`!sendip ${link} 1.2.3.4:27020`), { faceitUrl: link, target: null, deliveryText: '1.2.3.4:27020' });
  assert.deepEqual(parseSendIpCommand(`!sendip ${link} main 1.2.3.4:27020 nopw`), { faceitUrl: link, target: 'main', deliveryText: '1.2.3.4:27020 nopw' });
  assert.deepEqual(parseSendIpCommand(`!SENDIP ${link} Main Stream 1.2.3.4:27020`), { faceitUrl: link, target: 'main', deliveryText: '1.2.3.4:27020' });
  assert.deepEqual(parseSendIpCommand(`!sendip ${link} mainstream`), { faceitUrl: link, target: 'main', deliveryText: '' });
  assert.deepEqual(parseSendIpCommand(`!sendip ${link} community 1.2.3.4:27020`), { faceitUrl: link, target: 'community', deliveryText: '1.2.3.4:27020' });
  assert.deepEqual(parseSendIpCommand(`!sendip ${link} casters`), { faceitUrl: link, target: 'community', deliveryText: '' });
  assert.deepEqual(parseSendIpCommand(`!sendip ${link}`), { faceitUrl: link, target: null, deliveryText: '' });
  // Words that only start like a keyword are instructions, not a target.
  assert.deepEqual(parseSendIpCommand(`!sendip ${link} maintenance on the server\nwait 5 min`), { faceitUrl: link, target: null, deliveryText: 'maintenance on the server\nwait 5 min' });
});

test('sendIpTarget: main when asked, or whenever the match is on the main stream', () => {
  assert.equal(sendIpTarget({ requested: 'main', onMainStream: false }), 'main');
  assert.equal(sendIpTarget({ requested: 'community', onMainStream: true }), 'community', 'the caller refuses it on a main stream match');
  assert.equal(sendIpTarget({ onMainStream: true }), 'main', 'casters on a main stream match get no IP');
  assert.equal(sendIpTarget({ onMainStream: false }), 'community');
});

test('the community and main stream IPs are stored separately; IPs already posted for the crew carry over', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossfire-two-ips-'));
  process.env.BOT_DATA_PATH = path.join(tempDir, 'bot-data.json');
  // Saved before the split: one IP per match. m-main's was posted for the crew, m-community's never was.
  await fs.writeFile(process.env.BOT_DATA_PATH, JSON.stringify({
    matchConnections: {
      'm-main': { matchId: 'm-main', type: 'cstv', value: 'connect 1.1.1.1:1' },
      'm-community': { matchId: 'm-community', type: 'cstv', value: 'connect 2.2.2.2:2' }
    },
    mainStreamCoverage: {
      'm-main': { matchId: 'm-main', ipMessageId: 'post-1' },
      'm-community': { matchId: 'm-community' }
    }
  }));
  const store = await import(`../src/store.js?two-ips=${Date.now()}`);
  try {
    assert.equal((await store.getMainStreamConnection('m-main'))?.value, 'connect 1.1.1.1:1');
    assert.equal(await store.getMainStreamConnection('m-community'), null);

    await store.saveMainStreamConnection('m-community', { type: 'cstv', value: 'connect 9.9.9.9:9' });
    assert.equal((await store.getMainStreamConnection('m-community'))?.value, 'connect 9.9.9.9:9');
    assert.equal((await store.getMatchConnection('m-community'))?.value, 'connect 2.2.2.2:2');

    await store.saveMatchConnection('m-main', { type: 'cstv', value: 'connect 3.3.3.3:3' });
    assert.equal((await store.getMatchConnection('m-main'))?.value, 'connect 3.3.3.3:3');
    assert.equal((await store.getMainStreamConnection('m-main'))?.value, 'connect 1.1.1.1:1');

    // The carry-over ran once; the saved data now has its own main stream slot.
    const saved = JSON.parse(await fs.readFile(process.env.BOT_DATA_PATH, 'utf8'));
    assert.deepEqual(Object.keys(saved.mainStreamConnections).sort(), ['m-community', 'm-main']);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('the main stream IP prompt is claimed once, and again only when forced', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossfire-ms-prompt-'));
  process.env.BOT_DATA_PATH = path.join(tempDir, 'bot-data.json');
  const store = await import(`../src/store.js?ms-prompt=${Date.now()}`);
  try {
    await store.saveMainStreamCoverage('m1', { matchup: 'A vs B' });
    assert.ok(await store.claimMainStreamDeliveryPrompt('m1'));
    assert.equal(await store.claimMainStreamDeliveryPrompt('m1'), null);
    assert.ok(await store.claimMainStreamDeliveryPrompt('m1', true));
    assert.equal(await store.claimMainStreamDeliveryPrompt('not-on-stream', true), null);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
