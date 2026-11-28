# Spendmark

A household expense tracker. Log spending by hand or import a bank statement, and see weekly, monthly and yearly totals by category. It's a PWA: install it on Android, use it offline, and share one household between family members with Google sign-in.

Every expense is **private by default**. Sharing is per expense. **The household admin can see all expenses**, including private ones, but cannot edit or delete anyone else's.

**App address (once set up):** `https://<your-username>.github.io/spendmark/`

## What works so far (v0.5.0)
- Google sign-in.
- First sign-in creates your household, with you as admin. Someone you invite joins your household when they sign in with the invited Google account. Anyone else who signs in gets their own, separate household.
- Bottom navigation: **Add**, **Dashboard**, **Import**, **Settings**.
- **Family:** the admin invites, revokes invites and removes members in **Settings**; everyone picks their default visibility there (see **Family** below).
- **Add** an expense: type the amount, tap a category, tap a subcategory, tap **Save**. Date defaults to today; note and merchant are optional. Pick **Income** or **Transfer** in the category chips to log those instead. **Shared with household** starts at your default (private).
- **Recent** list under the form: your expenses plus anything shared with you. **Edit** opens it in the form; **Delete** removes it, with **Undo** for a few seconds. Works offline and syncs later.
- Works offline after the first visit. Dark and light follow your phone.

# Setup

You need a Google account and a GitHub account. The Firebase free (Spark) plan is enough, so you don't need a card. On a phone, turn on Chrome's **⋮ → Desktop site** for the GitHub and Firebase consoles.

## 1. Put the app on GitHub Pages
1. Push this repo to GitHub as `spendmark` (or fork it).
2. In the repo, go to **Settings → Pages**. Set Source to **Deploy from a branch**, Branch to `main`, folder `/ (root)`, and tap **Save**.
3. After about a minute the app is at `https://<your-username>.github.io/spendmark/`. Until step 3 is done it shows the sign-in screen with a "Firebase isn't set up yet" notice.

## 2. Create the Firebase project
Use console.firebase.google.com.
1. Tap **Create a project**, name it `spendmark`, and turn off Google Analytics.
2. Open **Build → Authentication → Get started**.
   - Under **Sign-in method**, enable **Google**. Pick your support email and save.
   - Under **Settings → Authorized domains**, tap **Add domain** and enter `<your-username>.github.io`.
3. Open **Build → Firestore Database → Create database**. Pick a region near you (e.g. `asia-south1`) and **production mode**.
4. Tap **⚙ → Project settings → General**. Under **Your apps**, tap **</>** (Web), enter the nickname `spendmark`, and register. Skip Firebase Hosting.
   Copy the values from the `firebaseConfig` block.
   Don't use **Service accounts → Generate new private key**. That key is a real secret, and the app doesn't need it.

## 3. Connect the app to your project
Open `firebase-config.js` and replace every `REPLACE_WITH_...` value with the matching value you copied:
```js
export const firebaseConfig = {
  apiKey: '…',
  authDomain: '<project-id>.firebaseapp.com',
  projectId: '<project-id>',
  storageBucket: '…',
  messagingSenderId: '…',
  appId: '…',
};
```
Also bump `CACHE` in `sw.js` (for example `spendmark-v0.1.1`) so installed copies pick up the change. Commit and push.

The `apiKey` isn't a secret. It only names your project. The security rules (next step) are what keep each household's data private.

## 4. Deploy the security rules and index
The rules are in `firestore.rules`, and `firestore.indexes.json` adds the one index the invite lookup needs. From a laptop with Node.js:
```sh
npm install
npx firebase login
npx firebase deploy --only firestore:rules,firestore:indexes --project <project-id>
```
**Phone-only alternative:**
1. Firestore Database → **Rules**: replace everything with the contents of `firestore.rules`, then tap **Publish**.
2. Firestore Database → **Indexes → Single field → Add exemption**: collection ID `invites`, field path `email`. Turn on **Ascending** for both **Collection** and **Collection group** scope, and save.

Use **Firestore Database**, not **Realtime Database**. Deploy the rules again whenever `firestore.rules` changes.

## 5. Sign in and install
1. Open the app and tap **Sign in with Google**. Your household is created on the first sign-in, with you as admin.
2. In Chrome on Android, tap **⋮ → Install app** (or **Add to Home screen**). Spendmark now opens like a normal app and works offline.
3. Family members: see **Family** below.

## Family

**Privacy statement.** Everyone you invite can add their own expenses. Their expenses are private by default; they can share individual expenses with the household. As the household admin you can see all expenses, including private ones, but you cannot edit or delete theirs. Tell family members this before they join. (The app shows this on the invite form and on the join card, members see "The household admin can see all expenses." in their Settings, and the sign-in screen says it too.)

