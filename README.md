# BoomSky

A Bluesky timeline that hides Indiana Pacers spoilers until you're caught up. It is a
static site with no server, no build step and no running costs.

Live at <https://seanbartz.github.io/BoomSky/>.

## Using it

- Sign in with a Bluesky [app password](https://bsky.app/settings/app-passwords). The
  password is never saved. Tick "Keep me signed in" only on a device you trust.
- **Pacers Shield** removes possible spoilers completely. Nothing marks where they were.
  Turning it off asks you to confirm.
- **I'm caught up** shows everything posted up to now and keeps hiding newer spoilers.
  To pick an earlier time, use "Caught up through" in Settings.
- Edit the hidden words and accounts in Settings. Lists are saved per browser.
- On a phone, use "Add to Home Screen" to install it.

The shield reads text: posts, replies, quotes, link previews, image descriptions, names and
notifications. It can't see a score inside a photo or video that has no description, or one
posted without any of your hidden words.

## Development

```bash
python3 -m http.server 5173   # then open http://localhost:5173
npm test                      # unit tests, Node 22+, nothing to install
```

Default hidden words and accounts are at the top of `js/shield.js`. GitHub Pages serves the
`main` branch from the repo root, so pushing to `main` publishes the site.
