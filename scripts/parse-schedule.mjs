const KNOCKOUT = /quarter-?final|semi-?final|\bfinals?\b|championship|knockout/i;

// "vs. Jazz" or "at Jazz". Null for NBA Cup knockout games, which count as regular season
// but whose opponent gives away earlier results.
export const opponentLabel = (event) => {
  const competition = event.competitions?.[0];
  const headlines = [event.name, ...(competition?.notes || []).map((note) => note?.headline)];
  if (headlines.some((headline) => KNOCKOUT.test(headline || ""))) {
    return null;
  }
  const sides = competition?.competitors || [];
  const pacers = sides.find((side) => side.team?.abbreviation === "IND");
  const other = sides.find((side) => side !== pacers);
  const name = other?.team?.shortDisplayName;
  if (!pacers || !name || name === "TBD") {
    return null;
  }
  return `${pacers.homeAway === "away" ? "at" : "vs."} ${name}`;
};
