<!-- Built by Hari - MIT License -->
# HariAI device sync

Opt-in (off by default), no cloud. Syncs `memory.md`, the notes folder and an allowlist of settings between your own devices. Never syncs logs, `actions.log`, tokens or models (no code path reads them).

## Transport: Tailscale first
- The listener binds **only** to this device's Tailscale IP (from `tailscale status --json`), never `0.0.0.0`, on fixed port 47821. If Tailscale is missing or stopped, sync refuses to start; there is no silent fallback.
- `listTailnetPeers()` returns your own online devices (same Tailscale user, 100.x address) to pick from. Connections from non-100.x addresses are dropped.
- Optional fallback for friends without Tailscale: `transport: 'lan'` (all interfaces) and `lanDiscovery: true` (UDP broadcast beacon with only id/name/port). Both off by default. mDNS is not implemented.

## Pairing and encryption
A tailnet can hold other people's devices, so WireGuard is not the trust boundary. We keep our own layer:
- Pairing: X25519 key exchange with a commit-then-reveal; a 6-digit code (a short authentication string over the whole transcript) is shown on one device and typed on the other. A man-in-the-middle gets different keys per side, so codes differ (1 in a million to guess, one attempt per pairing window, 2 minute timeout). The showing device also asks for approval.
- Paired devices keep a 256-bit pair key (`<dataDir>/sync/peers.json`, owner-only, never synced). Each session is mutually authenticated with it, uses fresh ephemeral X25519 keys (forward secrecy) and ChaCha20-Poly1305 frames with counter nonces (tamper, replay and reorder detected).
- Pair keys are stored through an OS keychain adapter (`keychain: 'auto'`): Electron safeStorage, Windows DPAPI (encrypted file via a short PowerShell call, secret on stdin), or the macOS Keychain (`security` CLI). If none works the owner-only `peers.json` is used, and file keys move into the keychain once one is available. Default is the file (tests).
- Unpair (`unpair(id)`) deletes that peer's key and sync state; `forgetAll()` wipes identity and all peers.

## What merges how
- `memory.md`: union by fact text; newer date wins, tie goes owner > claude > local; deterministic, newest first. Deleted facts leave a tombstone (see Deletes).
- Notes (`.md`/`.txt`): last-writer-wins per file; if both changed since the last sync the loser is kept as `name (conflict <device> <time>).md` on both. Deletes propagate (see Deletes).
- Settings: per-key last-writer-wins, only allowlisted keys, and names matching token/secret/key/log/model/path are refused regardless.

## Device roles
- **Hub** holds the sensitive data (memory, notes, personality profile, history) and serves the home brain. **Satellite** caches only what it needs (`cache: {memory, notes}`).
- Role: `setRole('auto'|'hub'|'satellite')`. Auto = the first device is the hub, a device that pairs into an existing one joins as a satellite, and a device whose name matches `hubNames` (e.g. Hari's Mac) is always a hub. Every device works alone. `hubConflict` flags two hubs.
- Sensitive data only flows hub <-> satellite, never satellite <-> satellite. Roles and capability ids are exchanged at pairing and each sync.
- `capabilities()` returns `{role, have, missing:[{id,title,why,action}]}`; the UI renders `missing` as "add this" cards (Tailscale, model, voice, pair a device, choose a hub). A satellite whose hub has a model gets `home-brain` instead of a missing-model card. Unknown probes (`probes.model()/voice()` returning undefined) show nothing.
- **Unpair wipes the cache.** A hub unpairing a satellite sends it a `wipe` (queued, and delivered right away if reachable or whenever it next connects; hidden from `listPeers`). A satellite unpairing from its hub wipes its own memory, notes and sync state locally and tells the hub. A satellite refuses a wipe from anyone who is not its hub; a hub never obeys one. Sync before unpairing if the satellite holds unsynced notes. Only `.md/.txt` notes and the memory file are removed.

## Deletes
- Tombstones for notes and memory facts, kept 90 days, then expire (a device offline longer can bring old items back). Deletes are found by comparing with what the last sync saw, or recorded directly with `deleteNote` / `deleteMemoryFact`.
- Deleted items go to Trash, never straight to nothing: notes to `<dataDir>/sync/trash/notes/<ms>/`, facts to the trash list; `listTrash()`, `restoreNote()`, `restoreMemoryFact()`. A restore revokes the tombstone and travels to the other devices.
- A note edited after it was deleted elsewhere wins and revokes the delete; a fact re-added with a later date wins. Facts have day dates, so same-day re-add loses; use restore.

## Home brain
`askHomeBrain(peerId, messages, onToken)` over the paired, encrypted channel; the serving device streams tokens from `provider.stream()` (`createMockProvider()` for tests). Refused with `brain_refused:<reason>`: `game_mode` (also if it starts mid-answer), `app_closed`, `no_model`, `busy`, `bad_request`. The host supplies `appOpen()` and `gameMode()`.

## Smoke test
`node services/sync/tools/smoke.js` (not a unit test): if Tailscale is up, listens on this machine's 100.x address for 30 s, checks it is unreachable on 127.0.0.1, prints how to pair, then stops.

Tests: `node --test services/sync/test/sync.test.js services/sync/test/tailscale.test.js services/sync/test/roles-delete-brain.test.js`
