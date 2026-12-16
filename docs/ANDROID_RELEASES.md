# Android releases and in-app updates

Every push to `main` that changes the app builds a signed Android APK on GitHub Actions and publishes it as a
GitHub Release of this (public) repository. Installed apps see **"Update available"**, download the new APK and
hand it to Android's installer. Android only; iOS is not covered.

- Workflow: `.github/workflows/android-release.yml`
- Update manifest the app reads: `https://github.com/MoeezHyper/Animal-Rescue-and-Care/releases/latest/download/update.json`
- App side: `frontend/src/services/appUpdate.js` (+ `appUpdateCore.js`), native helper module `frontend/modules/app-updater`

---

## 1. One-time setup (you do this once)

### 1.1 Create the release key (keystore)

Run in PowerShell on your laptop. Keep the file **outside the repository**.

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\keys" | Out-Null
& "C:\Program Files\Microsoft\jdk-17.0.20.101-hotspot\bin\keytool.exe" -genkeypair -v -storetype PKCS12 `
  -keystore "$env:USERPROFILE\keys\animalrescue-release.p12" -alias animalrescue `
  -keyalg RSA -keysize 4096 -validity 36500 -dname "CN=Animal Rescue, O=Animal Rescue and Care, C=PK"
```

It asks for a password. A PKCS12 keystore uses the same password for the store and the key.

**Back up the `.p12` file and its password in two places that are not this laptop** (e.g. a password manager and
a USB stick). If the key is lost, no installed app can be updated any more: every phone would have to uninstall
the app (losing its local data) and install a new one. If it leaks, someone else could publish "updates".

### 1.2 Read the certificate fingerprint (public, not a secret)

```powershell
& "C:\Program Files\Microsoft\jdk-17.0.20.101-hotspot\bin\keytool.exe" -list -v `
  -keystore "$env:USERPROFILE\keys\animalrescue-release.p12" -alias animalrescue | Select-String SHA256
```

Copy the value after `SHA256:` (the colons are fine).

### 1.3 Base64 of the keystore (for the secret)

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("$env:USERPROFILE\keys\animalrescue-release.p12")) | Set-Clipboard
```

This puts one long line on the clipboard. (Don't use `certutil -encode`: it adds header lines.) Clear the
clipboard after pasting it into GitHub.

### 1.4 Add the secrets and variables on GitHub

GitHub → the repository → **Settings → Secrets and variables → Actions**.

**Secrets** (tab "Secrets" → New repository secret):

| Name | Value |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | the clipboard from 1.3 |
| `ANDROID_KEYSTORE_PASSWORD` | the keystore password |
| `ANDROID_KEY_ALIAS` | `animalrescue` |
| `ANDROID_KEY_PASSWORD` | the same password (PKCS12) |
| `EXPO_PUBLIC_SUPABASE_URL` | **already exists** (used by the iOS workflow `ios-ipa.yml`); reused as is |
| `EXPO_PUBLIC_SUPABASE_ANON_KEY` | **already exists**; reused as is. Only ever the public **anon** key, never the service-role key |

**Variables** (tab "Variables" → New repository variable):

| Name | Value |
|---|---|
| `ANDROID_CERT_SHA256` | the fingerprint from 1.2. The build fails if the APK is signed with anything else |
| `EXPO_PUBLIC_API_URL` | *optional.* The backend URL the app starts with, e.g. `http://192.168.1.20:5000/api` or an https URL. If you leave it out, the app starts with the emulator address and you set **Profile → Server address** on the phone (section 4) |
| `MIN_SUPPORTED_VERSION_CODE` | *optional.* Installs with a lower versionCode get a **required** update (no "Later"). Default 0 = never forced |

Everything named `EXPO_PUBLIC_*` is visible inside the APK, and anyone can download releases of a public
repository. Put only public values there.

### 1.5 First release

Push to `main` (or GitHub → Actions → "Android release (APK + in-app update)" → **Run workflow** on `main`).
A cold run takes about 20–25 minutes. When it is green there is a release `v1.0.<run number>` with two files:
`animal-rescue-1.0.<run>.apk` and `update.json`.

### 1.6 First install on a phone (one time)

1. If the phone has the development build (installed with `npx expo run:android`), open it once while online and
   wait until any "N scans waiting to sync" banner is gone; then **uninstall it** (Settings → Apps →
   Integrated Animal Welfare and Rescue System → Uninstall). This is needed once because the development build is
   signed with a different (debug) key; Android refuses to update one with the other. Uninstalling removes the
   login, local caches and scheduled reminders (they come back after signing in).
2. On the phone, open `https://github.com/MoeezHyper/Animal-Rescue-and-Care/releases/latest` in the browser and
   download the `.apk`. Open it. When Android asks, allow **Install unknown apps** for the browser, then Install.
   If Play Protect warns ("App scan recommended" / "Unsafe app blocked"), choose Scan, or More details → Install anyway.