- **Inviting (admin):** **Settings → Family**, type the family member's Google account email, tap **Invite**. Emails are case-insensitive. The invite shows under **Pending invites** until it is used; **Revoke** cancels it.
- **Joining (family member):** open the app address and tap **Sign in with Google** with the invited account. Someone signing in for the first time joins straight away. Someone who already uses Spendmark (and so already has a household of their own) sees a **join card** the next time they open the app: "You've been invited to join a household", with the invited email, the privacy notice, and **Join** / **Not now**. Nothing switches until they tap **Join**. **Not now** opens their current household and asks again at the next app start.
- **What happens to the old household when you join:** it stays where it is, unreachable from the app. It cannot be deleted (Firestore rules never allow deleting a household), and expenses cannot be moved between households. If it is empty (you are its only member and logged nothing there), Join just works. Otherwise the card says plainly how many of your expenses stay behind and will no longer be visible to you, and asks you to confirm a second time.
- **Invites are single-use:** joining uses the invite up, so it disappears from **Pending invites**.
- **What is private and what is shared:** every expense starts private (**Settings → Default visibility for new expenses** can change that per person), and each expense has its own **Shared with household** switch. A member sees their own expenses plus the ones anyone marked shared. The **Dashboard** offers **Mine** and **Household shared**.
- **What the admin can see:** everything in the household, including private expenses, through the extra **Everyone** view on the Dashboard. The admin cannot edit or delete anyone else's expenses. Members cannot see who else is in the household (only the admin sees the member list), and category names are visible to everyone, so give sensitive things neutral names.
- **Removing a member (admin):** **Settings → Family → Remove**. They lose access to the household straight away; their past expenses stay in the household and remain visible to the admin. The next time they open the app they see "You were removed from a household" with **Start my own household** and **Try again** (which checks for a new invite). To bring them back, invite them again: they then get the join card.

## Notes
- **Sign-in problems:** `auth/unauthorized-domain` means `<your-username>.github.io` is missing from **Authorized domains**. If Google sign-in fails inside the installed app, sign in once in a normal Chrome tab.
- **Old version showing:** close the installed app fully and reopen it once or twice. **Settings** shows the version at the bottom.
- **Shipping changes:** bump `VERSION` in `src/app.js` and `CACHE` in `sw.js` so phones fetch the new files.
- **Privacy:** no analytics and no third-party calls. Apart from Google sign-in and Firestore, nothing leaves the device. Statements you import are read on the device and never uploaded.

# Development

No build step: the app is plain ES modules served as static files. Libraries are vendored in `vendor/` at pinned versions and precached by the service worker.

```sh
npm install
npm test                 # unit tests (money, dates, entry form, emulator guard)
npm run test:rules       # Firestore rules + household bootstrap, against the emulator
python3 -m http.server 5173   # or: npx serve .   then open http://localhost:5173
```

- **Try the UI without a Firebase project (emulator mode).** Dev only. In one terminal start the local emulators (JDK 21+, see below):
  ```sh
  PATH=/opt/homebrew/opt/openjdk/bin:$PATH npx firebase emulators:start --only auth,firestore --project demo-spendmark
  ```
  In another, serve the app (`python3 -m http.server 5173`) and open `http://localhost:5173/?emulator=1` (or `http://127.0.0.1:5173/?emulator=1`). Tap **Sign in with Google**: the Auth emulator shows a fake account picker; **Add new account** with any made-up email (no password, nothing real). Data lives only in the emulator and is gone when it stops. Emulator mode is on only for `localhost`/`127.0.0.1` with `?emulator=1`; on any other host the flag is ignored. To try two people at once, sign in as one on `localhost` and the other on `127.0.0.1` (separate sign-in state). To put the second person in the first one's household, invite their made-up email in the first one's **Settings → Family** before the second one signs in for the first time. Emulator accounts created through the fake picker may have `emailVerified: false`, and the rules only let a verified email join: if joining does not happen, mark the account verified in the Auth emulator first (for example its REST API `accounts:update` with `emailVerified: true` and `Authorization: Bearer owner`).
- `npm run test:rules` runs the Firestore emulator, which needs **JDK 21 or newer**. On macOS: `brew install openjdk`, then run it as `PATH=/opt/homebrew/opt/openjdk/bin:$PATH npm run test:rules`.
- **Firebase SDK:** `vendor/firebase/<version>/` holds the browser builds of `firebase-app`, `firebase-auth` and `firebase-firestore`, copied from the pinned npm `firebase` package by `npm run vendor:firebase` (which points their internal import at the local copy). To upgrade, change the version in `package.json` (at least two weeks old), `npm install`, `npm run vendor:firebase`, then update the version in the import paths in `src/app.js` and `src/auth.js`, the list in `sw.js`, and bump `CACHE`.
- **Chart.js:** `vendor/chartjs/<version>/chart.umd.min.js` is the UMD build copied from the pinned npm `chart.js` package (devDependency) by `npm run vendor:chartjs` (`scripts/vendor-chartjs.mjs`, which also copies its MIT licence file). It is loaded from `src/charts.js` on first use of the Dashboard and precached by the service worker; there is no CDN at runtime. To upgrade, change the version in `package.json` (at least two weeks old), `npm install`, `npm run vendor:chartjs`, then update the path in `src/charts.js` and `sw.js` and bump `CACHE`.
- **pdf.js (statement import):** `vendor/pdfjs/<version>/` holds the pdf.js browser build, `pdf.min.mjs` and its worker `pdf.worker.min.mjs`, copied from the pinned npm `pdfjs-dist` package (devDependency) by `npm run vendor:pdfjs` (`scripts/vendor-pdfjs.mjs`, which also copies its Apache-2.0 licence). `src/import/pdfItems.js` imports it on first use and points pdf.js at the vendored worker; both files are precached by the service worker, there is no CDN at runtime, and statements are read on the device. Unit tests use the package's legacy (Node) build instead, and the synthetic statement PDFs in `tests/fixtures/makeStatement.js` are drawn with `pdfkit` (devDependency only; it can write password-protected PDFs). To upgrade, change the version in `package.json` (at least two weeks old), `npm install`, `npm run vendor:pdfjs`, then update `PDFJS_VERSION` in `src/import/pdfItems.js` and the paths in `sw.js`, and bump `CACHE`.
- **Icons:** placeholders drawn by `python3 scripts/make-icons.py` from the same shapes as `icons/icon.svg`.
