# Little Log

A local-first baby tracker for feeds, sleep, diapers and mood. Every device
holds a full replica of the log and works offline; devices replicate **directly
with each other**. There is no central server, no account and no REST API.

Android is the shipped target today, with a home-screen widget and scheduled
background sync. The same Tauri 2 shell can run on desktop for development.

Architecture diagrams live in [`docs/architecture/`](docs/architecture/README.md),
and Android builds are published on
[GitHub Releases](https://github.com/kbamponsem/little-log/releases).

## What works today

- Multiple children, each with their own feeds, sleeps, diapers and moods.
- History, trends and a daily mood check-in.
- Live feed and sleep timers, including notification actions; only finished
  sessions are replicated, so peers never get a start without an end.
- Cancel an accidental sleep without saving a nap.
- A home-screen widget with Diaper, Sleep and Wake Up actions, plus feed buttons
  that follow the feeding method — Left and Right while breastfeeding, otherwise
  Bottle or Solids — with one-tap start and stop.
- Invites and join requests between devices.
- Peer sync over QUIC with relay fallback, plus Android background sync.
- A paged **Settings → View log** sync log.
- CSV export and photo attachments (photos are downscaled before they travel).
- Dark, light and system themes.
- English, French, Portuguese (Brazil and Portugal), Spanish and German.

## How sync works

There is no server. A device's ed25519 keypair is its identity, generated on
first launch and kept on the device. Events are append-only, signed by their
author and encrypted with the child's group key; payloads cannot be read without
that key.

Devices exchange what they are missing using anti-entropy over iroh. The host of
an invite accepts a join request, and only then is the child's group key sent
back over the authenticated connection. An invite link gets a device to the door;
it does not carry the key.

While the app is open, one long-lived endpoint syncs on open, after a write and
from Sync now. When it is closed, an exact alarm wakes both phones at the same
UTC-aligned slot (15 minutes by default, off until enabled) for a short sync
window in which each side dials and accepts. It is still best-effort: both
phones must be online at that moment, and Android may delay the wake-up in deep
Doze. An always-on peer is still the only way to sync a phone that is asleep.

## Repository layout

| Path | What it is |
|---|---|
| `crates/core` | Event log, HLC, SQLite projection, validation, crypto, permissions, CSV, photos, widget actions |
| `crates/sync` | iroh transport and the anti-entropy exchange |
| `app/` | Tauri 2 app (Android first) and the Android widget |
| `web/` | TypeScript custom-element frontend, built by Vite |
| `docs/architecture` | The distributed model and its diagrams |
| `tools/` | Android emulator/prod helpers and the release script |
| `PLAN.md` | The design target; not every phase is implemented yet |

## Development

Prerequisites: Rust stable, Node 20+, and the
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for the app
shell. Android builds also need the Android SDK and NDK.

```bash
# Core and sync
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
cargo fmt --check

# App shell tests
cargo test --manifest-path app/src-tauri/Cargo.toml

# Frontend
npm --prefix web install
npm --prefix web run typecheck
npm --prefix web run build

# App
npm --prefix app install
cd app
npm run dev                      # desktop window for development
npm run android:dev              # Android device or emulator
npm run android:build            # release APK
```

Android builds use the emulator helpers in
[`tools/android-emulator/`](tools/android-emulator/) and can be installed on a
device with [`tools/android-prod-install.sh`](tools/android-prod-install.sh).

## Joining a household

1. The first device creates the child, the child's group key and the owner
   profile.
2. On another device, **Settings → Sharing → Show invite code** creates a link
   or QR code.
3. The second device chooses **Join with a code**.
4. Someone on the first device accepts the request in Settings.
5. The key is sent over the authenticated connection, and the histories sync.

Invites can be for a co-parent or a caregiver.

## Data and recovery

Everything lives in the app's private data directory: the SQLite database and
the `photos/` folder. There is no server-side account or backup.

- Sync a second device: it is the best protection for the log.
- **Baby → Your data → Export to file** writes a CSV. It is human-readable but
  not a full backup: it does not include photos or keys.
- The device key cannot be recovered. Losing it loses that device's identity,
  but the log survives on other devices. Already-signed events keep verifying.

An encrypted full export is planned but not available yet.

## Known limitations

- Background sync needs a reachable peer; an always-on peer is planned.
- Removing a member does not yet rotate the group key or publish a revocation.
- Roles are recorded on join requests; validation-level enforcement is still on
  the roadmap.
- iOS is not built yet, and desktop is a development target rather than a
  shipped build.
- Photos are not garbage-collected when their entry is deleted.

## Releasing

Releases are cut from a clean `main` with a checked-in notes file:

```bash
# Add docs/releases/<next version>.md first.
tools/release.sh patch     # or minor / major / X.Y.Z
```

The script refuses to release without `docs/releases/<version>.md`, bumps the
Tauri version, commits it, tags `v<version>`, and pushes. Patch versions run
0–24; a patch bump from `x.y.24` rolls to `x.(y+1).0`. The tag starts the
Android release workflow, which builds the universal APK and publishes it on
GitHub.

## Legacy server files

The old central-server design is gone: there is no `crates/server`, no REST API,
no account system and no Docker deployment for the app. `deploy/`, `docker/`,
`docker-compose.yml` and `.env.example` are artifacts from that design and are not
used by the current app.

## License

MIT — see [LICENSE](LICENSE). Bundled fonts (Caprasimo, Jost) are under the SIL
Open Font License; see `web/public/fonts/`.
