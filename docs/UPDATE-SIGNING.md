<!-- Built by Hari - MIT License -->
# Signed updates

GitHub Releases are not trusted on their own. Every release manifest (`latest.yml`, `beta.yml`, and the `-mac` / `-linux` variants) carries the sha512 of the installer; **we sign that manifest with our own Ed25519 key**. The app embeds the public key and refuses an update whose signature does not verify, **before** electron-updater downloads anything.

## What the app checks (`packages/updater`)

1. It fetches `<manifest>` and `<manifest>.sig` from the release tag `v<version>` (https, GitHub hosts only, 256 KB limit).
2. The signature must verify with the embedded public key.
3. The signed version must equal the announced version and be **newer** than the installed one (no downgrade, no replay of an old signed release).
4. Every sha512 electron-updater announced must appear in the signed manifest, so the file it downloads is the signed one.
5. Only then `downloadUpdate()` runs. Any failure emits an `error` event with `code: 'UPDATE_SIGNATURE'` and nothing is downloaded or installed.

`createUpdater` throws if `publicKey`, `owner` or `repo` is missing. There is no silent unsigned mode (`insecureAllowUnsigned: true` exists for development only).

## One-time setup

```powershell
node scripts/gen-update-key.js D:\private\hari-keys
```

This writes `update-signing.key` (private) and `update-signing.pub` into the folder you choose and prints the public key. It **refuses a folder inside any git work tree**. Paste the public key into the app (`template/src/update-config.js`, `publicKey`).

## Each release

```powershell
$env:HARI_UPDATE_KEY_FILE = 'D:\private\hari-keys\update-signing.key'
scripts/release.ps1 -AppDir template -Kind stable     # runs scripts/sign-update.js, uploads manifests and .sig files
```

`release.ps1` stops if `HARI_UPDATE_KEY_FILE` is not set. The key path comes from the environment only and is never stored in the repo.

## Back up the key

**Losing the private key means no more updates:** installed apps only accept signatures from the key they embed, so the only way out would be asking every user to reinstall. Keep two offline copies (for example an encrypted USB stick and a password manager attachment), in different places. Never commit it, email it or put it in cloud storage you do not control. If it leaks, treat it as a break: ship a new build with a new public key by a channel users trust (a fresh installer), and stop signing with the old key.

## Still recommended

Windows code signing with `publisherName`, two-factor sign-in on the GitHub account, and a protected release process. The manifest signature covers a hijacked GitHub account; code signing covers SmartScreen and a stolen signing key.
