import test from "node:test";
import assert from "node:assert/strict";
import { opponentLabel } from "../scripts/parse-schedule.mjs";

const event = (homeAway, name, headline) => ({
  competitions: [
    {
      notes: headline ? [{ headline }] : [],
      competitors: [
        { homeAway: homeAway === "home" ? "away" : "home", score: { value: 99 }, team: { abbreviation: "OPP", shortDisplayName: name } },
        { homeAway, score: { value: 100 }, team: { abbreviation: "IND", shortDisplayName: "Pacers" } },
      ],
    },
  ],
});

test("names the opponent, home or away, and nothing else", () => {
  assert.equal(opponentLabel(event("home", "Jazz")), "vs. Jazz");
  assert.equal(opponentLabel(event("away", "Nuggets")), "at Nuggets");
  assert.equal(opponentLabel(event("home", "Bulls", "NBA Cup - Group Play")), "vs. Bulls");
});

test("leaves out knockout and undecided opponents", () => {
  ["NBA Cup - Quarterfinals", "NBA Cup Semifinal", "NBA Cup Championship"].forEach((headline) =>
    assert.equal(opponentLabel(event("home", "Jazz", headline)), null, headline),
  );
  assert.equal(opponentLabel(event("home", "TBD")), null);
  assert.equal(opponentLabel({}), null);
});
