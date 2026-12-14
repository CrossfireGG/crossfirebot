import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseAvailabilityCell,
  parseAvailability,
  tallyColor,
  dayTallyCode,
  recordAvailabilityDays,
  tallyAvailabilityDays,
  formatAvailabilityTable,
  availabilityTallyCsv
} from '../src/availability.js';

const noLegend = { statuses: [], roles: [] };

test('tally colour reads green, yellow and red by hue, whatever the legend calls them', () => {
  for (const green of ['#b6d7a8', '#d9ead3', '#93c47d', '#00ff00']) assert.equal(tallyColor(green, noLegend), 'g', green);
  for (const yellow of ['#ffe599', '#fff2cc', '#ffd966', '#ffff00']) assert.equal(tallyColor(yellow, noLegend), 'y', yellow);
  for (const red of ['#ea9999', '#f4cccc', '#e06666', '#ff0000']) assert.equal(tallyColor(red, noLegend), 'r', red);
  assert.equal(tallyColor('#ffffff', noLegend), null);
  assert.equal(tallyColor('', noLegend), null);
  // A purple partial-day colour has no hue match, so its legend entry decides.
  const legend = { statuses: [{ color: '#b4a7d6', status: 'partial' }], roles: [] };
  assert.equal(tallyColor('#b4a7d6', legend), 'y');
  assert.equal(tallyColor('#b4a7d6', noLegend), null);
});

test('"Want To Work" in a legend counts as free', () => {
  const tab = {
    name: 'PROD SCHEDULE',
    values: [
      ['Talent', 'Monday 12/07/2026', 'Tuesday 12/08/2026', 'Wednesday 12/09/2026', '', 'Want To Work', 'Can Work', 'Cant Work'],
      ['Crash', '', '', '', '', '', '', '']
    ],
    backgrounds: [
      ['#ffffff', '#ffffff', '#ffffff', '#ffffff', '#ffffff', '#b6d7a8', '#ffe599', '#ea9999'],
      ['#ffffff', '#b6d7a8', '#ffe599', '#ea9999', '#ffffff', '#ffffff', '#ffffff', '#ffffff']
    ]
  };
  const [person] = parseAvailability([tab]).people;
  assert.equal(person.days['2026-12-07'].s, 'free');
  assert.equal(person.days['2026-12-07'].c, 'g');
  assert.equal(person.days['2026-12-08'].c, 'y');
  assert.equal(person.days['2026-12-09'].c, 'r');
});

test('day tally codes: colour first, then the text', () => {
  assert.equal(dayTallyCode(parseAvailabilityCell('', '#ffffff', noLegend)), 'b');
  assert.equal(dayTallyCode(undefined), 'b');
  assert.equal(dayTallyCode(parseAvailabilityCell('', '#b6d7a8', noLegend)), 'g');
  assert.equal(dayTallyCode(parseAvailabilityCell('After 7 EST', '#ffe599', noLegend)), 'y');
  assert.equal(dayTallyCode(parseAvailabilityCell('', '#ea9999', noLegend)), 'r');
  // Text only, no colour.
  assert.equal(dayTallyCode(parseAvailabilityCell('anytime', '', noLegend)), 'g');
  assert.equal(dayTallyCode(parseAvailabilityCell('After 7 EST', '', noLegend)), 'y');
  assert.equal(dayTallyCode(parseAvailabilityCell('Austin LAN', '', noLegend)), 'r');
});

const parsedWeek = (cells) => ({
  people: Object.entries(cells).map(([name, days]) => ({ key: name.toLowerCase(), name, days }))
});

test('recording keeps past days as they were and updates today and later', () => {
  let log = recordAvailabilityDays(undefined, parsedWeek({
    Fishiness: { '2026-12-07': { s: 'free', c: 'g' }, '2026-12-08': { s: 'empty' }, '2026-12-09': { s: 'empty' } }
  }), '2026-12-07');
  assert.deepEqual(log.days, { '2026-12-07': { fishiness: 'g' }, '2026-12-08': { fishiness: 'b' }, '2026-12-09': { fishiness: 'b' } });

  // Two days later the sheet says something else about the 7th; it stays green. The 9th updates.
  log = recordAvailabilityDays(log, parsedWeek({
    Fishiness: { '2026-12-07': { s: 'busy', c: 'r' }, '2026-12-08': { s: 'busy', c: 'r' }, '2026-12-09': { s: 'maybe', c: 'y' } },
    Tmm: { '2026-12-08': { s: 'free', c: 'g' }, '2026-12-09': { s: 'empty' } }
  }), '2026-12-09');
  assert.deepEqual(log.days, {
    '2026-12-07': { fishiness: 'g' },
    '2026-12-08': { fishiness: 'b' },
    '2026-12-09': { fishiness: 'y', tmm: 'b' }
  });
  assert.deepEqual(log.names, { fishiness: 'Fishiness', tmm: 'Tmm' });
});

test('tally counts days per person, most available first, within the range', () => {
  const log = {
    days: {
      '2026-11-30': { a: 'g' },
      '2026-12-07': { a: 'g', b: 'r', c: 'b' },
      '2026-12-08': { a: 'y', b: 'g', c: 'b' },
      '2026-12-09': { a: 'r', b: 'b', c: 'g' },
      '2026-12-20': { a: 'g', b: 'g', c: 'g' }
    },
    names: { a: 'Alderia', b: 'Blakert', c: 'Crash' }
  };
  const tally = tallyAvailabilityDays(log, { inRange: (key) => key >= '2026-12-01' && key <= '2026-12-14' });
  assert.equal(tally.dayCount, 3);
  assert.equal(tally.firstDay, '2026-12-07');
  assert.equal(tally.lastDay, '2026-12-09');
  assert.deepEqual(tally.people.map((row) => [row.name, row.available, row.g, row.y, row.r, row.b]), [
    ['Alderia', 2, 1, 1, 1, 0],
    ['Blakert', 1, 1, 0, 1, 1],
    ['Crash', 1, 1, 0, 0, 2]
  ]);
  const table = formatAvailabilityTable(tally.people);
  assert.match(table[0], /^Name\s+Avail\s+Green\s+Yellow\s+Red\s+Blank$/);
  assert.equal(new Set(table.map((line) => line.length)).size, 1, 'columns line up');
  const csv = availabilityTallyCsv([{ name: 'Will, IV', available: 1, g: 1, y: 0, r: 0, b: 0, total: 1 }]);
  assert.equal(csv.split('\n')[1], '"Will, IV",1,1,0,0,0,1');
  assert.deepEqual(tallyAvailabilityDays(undefined), { firstDay: null, lastDay: null, dayCount: 0, people: [] });
});
