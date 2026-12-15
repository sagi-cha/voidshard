# Voidshard

1v1 PvP tarot card duel. Pick a plate (Cinder / Tide / Void), each with a fixed 15-card deck. Share a room code, play in the browser.

## Play online (no server, no accounts)

Open the GitHub Pages site. Create a room, share the link (`?room=CODE`), opponent joins. Online rooms use the free PeerJS Cloud broker only for the WebRTC handshake; game data flows directly between browsers. The host runs the rules engine and sends each player a filtered view, so hands and traps stay hidden.

Same-device hotseat is built in for testing.

## Run locally

```bash
npm test          # engine tests (headless, 12 tests)
npm run serve     # static client on http://127.0.0.1:8731
```

Open the served page in two tabs or two browsers to test online play.

## Layout

- `client/` — static site (HTML/CSS/JS). Deployed to GitHub Pages.
- `shared/cards.js`, `shared/engine.js` — card pool and pure rules engine used by browser and tests.
- `server/` — optional self-host relay placeholder. Not required for play.
- `test/engine.test.mjs` — deterministic engine tests including a full random game to a winner.

## Rules summary

30 HP, 3 Energy, draw 5. Resonance on the second card of a type each turn. Burn, Weak, Vulnerable, Block expiry, Debt/Stored Energy, Collapse from round 11. Traps, Echo, Discover, Forge, opponent choices, shared Field cards, Junk. 45-second turns.

## Deploy

Push to `main`. The Pages workflow assembles `client/` + `shared/` into `_site/` and deploys. Enable Pages with "GitHub Actions" as the source. No secrets, no backend.
