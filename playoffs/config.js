/**
 * Playoff scoreboard configuration: the commissioner's own matchups, one per league.
 * BaD's ID and host come from its league folder. PBR's come from pbr/config.js (CommonJS).
 * Legends of Dynasty has no folder here (he only plays in it), so its ID lives in this file.
 */
import { createRequire } from 'node:module';
import { LEAGUE_ID as BAD_ID, MFL_HOST, SEASON_YEAR } from '../bad/config.js';

const pbr = createRequire(import.meta.url)('../pbr/config.js');

export const SEASON = SEASON_YEAR;
export const HOST = MFL_HOST;
export const API_HOST = 'api.myfantasyleague.com'; // players and nflSchedule are only served here
export const WEEKS = [15, 16, 17];

export const LEAGUES = [
  { key: 'BaD', id: BAD_ID, name: 'Become a Dynasty', fid: '0001' },
  { key: 'Legends', id: '52319', name: 'Legends of Dynasty', fid: '0005' },
  // PBR has no MFL bracket: Weeks 13-17 are a running total inside each division (pbr/RULES.md section 6).
  { key: 'PBR', id: String(pbr.LEAGUE_ID), name: 'Premiere Battle Royale', fid: '0001', cumulative: true }
];
