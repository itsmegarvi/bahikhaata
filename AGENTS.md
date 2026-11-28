# AGENTS.md: setting up Bahikhaata for a user

These are instructions for an AI assistant, browser agent or coding agent asked to "set up Bahikhaata for me." Follow them in order. Everything the user stores lives in **their own** Firebase project, and the app is served from **their own** GitHub Pages site. The app has no server of its own and nothing to configure besides `firebase-config.js`.

Bahikhaata is meant to be set up on a phone (Android, Chrome) with the user's personal Google account, so every step below has a console route that needs no laptop. CLI alternatives are given where they save time.

## 0. Decide the path (ask the user if it's unclear)

- **Own setup (default):** the user runs their own copy: their GitHub repo (`<user>/bahikhaata`, the owner's is `itsmegarvi/bahikhaata`, or a fork), their Firebase project, their Pages URL. Do steps 1 to 5.
- **Joining a family member's household:** nothing to set up. The user opens the admin's app address, taps **Sign in with Google** with the Google account the admin invited, and taps **Join** on the join card (README, **Family**). Skip to step 4. Never create a second Firebase project for this.

Below, `APP_URL` means `https://<user>.github.io/bahikhaata/` and `APP_ORIGIN` means `https://<user>.github.io`.

## Steps the user must do themselves

Agents must not create accounts, type passwords or approve consent screens for the user. Ask the user to:

1. Sign in to **GitHub** (needed to edit the repo and turn on Pages).
2. Sign in to **console.firebase.google.com** with the Google account they want to use for the app. This account owns the Firebase project. It does not have to be the account they sign in to the app with, but it usually is.
3. Decide whether the repo may be **public** (see step 1). That is their choice, not yours.
4. Tap **Sign in with Google** inside Bahikhaata at the end (step 4).

Once the user is signed in, you can do everything else in their browser session or CLI.

## 1. GitHub Pages

GitHub Pages on a free GitHub account only serves **public** repos (a private repo needs a paid plan). If the repo is private, ask the user to choose:

- **Make it public.** Nothing in the repo is a secret: `firebase-config.js` only names the Firebase project, and the Firestore rules (`firestore.rules`) are what keep data private. Before they do, tell them the commit history shows the author email on each commit, so they should be comfortable with that address being public (`git log --format='%ae' | sort -u`). Settings → General → Danger Zone → *Change repository visibility*.
- **Or keep it private** and host it another way (for example Firebase Hosting from a laptop). That is outside this file.

Then, in the repo: **Settings → Pages**, Source *Deploy from a branch*, Branch `main`, folder `/ (root)`, **Save**. After about a minute the app is at `APP_URL`. Until step 3 is done it shows the sign-in screen with a "Firebase isn't set up yet" notice. That is expected. The repo already contains `.nojekyll`.

## 2. Firebase project (console.firebase.google.com)

| # | Action | Where |
|---|---|---|
| 1 | Create a project named `bahikhaata` with Google Analytics **off**. Note the project ID (`PROJECT_ID`). | Console home → *Create a project* |
| 2 | Enable the **Google** sign-in provider (support email = the user's email). | `/project/PROJECT_ID/authentication/providers` |
| 3 | Add `<user>.github.io` to **Authorized domains**. | Authentication → *Settings* → *Authorized domains* |
| 4 | Create **Cloud Firestore** (not Realtime Database) in **production mode**, in a region near the user (e.g. `asia-south1`). | Build → *Firestore Database* → *Create database* |
| 5 | Replace the Firestore rules with the whole contents of [`firestore.rules`](firestore.rules) and **Publish**. | Firestore → *Rules* tab |
| 6 | Add the invite index: *Indexes* → *Single field* → *Add exemption*. Collection ID `invites`, field path `email`, turn on **Ascending** for **Collection** and for **Collection group** scope, save. Wait until it shows as enabled. | Firestore → *Indexes* tab |
| 7 | Register a **Web app** (`</>`) named `bahikhaata` and skip Hosting. Copy the `firebaseConfig` object (`apiKey`, `authDomain`, `projectId`, `storageBucket`, `messagingSenderId`, `appId`). | ⚙ *Project settings* → *General* → *Your apps* |

Don't go to *Service accounts* and don't generate a private key. The app only needs the public web config.

**CLI alternative.** Use this if you have a shell in a clone of the repo and the user has run `npx firebase login`:

```sh
npm install
npx firebase projects:create bahikhaata-<suffix> --display-name bahikhaata
npx firebase firestore:databases:create "(default)" --location=asia-south1 --project bahikhaata-<suffix>
npx firebase apps:create web bahikhaata --project bahikhaata-<suffix>
npx firebase apps:sdkconfig web --project bahikhaata-<suffix>        # prints firebaseConfig
npx firebase deploy --only firestore:rules,firestore:indexes --project bahikhaata-<suffix>
```

`firebase.json` and `firestore.indexes.json` are already in the repo. Steps 2 and 3 (the Google provider and Authorized domains) still need the console.

## 3. Connect the app to the Firebase project

Put the copied config into `firebase-config.js` (replace every `REPLACE_WITH_...` value; keep the file's `export const firebaseConfig = { ... };` shape). On a phone, use the GitHub web editor: open `https://github.com/<user>/bahikhaata/blob/main/firebase-config.js` (Chrome → ⋮ → *Desktop site*), tap the pencil, paste, and **Commit changes** to `main`. Pages redeploys in about a minute.

Then check the **service worker cache**: the app serves its files from a versioned cache.

- If the user has **never opened** the app, you're done: no old copy exists.
- If the app was already opened (it showed the "Firebase isn't set up yet" notice), the phone holds the old `firebase-config.js`. Bump the version in all three places in one commit, then have the user close and reopen the app once or twice: `VERSION` in `src/app.js`, `version` in `package.json` (and the two `version` fields at the top of `package-lock.json`), and `CACHE` in `sw.js` (`bahikhaata-v<version>`). `npm test` checks that they agree.

Don't edit `firestore.rules`. If you change it, republish it (step 2.5) and tell the user.

## 4. Hand over to the user

Ask the user to:

1. Open `APP_URL` in Chrome and tap **Sign in with Google** (`#signInBtn`) with their personal Google account. Their household is created on this first sign-in, with them as admin.
2. Tap **⋮ → Install app** to add it to the home screen.
3. For family: **Settings → Family**, enter the family member's Google email, **Invite**. Read them the privacy notice shown above the form first (the admin can see all expenses, including private ones, but cannot edit or delete them).

## 5. Check that it worked

- The sign-in screen shows no "Firebase isn't set up yet" notice, and **Sign in with Google** completes.
- **Add** an expense (amount, category, subcategory, **Save**). It appears under the recent list, and on the **Dashboard** for the current period.
- **Settings** shows the **Family** card (the user is admin) and the version at the bottom (currently 0.5.1).
- Turn on airplane mode and reload the installed app: it still opens and an expense can be added, and it syncs after reconnecting.
- Optional: **Import** a real statement (PDF, CSV or Excel). The README's **Import** section explains the preview and the checks.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `auth/unauthorized-domain` on sign-in | Add `<user>.github.io` to Firebase Authorized domains (step 2.3). |
| Firestore `permission-denied` | The rules weren't published, or they were pasted into Realtime Database. Redo step 2.5 in Cloud Firestore. |
| Setup error `failed-precondition` | The `invites.email` collection-group index (step 2.6) is missing or still building. Wait a few minutes, then **Try again**. |
| "Firebase isn't set up yet" still shows | `firebase-config.js` still has placeholders, or the phone holds the old copy: bump the version (step 3) and reopen the app. |
| Google sign-in fails inside the installed app | Sign in once in a normal Chrome tab, then reopen the app. |
| Old version still showing | Close the installed app fully and reopen it once or twice. The service worker updates on the next start. |
| Family member never sees the join card | They must sign in with the exact Google account that was invited (case does not matter), and the index in step 2.6 must be enabled. |

## Don't

- Don't put another person's Firebase config into the owner's `firebase-config.js`. Every person or family runs one Firebase project; people who join a household use the admin's app address.
- Don't create GitHub, Google or Firebase accounts, approve consent screens or enter passwords for the user.
- Don't generate a service-account key, and don't commit one.
- Don't change `firestore.rules` to "make something work": the rules are the privacy boundary between family members. If a rules error appears, check the steps above first.
- Don't skip telling the user the privacy statement before they invite family.
