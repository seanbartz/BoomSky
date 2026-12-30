# Copilot Instructions for BoomSky

## Project Overview

BoomSky is a clean, single-page web application that reads your Bluesky timeline and hides Indiana Pacers spoilers unless you confirm you're caught up. It's a static web app with no build step or backend server.

## Technology Stack

- **Frontend**: Vanilla JavaScript (ES6+), HTML5, CSS3
- **API**: Bluesky AT Protocol (xrpc)
- **Deployment**: Static hosting (GitHub Pages, or any static server)
- **Development Server**: Python's http.server or any static file server

## Project Structure

- `index.html` - Main HTML structure
- `js/app.js` - App state, timeline, notifications, threads, navigation, settings
- `js/shield.js` - Spoiler matching (pure, no DOM)
- `js/follows.js` - Finds Pacers accounts among the user's follows (no DOM). Results stay in the browser: this repo is public
- `js/games.js` - Gathers posts about one game from Pacers accounts (no DOM)
- `js/api.js` - Bluesky API client and session refresh (no DOM)
- `js/richtext.js` - Links, mentions, character counts, relative times (no DOM)
- `js/posts.js`, `js/composer.js`, `js/media.js`, `js/dom.js`, `js/storage.js` - UI building blocks
- `sw.js`, `manifest.webmanifest`, `icons/` - Installable app and offline shell
- `schedule.json`, `scripts/update-schedule.mjs`, `.github/workflows/schedule.yml` - Tip-off times and regular season opponents, refreshed daily (never scores, or playoff and NBA Cup knockout opponents)
- `vendor/` - hls.js, loaded only when a browser needs it to play video
- `tests/` - Unit tests for the no-DOM modules
- `styles.css` - All styling
- `favicon-orange.svg` / `favicon-navy.svg` - Favicon variants
- `AGENTS.md` - Agent preferences
- `README.md` - Project documentation

## Development Guidelines

### Running the Application

Start a local development server from the repo root:

```bash
python3 -m http.server 5173
```

Then visit http://localhost:5173

### Code Style

- Use modern ES6+ JavaScript features
- Use `const` and `let` instead of `var`
- Use template literals for string interpolation
- Use arrow functions where appropriate
- Keep code clean and readable with minimal comments
- Follow existing indentation (2 spaces)

### API Integration

- All Bluesky API calls go through `https://bsky.social/xrpc`
- Use async/await for API calls
- Handle errors gracefully with user-friendly messages
- Store only preferences and the session tokens; never the app password

### Filtering Logic

- Pacers-related keywords are defined in `DEFAULT_KEYWORDS` in `js/shield.js`
- Blocked handles are defined in `DEFAULT_BLOCKED_HANDLES` in `js/shield.js`
- Filtering should be case-insensitive
- Check every text the UI shows: post, reply context, quotes, link cards, alt text, names, notifications
- Hidden posts leave no trace (`createSlot` in `js/app.js`): no placeholder, count or per-post reveal, and their content must not be in the page

### UI/UX Principles

- Keep the interface clean and minimal
- Use the existing color scheme (orange/navy theme)
- Maintain responsive design for mobile and desktop
- Provide clear user feedback for loading and error states
- Use the existing toggle pattern for the Pacers Shield

### Testing

- Run `npm test` (Node 22, nothing to install)
- Test the interface manually
- Test all user flows: login, timeline loading, filtering, refresh
- Test with and without Pacers Shield enabled
- Verify responsive design on different screen sizes
- Check error handling with invalid credentials

## Common Tasks

### Adding New Keywords

Update `DEFAULT_KEYWORDS` in `js/shield.js` (lowercase). Users can also edit their own list in Settings.

### Modifying the Filtering Logic

See `createShield` in `js/shield.js`, and update `tests/shield.test.js`.

### Styling Changes

All styles are in `styles.css`. The project uses custom CSS (no frameworks).

## Deployment

The app is deployed as a static site via GitHub Pages:
- Source: `main` branch, root folder
- No build process required
- Changes pushed to main are automatically deployed

## Security Considerations

- Never commit API credentials or app passwords
- The app password is never stored. Session tokens live in sessionStorage, or localStorage if the user chooses to stay signed in
- `index.html` sets a Content Security Policy; new outside hosts must be added there
- Use Bluesky app passwords, not main account passwords
- All API calls use HTTPS

## Commit Guidelines

- Use concise, descriptive commit messages
- Follow conventional commit format when appropriate
- You may commit and push changes by default
- Keep commits focused and atomic

## Important Notes

- This is a static web app with no build step
- No dependencies to install (`package.json` only defines the test command)
- When adding a file the app needs offline, add it to the list in `sw.js`
- No transpilation or bundling required
- Test locally before pushing changes
- Ensure changes don't break the Bluesky API integration
