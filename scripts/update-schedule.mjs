// Saves Pacers tip-off times to schedule.json. Never write scores, results or opponents
// here: the file is public and the app is for people avoiding spoilers.
import { readFile, writeFile } from "node:fs/promises";

const API = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams/ind/schedule";
const FILE = new URL("../schedule.json", import.meta.url);
const SEASON_TYPES = { preseason: 1, regular: 2, playoffs: 3, playIn: 5 };
const MIN_REGULAR_GAMES = 60;

const now = new Date();
const season = now.getUTCFullYear() + (now.getUTCMonth() >= 7 ? 1 : 0);

const fetchGames = async (type) => {
  const response = await fetch(`${API}?season=${season}&seasontype=${type}`, {
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) {
    throw new Error(`Schedule request failed: ${response.status}`);
  }
  const { events = [], requestedSeason } = await response.json();
  // ESPN can answer with another part of the season when the requested one has no games.
  if (requestedSeason?.type && requestedSeason.type !== type) {
    return [];
  }
  return events
    .filter((event) => {
      const status = event.competitions?.[0]?.status?.type?.name || "";
      return !/POSTPONED|CANCELED/.test(status);
    })
    .map((event) => Date.parse(event.date))
    .filter(Number.isFinite);
};

const regular = await fetchGames(SEASON_TYPES.regular);
if (regular.length < MIN_REGULAR_GAMES) {
  console.log(`Only ${regular.length} regular season games listed; keeping the saved schedule.`);
  process.exit(0);
}
const others = await Promise.all(
  [SEASON_TYPES.preseason, SEASON_TYPES.playoffs, SEASON_TYPES.playIn].map(fetchGames),
);
const starts = [...new Set([...regular, ...others.flat()])].sort((a, b) => a - b);
const next = `${JSON.stringify({ games: starts.map((ms) => new Date(ms).toISOString()) }, null, 2)}\n`;
const previous = await readFile(FILE, "utf8").catch(() => "");
if (next !== previous) {
  await writeFile(FILE, next);
}
console.log(`${starts.length} games, ${next === previous ? "no change" : "updated"}.`);
