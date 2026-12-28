# Bahikhaata

A household expense tracker. Log spending by hand or import a bank statement, and see weekly, monthly and yearly totals by category. It's a PWA: install it on Android, use it offline, and share one household between family members with Google sign-in.

Every expense is **private by default**. Sharing is per expense. **The household admin can see all expenses**, including private ones, but cannot edit or delete anyone else's.

**App address (once set up):** `https://<your-username>.github.io/bahikhaata/`

## What works (v0.6.0)
- Google sign-in. Anyone with a Google account can sign in to your Firebase project and gets their own, separate household; they can see nothing of yours unless you invite them.
- First sign-in creates your household, with you as admin. Someone you invite sees a join card (with your email) when they sign in with the invited Google account and joins only if they tap **Join**.
- Bottom navigation: **Add**, **Dashboard**, **Import**, **Settings**.
- **Add** an expense: type the amount, tap a category, tap a subcategory, tap **Save**. Date defaults to today; note and merchant are optional. Pick **Income** or **Transfer** in the category chips to log those instead. **Shared with household** starts at your default (private). The app opens straight onto this form, even on a slow connection; it checks your household in the background.
- **Recent** list under the form: your expenses plus anything shared with you. **Edit** opens it in the form (editing keeps an imported row's direction, e.g. a refund stays income); **Delete** removes it, with **Undo** for a few seconds. Works offline and syncs later.
- **Dashboard:** this week, month or year by category and subcategory, compared with the previous period, a trend chart and top merchants. Views: **Mine**, **Household shared**, and for the admin **Everyone**.
- **Import** a bank statement (PDF, CSV, Excel or text): see **Import** below.
- **Settings:** account, **Firebase project**, default visibility, **Family** (admin), **Categories** (everyone: add, rename, archive or unarchive categories and subcategories), **Export** and the privacy text.
- **Export** (Settings): download your own expenses as CSV or JSON. Nothing is sent anywhere.
- Works offline after the first visit. Dark and light follow your phone.

# Setup

You need a Google account and a GitHub account. The Firebase free (Spark) plan is enough, so you don't need a card. On a phone, turn on Chrome's **⋮ → Desktop site** for the GitHub and Firebase consoles.

## 1. Put the app on GitHub Pages
1. Push this repo to GitHub as `bahikhaata` (or fork it).
2. In the repo, go to **Settings → Pages**. Set Source to **Deploy from a branch**, Branch to `main`, folder `/ (root)`, and tap **Save**.
3. After about a minute the app is at `https://<your-username>.github.io/bahikhaata/`. Until step 3 is done it asks you to connect a Firebase project.

## 2. Create the Firebase project
Use console.firebase.google.com.
1. Tap **Create a project**, name it `bahikhaata`, and turn off Google Analytics.
2. Open **Build → Authentication → Get started**.
   - Under **Sign-in method**, enable **Google**. Pick your support email and save.
   - Under **Settings → Authorized domains**, tap **Add domain** and enter `<your-username>.github.io`.
3. Open **Build → Firestore Database → Create database**. Pick a region near you (e.g. `asia-south1`) and **production mode**.
4. Tap **⚙ → Project settings → General**. Under **Your apps**, tap **</>** (Web), enter the nickname `bahikhaata`, and register. Skip Firebase Hosting.
   Copy the values from the `firebaseConfig` block.
   Don't use **Service accounts → Generate new private key**. That key is a real secret, and the app doesn't need it.

## 3. Connect the app to your project
Nothing to commit: the config is entered in the app, not stored in the repo. Open the app address. The first time on each device it shows **Connect your Firebase project**: paste the whole `firebaseConfig` block you copied (the `const firebaseConfig = { … };` lines are fine as they are) and tap **Save and continue**. It is saved on that device only (browser storage).

Later, **Settings → Firebase project** shows which project the device uses, **Copy config** copies it to send to a family member, and **Switch project** signs out and asks for another one. If a wrong config was saved, the sign-in screen has **Use a different Firebase project**.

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
2. In Chrome on Android, tap **⋮ → Install app** (or **Add to Home screen**). Bahikhaata now opens like a normal app and works offline.
3. Family members: see **Family** below.

## Family

**Privacy statement.** Everyone you invite can add their own expenses. Their expenses are private by default; they can share individual expenses with the household. As the household admin you can see all expenses, including private ones, but you cannot edit or delete theirs. Tell family members this before they join. (The app shows this on the invite form and on the join card, members see "The household admin can see all expenses." in their Settings, and the sign-in screen says it too.)

- **Inviting (admin):** **Settings → Family**, type the family member's Google account email, tap **Invite**. Emails are case-insensitive. The invite shows under **Pending invites** until it is used; **Revoke** cancels it.
- **Joining (family member):** open the app address. The first time, paste the config the admin sent (**Settings → Firebase project → Copy config** on the admin's phone), then tap **Sign in with Google** with the invited account. They see a **join card**: "You've been invited to join a household", one line per pending invite saying who sent it (the admin's Google email, which the rules check, so it cannot be faked) and for which email, the privacy notice, and a **Join** button per invite. Only join if you know the person who invited you. Someone signing in for the first time also gets **Start my own household instead**. Someone who already uses Bahikhaata (and so already has a household of their own) gets **Not now**, which opens their current household and asks again at the next app start. Nothing switches until they tap **Join**.
- **What happens to the old household when you join:** it stays where it is; the app no longer shows it. It cannot be deleted (Firestore rules never allow deleting a household), and expenses cannot be moved between households. If it is empty (you are its only member and logged nothing there), Join just works. Otherwise the card says plainly how many of your expenses stay behind and will no longer be visible to you, and asks you to confirm a second time. **If you were a member there (not its admin), you are still listed in that household and its admin can still see your expenses there, including private ones, until they remove you**; the card says so too.
- **Invites are single-use:** joining uses that invite up, so it disappears from **Pending invites**. Other pending invites for the same email stay.
- **What is private and what is shared:** every expense starts private (**Settings → Default visibility for new expenses** can change that per person), and each expense has its own **Shared with household** switch. A member sees their own expenses plus the ones anyone marked shared. The **Dashboard** offers **Mine** and **Household shared**.
- **What the admin can see:** everything in the household, including private expenses, through the extra **Everyone** view on the Dashboard. The admin cannot edit or delete anyone else's expenses. Members cannot see who else is in the household (only the admin sees the member list), and category names are visible to everyone, so give sensitive things neutral names.
- **Removing a member (admin):** **Settings → Family → Remove**. They lose access to the household straight away; their past expenses stay in the household and remain visible to the admin. The next time they open the app they see "You were removed from a household" with **Start my own household** and **Try again** (which checks for a new invite). To bring them back, invite them again: they then get the join card.

## Import

**Import** reads a bank statement on the phone and adds its transactions. Statements are read on the device and never uploaded; only the resulting expenses are saved, like ones you type. Importing needs a connection (it checks your existing expenses on the server first).

- **Files:** a PDF statement, a CSV, an Excel file (`.xlsx`, `.xls`), or a tab-delimited or HTML "Excel" download (`.xls`, `.txt`, `.tsv`; SBI's "Excel" export is often one of these). If the file holds no table, the app says so: download the statement as PDF or CSV instead.
- **PDF password:** a protected PDF asks for its password ("Enter the PDF password", then "Wrong password, try again"). The password is used on the device only and never stored.
- **Preview:** before anything is saved you see every new row with its category (from your rules where one matches), the totals, newest or oldest first, and the balance check: "Running balance checks out on every row", "N of M rows verified" when some balances could not be read, or "No balances could be read, so rows could not be verified" (e.g. a CSV without a Balance column). Enter the **opening balance** to also check the closing balance.
- **Flags:** rows that need a look are marked (unreadable date or amount, both debit and credit, balance does not add up, possible match to an entry you added by hand, looks already imported). A row with a bad date, a missing amount or no category cannot be imported until you fix or skip it; other flags never block. "Always do this for <merchant>" saves a rule for next time.
- **Re-importing is safe:** each row gets a key from the statement, so importing the same or an overlapping statement skips what is already saved (also rows you deleted). A row with the same date, amount and direction as one an earlier import saved (for example the same statement imported before as CSV) is flagged "Looks already imported" and starts unticked. If an import stops halfway, import the same file again to save the rest.
- **"Already imported? Include anyway":** a skipped row without a bank reference on the statement's first or last day may be a different transaction with the same details; tick it to import it.
- **No transactions found:** if the table header is not recognised you can pick the columns by hand. For a PDF, a masked layout diagnostic (letters become `a`, digits `9`, positions kept) can be copied with **Copy** and sent to whoever maintains the app; it contains no names, amounts or numbers from the statement.

## Notes
- **Setup error `failed-precondition`:** the `invites.email` index (step 4) is not deployed yet. Deploy it, wait a few minutes, and tap **Try again**.
- **Sign-in problems:** `auth/unauthorized-domain` means `<your-username>.github.io` is missing from **Authorized domains**. If Google sign-in fails inside the installed app, sign in once in a normal Chrome tab.
- **Old version showing:** close the installed app fully and reopen it once or twice. **Settings** shows the version at the bottom.
- **Shipping changes:** bump `VERSION` in `src/app.js`, `version` in `package.json` and `CACHE` in `sw.js` together (`npm test` checks they agree and that `sw.js` lists every app file). The service worker serves the app from its cache and fetches a new version in the background, so phones show it from the next start.
- **Privacy:** no analytics and no third-party calls. Apart from Google sign-in and Firestore, nothing leaves the device. Statements you import are read on the device and never uploaded.
- **Signing out** does not wipe the data already cached on the device (Firestore's offline copy). On a shared phone, clear the site's data in Chrome after signing out.
- **No Content-Security-Policy** is set (GitHub Pages cannot send headers); every user-entered text is escaped before display. Accepted for v0.5.

# Development

No build step: the app is plain ES modules served as static files. Libraries are vendored in `vendor/` at pinned versions and precached by the service worker.

```sh
npm install
npm test                 # unit tests (no emulator): money, dates, forms, aggregates, import pipeline, service worker
npm run test:rules       # Firestore rules + household bootstrap, against the emulator
python3 -m http.server 5173   # or: npx serve .   then open http://localhost:5173
```

- **Try the UI without a Firebase project (emulator mode).** Dev only. In one terminal start the local emulators (JDK 21+, see below):
  ```sh
  PATH=/opt/homebrew/opt/openjdk/bin:$PATH npx firebase emulators:start --only auth,firestore --project demo-bahikhaata
  ```
  In another, serve the app (`python3 -m http.server 5173`) and open `http://localhost:5173/?emulator=1` (or `http://127.0.0.1:5173/?emulator=1`). Tap **Sign in with Google**: the Auth emulator shows a fake account picker; **Add new account** with any made-up email (no password, nothing real). Data lives only in the emulator and is gone when it stops. Emulator mode is on only for `localhost`/`127.0.0.1` with `?emulator=1`; on any other host the flag is ignored. To try two people at once, sign in as one on `localhost` and the other on `127.0.0.1` (separate sign-in state). To put the second person in the first one's household, invite their made-up email in the first one's **Settings → Family**; when the second one signs in they see the join card and tap **Join**. Emulator accounts created through the fake picker may have `emailVerified: false`, and the rules only let a verified email join: if no join card appears, mark the account verified in the Auth emulator first (for example its REST API `accounts:update` with `emailVerified: true` and `Authorization: Bearer owner`).
- `npm run test:rules` runs the Firestore emulator, which needs **JDK 21 or newer**. On macOS: `brew install openjdk`, then run it as `PATH=/opt/homebrew/opt/openjdk/bin:$PATH npm run test:rules`.
- **Firebase SDK:** `vendor/firebase/<version>/` holds the browser builds of `firebase-app`, `firebase-auth` and `firebase-firestore`, copied from the pinned npm `firebase` package by `npm run vendor:firebase` (which points their internal import at the local copy). To upgrade, change the version in `package.json` (at least two weeks old), `npm install`, `npm run vendor:firebase`, then update the version in the import paths in `src/app.js` and `src/auth.js`, the list in `sw.js`, and bump `CACHE`.
- **Chart.js:** `vendor/chartjs/<version>/chart.umd.min.js` is the UMD build copied from the pinned npm `chart.js` package (devDependency) by `npm run vendor:chartjs` (`scripts/vendor-chartjs.mjs`, which also copies its MIT licence file). It is loaded from `src/charts.js` on first use of the Dashboard and precached by the service worker; there is no CDN at runtime. To upgrade, change the version in `package.json` (at least two weeks old), `npm install`, `npm run vendor:chartjs`, then update the path in `src/charts.js` and `sw.js` and bump `CACHE`.
- **pdf.js (statement import):** `vendor/pdfjs/<version>/` holds the pdf.js browser build, `pdf.min.mjs` and its worker `pdf.worker.min.mjs`, copied from the pinned npm `pdfjs-dist` package (devDependency) by `npm run vendor:pdfjs` (`scripts/vendor-pdfjs.mjs`, which also copies its Apache-2.0 licence). `src/import/pdfItems.js` imports it on first use and points pdf.js at the vendored worker; both files are precached by the service worker, there is no CDN at runtime, and statements are read on the device. Unit tests use the package's legacy (Node) build instead, and the synthetic statement PDFs in `tests/fixtures/makeStatement.js` are drawn with `pdfkit` (devDependency only; it can write password-protected PDFs). To upgrade, change the version in `package.json` (at least two weeks old), `npm install`, `npm run vendor:pdfjs`, then update `PDFJS_VERSION` in `src/import/pdfItems.js` and the paths in `sw.js`, and bump `CACHE`.
- **SheetJS (CSV/Excel import):** `vendor/sheetjs/<version>/xlsx.mjs` is copied from the pinned npm `xlsx` package (SheetJS CDN tarball, devDependency) by `npm run vendor:sheetjs`. `src/import/sheet.js` loads it on first use and the service worker precaches it; values are read raw so dates are never locale-formatted. To upgrade, change the version in `package.json` (at least two weeks old), `npm install`, `npm run vendor:sheetjs`, then update `SHEETJS_VERSION` in `src/import/sheet.js` and the path in `sw.js`, and bump the version.
- **Icons:** placeholders drawn by `python3 scripts/make-icons.py` from the same shapes as `icons/icon.svg`.
