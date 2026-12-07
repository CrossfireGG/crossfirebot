import test from 'node:test';
import assert from 'node:assert/strict';

import { COUNTRY_NAMES, countryFromText, countryName, countrySuggestion } from '../src/countries.js';
import { playerFromFaceit, validateNewPlayer } from '../src/rosterChange.js';

test('every way of writing a country gives one full name', () => {
  for (const typed of ['USA', 'usa', 'U.S.A.', 'US', 'U.S.', 'United States', 'united states of america', 'America', 'American', 'The United States']) {
    assert.equal(countryFromText(typed), 'United States', typed);
  }
  for (const typed of ['UK', 'U.K.', 'Great Britain', 'British', 'England', 'Scotland', 'Wales']) {
    assert.equal(countryFromText(typed), 'United Kingdom', typed);
  }
  assert.equal(countryFromText('Canadian'), 'Canada');
  assert.equal(countryFromText('brasil'), 'Brazil');
  assert.equal(countryFromText('Türkiye'), 'Turkey');
  assert.equal(countryFromText('Czechia'), 'Czech Republic');
  assert.equal(countryFromText('Bosnia & Herzegovina'), 'Bosnia and Herzegovina');
  assert.equal(countryFromText('St. Lucia'), 'Saint Lucia');
  assert.equal(countryFromText('México'), 'Mexico');
  assert.equal(countryFromText('Korea'), 'South Korea');
  assert.equal(countryFromText('UAE'), 'United Arab Emirates');
  assert.equal(countryFromText('Holland'), 'Netherlands');
  assert.equal(countryFromText("cote d'ivoire"), "Côte d'Ivoire");
});

test('two-letter codes typed by people, regions and nonsense are not countries', () => {
  for (const typed of ['NA', 'na', 'no', 'CA', 'EU', 'Europe', 'North America', 'asd', '', 'N/A']) {
    assert.equal(countryFromText(typed), '', typed);
  }
});

test('a typo gets a suggestion, not a guess', () => {
  assert.equal(countrySuggestion('Untied States'), 'United States');
  assert.equal(countrySuggestion('Canda'), 'Canada');
  assert.equal(countrySuggestion('Swedan'), 'Sweden');
  assert.equal(countrySuggestion('asd'), '');
  assert.equal(countrySuggestion('Europe'), '');
});

test("FACEIT's codes use the same names", () => {
  assert.equal(countryName('us'), 'United States');
  assert.equal(countryName('GB'), 'United Kingdom');
  assert.equal(countryName('uk'), 'United Kingdom');
  assert.equal(countryName('tr'), 'Turkey');
  assert.equal(countryName('ba'), 'Bosnia and Herzegovina');
  assert.equal(countryName('eu'), '', 'not a country: the form asks for it');
  assert.equal(countryName(''), '');
  assert.equal(playerFromFaceit({ nickname: 'x', country: 'eu' }).nationality, '');
  // Every name is its own match, and appears once.
  for (const name of COUNTRY_NAMES) assert.equal(countryFromText(name), name);
  assert.equal(new Set(COUNTRY_NAMES).size, COUNTRY_NAMES.length);
});

test('a new player is saved with the full country name, and a non-country is refused', () => {
  const base = {
    alias: 'zoro-', fullName: 'Zoro Roronoa', discord: 'zoro', discordId: '123456789012345678',
    faceit: 'https://www.faceit.com/en/players/zoro-', hltv: 'hltv.org/player/1/zoro', steamId: '76561198000000001'
  };
  assert.equal(validateNewPlayer({ ...base, nationality: 'usa' }).player.nationality, 'United States');
  assert.equal(validateNewPlayer({ ...base, nationality: ' american ' }).ok, true);
  assert.deepEqual(validateNewPlayer({ ...base, nationality: 'NA' }).errors, ["Nationality `NA` isn't a country. Type the country's full name, like United States."]);
  assert.deepEqual(validateNewPlayer({ ...base, nationality: 'Untied States' }).errors, ["Nationality `Untied States` isn't a country. Did you mean **United States**?"]);
  assert.deepEqual(validateNewPlayer({ ...base, nationality: '' }).errors, ['Nationality is required.']);
});