3. Open the app, sign in, allow notifications.
4. If the backend address is not right (no `EXPO_PUBLIC_API_URL`, or your laptop's IP changed): Profile →
   **Server address** (section 4).
5. Profile → **App version** shows `1.0.<run> (<1000 + run>) · Up to date`.

From now on, don't run `npx expo run:android` against that phone: it would try to replace the release app with a
debug build. Use the emulator for development.

---

## 2. How releases work

- **Trigger:** every push to `main`. Pushes that only touch Markdown, `docs/`, `ai-services/` or the iOS workflow
  don't start it. Backend-only changes run the tests but publish nothing (the app didn't change). You can always
  start it by hand (Actions → Run workflow).
- **Tests first:** backend `npm test`, frontend `node test-ondevice/run.js` and the notification host tests
  (`node test-notifications/run.mjs`). The build only runs when they pass. Locally: `cd frontend && npm test`.
- **Version:** `versionCode = 1000 + run number`, `versionName = <major>.<minor>.<run number>` (major/minor from
  `frontend/app.json`). This is patched in the CI workspace only; nothing is committed back.
- **Build:** `expo prebuild --clean`, release APK for **arm64-v8a** (all current phones), signed with your key.
- **Checks before publishing:** signed with the `ANDROID_CERT_SHA256` certificate, right package and versionCode,
  JS bundle inside, every `.tflite` model inside, only arm64 native code, plain-http backend allowed, install
  permission present.
- **Publish:** a GitHub Release `v1.0.<run>` marked *latest* with the APK and `update.json` (versionCode,
  versionName, apkUrl, size, sha256, release notes = commit messages since the previous release,
  minSupportedVersionCode, signingCertSha256). Only the newest 10 releases are kept.
- **Manual runs on another branch** (or with `abi = x86_64`) are dry runs: the APK and `update.json` are uploaded as
  a workflow artifact, nothing is published.

### What the app does

- About 5 seconds after it starts, and when it comes back to the foreground (at most every 6 hours), it reads
  `update.json`. Profile → **App version** checks at once.
- If the release is newer than the installed app, a small banner appears: **Update available · v1.0.x** with
  **What's new**, **Update** and × (**Later**: hides that version for 24 h; a newer version shows at once).
- **Update** downloads the APK (progress in the banner; you can keep using the app; Cancel keeps the part already
  downloaded and **Resume** continues it, also after the app was closed). It needs free space of about
  2.2 × the APK size + 100 MB.
- The download is checked against the size and SHA-256 in `update.json`, and the APK's package name, version and
  signing certificate are checked before Android's installer opens.
- **Install** (your tap) opens Android's installer. The first time, Android asks to allow
  **Install unknown apps** for Animal Rescue: tap **Open settings**, switch it on, go back; the install continues.
  Then confirm **Update** in Android's dialog. Your sign-in and data stay.
- Nothing is ever installed without your taps.

---

## 3. Forcing an update

Set the repository variable `MIN_SUPPORTED_VERSION_CODE` to the versionCode that every phone must have at least
(e.g. `1042`) and publish a new release. Phones below it see a "Required update" sheet without "Later".

---

## 4. Server address (backend URL) in the app

Profile → **Server address** shows the backend the app talks to and lets you change it without a new build:

1. Type the address of the computer running the backend as the phone sees it, e.g. `192.168.1.20:5000`
   (`http://` and `/api` are added if missing) or an https URL.
2. **Test & save** calls the backend's `/health`; the address is saved only if it answers like our backend.
   **Save anyway** appears when it didn't answer (e.g. the laptop is off right now).
3. It applies at once and is kept across restarts. **Use default** goes back to the build's
   `EXPO_PUBLIC_API_URL`.

Notes:
- The phone and the laptop must be on the same Wi-Fi for a LAN address; give the laptop a fixed IP (DHCP
  reservation on the router) so it doesn't change. Allow port 5000 in the Windows firewall for private networks.
- Plain `http://` works in release builds (cleartext is enabled for this app via `expo-build-properties`).
- Supabase (sign-in) doesn't depend on this setting.

---

## 5. Limits and things to know

- **Android only.** On iOS and web the updater does nothing and its UI is hidden. Development builds never prompt.
- **Download size:** the whole APK every time (about 150–170 MB, mostly the on-device AI models), even for a small
  change. Wi-Fi is recommended.
- **Keystore:** losing it means every phone must uninstall to update again; keep the backups.
- **Play Protect / Android developer verification:** sideloaded apps may get warnings. Google is rolling out
  developer verification for sideloaded apps (some countries in 2026, wider in 2027); if it reaches your phones,
  register the package `com.animalrescue.care` with your release certificate in Google's free developer
  verification for limited distribution.
- **No background download:** the download runs while the app is open; if the app is closed it resumes the next
  time. There is no notification while the app is closed.
- **versionCode** comes from the workflow run number: if the workflow file is renamed/recreated, the run number
  starts again; raise the `1000` offset in the workflow then (the app must always see a higher versionCode).
- **The first release build** is the first time this app is built in release mode: test the AI scans once with
  flight mode on, and the API screens online, before relying on it.
- Anyone can download the APK from the public releases; it contains the default backend URL and the Supabase anon
  key (Row Level Security must stay on).
