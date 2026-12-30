# BoomSky

A Bluesky timeline that hides Indiana Pacers spoilers until you're caught up. It is a
static site with no server, no build step and no running costs.

Live at <https://seanbartz.github.io/BoomSky/>.

## Using it

- Sign in with a Bluesky [app password](https://bsky.app/settings/app-passwords). The
  password is never saved. Tick "Keep me signed in" only on a device you trust.
- **Pacers Shield** removes possible spoilers completely. Nothing marks where they were.
  Turning it off asks you to confirm, and it comes back on after 3 hours or when you reopen
  the app.
- **Game nights** follow the real Pacers schedule. From tip-off until you're caught up (24
  hours at most), it also hides anything like a score, NBA talk, and photos or videos with
  no description. If the schedule can't load, it stays this strict. You can turn this off in
  Settings.
- **Accounts you follow** are checked weekly while the app is open. Accounts that mostly post
  about the Pacers are hidden. Ones that sometimes do during games are hidden from 30 minutes
  before tip-off to 5 hours after. Review them in Settings. The results stay in your browser.
- **Profiles and threads** open inside BoomSky. Links that leave for Bluesky warn you first.
- **I'm caught up** shows everything posted up to now and keeps hiding newer spoilers.
  To pick an earlier time, use "Caught up through" in Settings.
- **Games** lists recent games by date and, in the regular season, opponent. Pick the last one you saw and everything posted until
  30 minutes before the next tip-off shows, on the timeline and on profiles. "Read posts" gathers
  what Pacers accounts posted about a game, oldest first, for up to a day after tip-off.
- Every player's first and last name is hidden on its own, so any post saying "Smith" or
  "Jackson" goes too. An account that shares a player's common name isn't hidden for that.
- Edit the hidden words and accounts in Settings. Lists are saved per browser.
- On a phone, use "Add to Home Screen" to install it.

The shield reads text: posts, replies, quotes, link previews, image descriptions, names and
notifications. Outside game nights, it can't see a score inside a photo or video that has
no description, or one posted without any of your hidden words.

## Development

```bash
python3 -m http.server 5173   # then open http://localhost:5173
npm test                      # unit tests, Node 22+, nothing to install
```

Default hidden words and accounts are at the top of `js/shield.js`. GitHub Pages serves the
`main` branch from the repo root, so pushing to `main` publishes the site.

`schedule.json` holds tip-off times and regular season opponents. A daily GitHub Action
(`.github/workflows/schedule.yml`) refreshes it from ESPN. Never add scores, or opponents
for playoff or NBA Cup knockout games.
