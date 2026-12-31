# Thronos Memory

Run with Node.js 24 LTS. The existing card assets power both Practice and Tournaments.

## Run locally

```sh
npm ci
TOURNAMENT_ORGANIZERS=<organizer-solana-address> npm start
```

Open `http://localhost:5173/tournaments`. Connect a Solana wallet that supports message signing, then sign in to tournaments. `TOURNAMENT_ORGANIZERS` accepts comma-separated public wallet addresses. Only an allowlisted wallet can create a tournament. Its creator must still be on the allowlist to finalize it. Public standings are available before sign-in.

Use the Vite URL with the same host and port as `TOURNAMENT_ORIGIN`. Development defaults to `http://localhost:5173`. Vite proxies `/api/tournaments` to the Express `PORT`, which defaults to `3001`.

## Serve the built app

Build with `npm run build`. Start Express with the following environment on a Node host behind an HTTPS reverse proxy. The same service serves the frontend and tournament API.

| Variable | Production value |
| --- | --- |
| `NODE_ENV` | `production` |
| `TOURNAMENT_ORIGIN` | Exact public HTTPS origin, for example `https://memory.example.com` |
| `TOURNAMENT_DB` | Absolute SQLite path on a writable persistent volume, for example `/data/memory.sqlite` |
| `TOURNAMENT_ORGANIZERS` | Comma-separated Solana public addresses allowed to organize |
| `PORT` | HTTP port assigned by the host, or `3001` |

Use one Node service with its SQLite volume attached. Back up the database using SQLite's backup procedure so the backup includes committed WAL data. A static Vite deployment alone can serve Practice. Tournaments need the Node service. The tournament database defaults to `.tournament-data/memory.sqlite` during local development.

## Tournament rules

- Creation immediately opens registration and play for the chosen duration. The organizer finalizes after the deadline.
- Register once per wallet. Signing in proves wallet ownership through a short-lived message challenge. Entry and play are free.
- The server issues one active attempt at a time per wallet. Each start consumes one attempt. The deadline is the earlier of the tournament close and the difficulty limit of two, three or four minutes.
- The server sends only matched or currently revealed card faces. Flips are versioned. A repeated or stale flip cannot count twice. Refresh resumes the latest attempt and the existing deadline.
- Only completed attempts score. Points are 100 per pair, plus 10 per whole second of the difficulty allowance left (elapsed time rounded down to whole seconds for scoring), plus 50 per move under three moves per pair. As in Practice, the time bonus uses the difficulty allowance even when the contest closes earlier.
- Each player's best completed attempt ranks by descending score, then by the selected rule. The other metric breaks any remaining tie, followed by earlier completion and wallet address. Time tie-breaks use server milliseconds. Finalization stores the ranked results permanently.
- Earlier browser-only tournament entries and scores are unverified and are excluded from official standings. Practice scores retain their browser-local storage.

Run `npm test` for the HTTP integration tests using separate signed wallets and a reopened on-disk database.
