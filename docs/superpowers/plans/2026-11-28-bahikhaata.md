# Bahikhaata Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build Bahikhaata, a multi-user expense tracker PWA with a dashboard, on-device SBI PDF statement import, and private-by-default family sharing.

**Architecture:** A no-build-step ES-module PWA on GitHub Pages, backed by Firebase Auth and Firestore with household-scoped data. All aggregation and statement parsing run in the browser. Pure logic lives in small modules under `src/` and is tested with Node's built-in test runner. Firestore rules are tested in the Firebase emulator.

**Tech Stack:** Vanilla ES modules, Firebase (Auth, Firestore), pdf.js, SheetJS, Chart.js (all vendored, pinned), Node 20 `node --test`, `@firebase/rules-unit-testing`, `pdf-lib` (fixtures only).

**Spec:** `docs/superpowers/specs/2026-11-28-bahikhaata-design.md`. Read it before starting. Section numbers below refer to it.

## Global Constraints

- No build step. Plain ES modules served as static files.
- Money is integer paise. Dates are `YYYY-MM-DD` local-date strings. Never use floats for money or UTC for grouping.
- Libraries are vendored in `vendor/`, pinned to exact versions at least two weeks old, and cached by the service worker so the app and import work offline.
- Statement files never leave the device. Only confirmed rows are saved. Passwords are kept in memory only.
- Transfers are excluded from every total. Income is never netted against expenses in category charts.
- Expenses default to `private`. Only the owner edits or deletes an expense. The admin can read all, but cannot write other members' data.
- Manual-vs-import merge window is 3 days, same amount, unlinked manual entry only.
- Follow Shelfmark's look (dark/light theme, accent colour) and its Firebase config and sign-in approach (`../shelfmark/firebase-config.js`, `../shelfmark/app.js`).
- Logging an expense takes about 3 taps plus the amount from app open.

## Review Focus

1. **Indian digit grouping and Dr/Cr suffixes:** `1,23,456.78` and `1,234.56 CR` parse to the right paise and side. (Task 1, Task 10)
2. **PDF with no table, or a table with zero rows:** shows "couldn't find transactions" and the manual-mapping screen, never an empty "success". (Task 9, Task 14)
3. **Identical same-day rows with no reference number** (two Rs 50 UPI payments to the same payee): both import, and a re-import adds neither. (Task 12)
4. **Wrong or cancelled PDF password:** a clear message and a retry, no crash, and the password is never stored. (Task 8)
5. **Week and month boundaries:** Sunday-night entries land in the right week (weeks run Monday to Sunday), and 31 Jan to 1 Feb splits correctly. (Task 1, Task 6)

---

## Phase 1: Foundation

### Task 1: Scaffold, money and date helpers

**Files:**
- Create: `package.json` (`"type":"module"`, dev deps only, scripts `test`, `test:rules`), `.gitignore`, `src/money.js`, `src/dates.js`, `tests/money.test.js`, `tests/dates.test.js`

**Interfaces:**
- Produces:
  - `parseAmount(text: string): {paise: number, side: 'dr'|'cr'|null} | null`
  - `formatRupees(paise: number): string`
  - `parseStatementDate(text: string): string | null`
  - `todayLocal(now?: Date): string`
  - `periodRange(kind: 'week'|'month'|'year', anchor: string): {start: string, end: string}`
  - `shiftPeriod(kind, anchor: string, delta: number): string`

- [ ] **Step 1: `git init`, then write failing tests.** In `money.test.js`: `parseAmount('1,23,456.78')` → `{paise: 12345678, side: null}`; `parseAmount('Rs. 250')` → paise 25000; `parseAmount('1,234.56 CR')` → `{paise: 123456, side: 'cr'}`; `'12.5 Dr'` → `{paise:1250, side:'dr'}`; `parseAmount('')` and `'abc'` → `null`; `formatRupees(12345678)` → `'₹1,23,456.78'`. In `dates.test.js`: `parseStatementDate` maps `'01/02/2025'`, `'1 Feb 2025'`, `'01-Feb-2025'`, `'01-02-25'` all to `'2025-02-01'` (day first), and `'31/13/2025'` → `null`; `periodRange('week','2025-02-02')` (a Sunday) → `{start:'2025-01-27', end:'2025-02-02'}`; `periodRange('month','2025-02-15')` → `2025-02-01..2025-02-28`; `periodRange('year','2025-06-01')` → `2025-01-01..2025-12-31`; `shiftPeriod('month','2025-01-31',1)` → a date in February 2025.
- [ ] **Step 2: Run `node --test tests/` and confirm the failures.** Expected: FAIL, modules missing.
- [ ] **Step 3: Implement the functions in `src/money.js` and `src/dates.js`.** Use string/integer arithmetic for amounts and `Intl` en-IN for grouping. Use local-date construction (`new Date(y, m-1, d)`) for dates, never `toISOString()`.
- [ ] **Step 4: Run `node --test tests/`.** Expected: all pass.
- [ ] **Step 5: Commit.** `git add -A && git commit -m "feat: scaffold, money and date helpers"`

### Task 2: Firestore rules and emulator tests

**Files:**
- Create: `firestore.rules`, `firebase.json`, `tests/rules/firestore.rules.test.js`

**Interfaces:**
- Produces: the data model in section 6. Paths: `households/{hid}`, `.../invites/{email}`, `.../members/{uid}`, `.../categories/{id}`, `.../subcategories/{id}`, `.../expenses/{id}`, `.../imports/{id}`.

- [ ] **Step 1: Write failing emulator tests** (using `@firebase/rules-unit-testing`) with an admin, member B, outsider C, and B invited by email `b@example.com` with `email_verified: true`:
  - admin reads B's private expense: allowed; B reads admin's private expense: denied; outsider reads anything: denied.
  - B reads admin's `visibility:'shared'` expense via a query `where('visibility','==','shared')`: allowed.
  - B queries all expenses with no filter: denied. Admin queries all: allowed.
  - B creates an expense with `ownerUid` = B: allowed; with `ownerUid` = admin: denied. Admin updates or deletes B's expense: denied. B updates own: allowed.
  - B creates `members/B` with an invite for their verified email: allowed; without an invite: denied; with an unverified email: denied.
  - Admin creates the household with `adminUid` = self and its own `members` doc: allowed. Anyone else writing the household doc: denied.
  - Category delete: denied for everyone (archive is an update).
- [ ] **Step 2: Run `npm run test:rules` (wraps `firebase emulators:exec --only firestore`).** Expected: FAIL.
- [ ] **Step 3: Write `firestore.rules`** implementing section 6 "Security rules (intent)". Membership is `exists(.../members/$(request.auth.uid))`; the admin check reads `get(households/{hid}).data.adminUid`.
- [ ] **Step 4: Run `npm run test:rules`.** Expected: all pass.
- [ ] **Step 5: Commit.** `git add -A && git commit -m "feat: firestore rules with emulator tests"`

### Task 3: App shell, auth, household bootstrap, offline

**Files:**
- Create: `index.html`, `styles.css`, `manifest.webmanifest`, `sw.js`, `firebase-config.js` (placeholder values, real ones filled by the owner), `src/app.js`, `src/auth.js`, `src/db.js`, `README.md` (Firebase and Pages setup, mirroring Shelfmark's)
- Test: `tests/rules/bootstrap.test.js`

**Interfaces:**
- Consumes: rules from Task 2.
- Produces:
  - `signIn(): Promise<User>`, `signOut(): Promise<void>`, `onUser(cb): () => void` in `src/auth.js`
  - `ensureHousehold(user): Promise<{hid: string, role: 'admin'|'member'}>` in `src/db.js`: if the user has a `members` doc somewhere (found via a `users/{uid}` pointer doc `{hid}`) return it, else if an invite exists for their verified email join, else create a new household as admin.
  - `firestore.rules` gains read/write access for `users/{uid}` pointer docs by that uid only.

- [ ] **Step 1: Write failing emulator test** `bootstrap.test.js`: first sign-in creates a household with `adminUid` = user, a `members/{uid}` doc and the `users/{uid}` pointer; second call returns the same `hid`; a second user with an invite joins as `member`; a second user without an invite gets their own household (they are not silently added to someone else's).
- [ ] **Step 2: Run it.** Expected: FAIL.
- [ ] **Step 3: Implement `ensureHousehold` and the pointer-doc rule.** Then build the shell: sign-in screen, bottom nav (Add, Dashboard, Import, Settings), theme from system preference, manifest and icons, and a service worker that precaches the shell and `vendor/`. Vendor Firebase the same way Shelfmark does. Use Shelfmark's Google sign-in approach.
- [ ] **Step 4: Run `npm run test:rules` and the manual checks:** serve with `npx serve .`, sign in on laptop and on the Android phone, install the PWA, switch to airplane mode, reload. Expected: tests pass; the app loads offline and shows the sign-in state or cached data.
- [ ] **Step 5: Commit.** `git add -A && git commit -m "feat: app shell, auth, household bootstrap, offline"`

---

## Phase 2: Manual entry and dashboard

### Task 4: Categories and data access

**Files:**
- Create: `src/seed.js`, extend `src/db.js`
- Test: `tests/seed.test.js`

**Interfaces:**
- Produces in `src/db.js`:
  - `addExpense(hid, e: ExpenseInput): Promise<string>`, `updateExpense(hid, id, patch)`, `deleteExpense(hid, id)`
  - `listenExpenses(hid, scope: 'mine'|'shared'|'everyone', uid, cb: (rows: Expense[]) => void): () => void`
  - `listenCategories(hid, cb)`, `saveCategory(hid, cat)`, `archiveCategory(hid, id)`, plus the same for subcategories
  - `seed.js`: `starterCategories(): {category: Category, subs: string[]}[]`

`ExpenseInput` fields: `type, amountPaise, date, categoryId, subcategoryId?, merchant?, note?, visibility`.

- [ ] **Step 1: Write failing test.** `starterCategories()` includes Food with subs containing `Zomato`, `Swiggy`, `Zepto`; Grocery; Bike with `Servicing`; a category of kind `transfer`; a category of kind `income`; every sub name is unique within its category.
- [ ] **Step 2: Run `node --test tests/seed.test.js`.** Expected: FAIL.
- [ ] **Step 3: Implement `starterCategories` and the `db.js` functions.** `addExpense` stamps `ownerUid`, `source:'manual'`, `createdAt`, `updatedAt`, and `visibility` from the member's `defaultVisibility` when not given. Seed categories once, on household creation.
- [ ] **Step 4: Run the test.** Expected: pass.
- [ ] **Step 5: Commit.** `git add -A && git commit -m "feat: starter categories and data access"`

### Task 5: Manual entry, edit and delete UI

**Files:**
- Create: `src/views/entry.js`, `src/views/expenses.js`; modify `src/app.js`, `styles.css`

**Interfaces:**
- Consumes: `addExpense`, `updateExpense`, `deleteExpense`, `listenCategories` from Task 4; `parseAmount` from Task 1.

- [ ] **Step 1: Define manual acceptance checks** (below) before building.
- [ ] **Step 2: Implement the Add screen:** amount field focused on open, category chips then subcategory chips, date defaulting to `todayLocal()`, optional note, shared toggle, Save. A recent-expenses list supports edit and delete with an undo toast (as Shelfmark does for logs).
- [ ] **Step 3: Verify by hand.** Expected: from app open, tap Add, type `250`, tap Food, tap Zomato, tap Save is the full path (3 taps plus the amount). The new row appears in the list immediately and syncs to a second device. Editing the amount and deleting both work. A row added offline appears and syncs after reconnecting.
- [ ] **Step 4: Commit.** `git add -A && git commit -m "feat: manual expense entry, edit and delete"`

### Task 6: Aggregation and dashboard

**Files:**
- Create: `src/aggregate.js`, `src/charts.js`, `src/views/dashboard.js`
- Test: `tests/aggregate.test.js`

**Interfaces:**
- Consumes: `periodRange`, `shiftPeriod` from Task 1.
- Produces in `aggregate.js` (all take `expenses: Expense[]`, skip `deleted` rows, and ignore `type:'transfer'` everywhere):
  - `totals(expenses, range): {spentPaise, incomePaise, dailyAvgPaise, count}`
  - `byCategory(expenses, range): {categoryId, paise, share, subs: {subcategoryId, paise}[]}[]` sorted descending, expenses only
  - `series(expenses, kind, anchor): {label: string, paise: number}[]` (daily for week, weekly for month, monthly for year)
  - `topMerchants(expenses, range, limit): {merchant, paise, count}[]`
  - `compareToPrevious(expenses, kind, anchor): {previousPaise, deltaPct: number | null}`

- [ ] **Step 1: Write failing tests** on a fixed set: an expense on `2025-02-02` (Sunday) counts in the week starting `2025-01-27`; transfers add nothing to `totals` or `byCategory`; income counts in `incomePaise` only; `byCategory` shares sum to 1 (within rounding); `series('month', ...)` for February 2025 has one point per week; `compareToPrevious` returns `deltaPct: null` when the previous period is zero; 31 Jan and 1 Feb entries fall in different months.
- [ ] **Step 2: Run `node --test tests/aggregate.test.js`.** Expected: FAIL.
- [ ] **Step 3: Implement the functions in `src/aggregate.js`.** Chart.js rendering goes in `charts.js` (donut and bar), the dashboard view in `dashboard.js` with the period switcher, tiles, drill-down on donut tap, top merchants, and a scope toggle (Mine default, Household shared, Everyone shown for the admin only) wired to `listenExpenses`.
- [ ] **Step 4: Run the tests, then check by hand.** Expected: tests pass; dashboard totals for a week/month/year match a hand calculation on 10 entries; the scope toggle changes the data.
- [ ] **Step 5: Commit.** `git add -A && git commit -m "feat: aggregation and dashboard"`

### Task 7: Export

**Files:**
- Create: `src/export.js`
- Test: `tests/export.test.js`

**Interfaces:**
- Produces: `toCsv(expenses: Expense[], cats: Category[], subs: Subcategory[]): string` and `toJson(expenses): string`. Wired to a Settings button that downloads the user's own expenses.

- [ ] **Step 1: Write failing test.** `toCsv` header is `date,type,amount,category,subcategory,merchant,note,visibility`; amount renders as rupees with two decimals (`250.00`); a note containing a comma and a quote is escaped; deleted rows are omitted.
- [ ] **Step 2: Run the test.** Expected: FAIL.
- [ ] **Step 3: Implement `toCsv` and `toJson` and add the Settings buttons.**
- [ ] **Step 4: Run the test.** Expected: pass.
- [ ] **Step 5: Commit.** `git add -A && git commit -m "feat: csv and json export"`

---

## Phase 3: SBI statement import

Shared types. `Item = {page: number, x: number, y: number, text: string}` (y grows downward). `RawRow = {date, details, debit, credit, balance, ref: string, page: number}` (raw strings). `Txn = {date: string, details: string, type: 'expense'|'income', amountPaise: number, balancePaise: number | null, ref: string | null, flags: string[]}`.

### Task 8: Synthetic fixtures and PDF text extraction

**Files:**
- Create: `tests/fixtures/makeStatement.js`, `src/import/pdfItems.js`, `vendor/pdfjs/` (pinned), `tests/pdfItems.test.js`

**Interfaces:**
- Produces:
  - `makeStatement(opts: {columnOrder: string[], rows: FixtureRow[], preamble?: boolean, repeatHeader?: boolean, wrapEvery?: number, password?: string}): Promise<{pdf: Uint8Array, items: Item[]}>` using `pdf-lib`. `FixtureRow = {date, details, debit?, credit?, balance, ref?}`.
  - `extractItems(data: ArrayBuffer, getPassword: () => Promise<string | null>): Promise<Item[]>` and `class PdfPasswordError extends Error`.

- [ ] **Step 1: Write failing tests.** Generate a two-page PDF with a preamble ("Account Summary", "Account Details") and 6 rows; `extractItems` returns items that include each row's date text with `y` increasing down the page. A password-protected PDF with `getPassword` returning the right password succeeds; returning a wrong password or `null` throws `PdfPasswordError` and `getPassword` is called at most 3 times.
- [ ] **Step 2: Run `node --test tests/pdfItems.test.js`.** Expected: FAIL.
- [ ] **Step 3: Implement `makeStatement` and `extractItems`.** Flip pdf.js's y axis so it grows downward, using the page height. In Node tests use the pdf.js legacy build.
- [ ] **Step 4: Run the tests.** Expected: pass.
- [ ] **Step 5: Commit.** `git add -A && git commit -m "feat: statement fixtures and pdf text extraction"`

### Task 9: Table parser

**Files:**
- Create: `src/import/tableParser.js`
- Test: `tests/tableParser.test.js`

**Interfaces:**
- Consumes: `Item`, `makeStatement` (Task 8).
- Produces:
  - `parseStatementItems(items: Item[], override?: ColumnMap): {rows: RawRow[], headerFound: boolean, columns: ColumnMap | null}` where `ColumnMap = Record<'date'|'details'|'debit'|'credit'|'balance'|'ref', number>` (x position of each column's left edge).
  - `parseMatrix(matrix: string[][]): {rows: RawRow[], headerFound: boolean}` for CSV/XLSX, using the same header labels (`date`, `debit`/`withdrawal`, `credit`/`deposit`, `details`/`description`/`narration`, `balance`, `ref`).

- [ ] **Step 1: Write failing tests** over fixtures: for each of three column orders (spec's order, one with balance before details, one with ref first) all 6 rows come back with the right fields; preamble text above the header produces no rows; a repeated header on page 2 produces no extra rows; a narration wrapped over three lines is joined into one row's `details`; no header found → `headerFound: false`, `rows: []`; `parseMatrix` with the same data and a preamble of 5 junk rows returns the same rows.
- [ ] **Step 2: Run the test.** Expected: FAIL.
- [ ] **Step 3: Implement `parseStatementItems` and `parseMatrix`.** Group items into rows by `y` within a tolerance, find the first row containing at least `date` and `balance` plus one of debit/credit labels, take column x positions from the header, and assign each later item to the nearest column left edge. A row whose date cell is empty is a continuation of the previous row.
- [ ] **Step 4: Run the tests.** Expected: pass.
- [ ] **Step 5: Commit.** `git add -A && git commit -m "feat: statement table parser"`

### Task 10: Normalisation

**Files:**
- Create: `src/import/normalise.js`
- Test: `tests/normalise.test.js`

**Interfaces:**
- Consumes: `RawRow`, `parseAmount`, `parseStatementDate`.
- Produces: `normaliseRows(rows: RawRow[]): Txn[]`

- [ ] **Step 1: Write failing tests.** A row with `debit:'1,250.00'`, empty credit → `type:'expense'`, `amountPaise:125000`; `credit:'50,000.00'` → `type:'income'`; `date:'1 Feb 2025'` → `'2025-02-01'`; `balance:'1,23,456.78 CR'` → `balancePaise:12345678`; a row with an unparseable date gets flag `'bad-date'`; a row with both debit and credit empty gets flag `'no-amount'`; empty `ref` → `null`.
- [ ] **Step 2: Run the test.** Expected: FAIL.
- [ ] **Step 3: Implement `normaliseRows`.** Unparseable rows are kept with flags (never dropped silently).
- [ ] **Step 4: Run the tests.** Expected: pass.
- [ ] **Step 5: Commit.** `git add -A && git commit -m "feat: statement row normalisation"`

### Task 11: Balance verification

**Files:**
- Create: `src/import/balance.js`
- Test: `tests/balance.test.js`

**Interfaces:**
- Produces: `verifyBalances(txns: Txn[], opening?: number | null): {txns: Txn[], ok: boolean, closingMatches: boolean | null}`. Adds flag `'balance-mismatch'` to a row when `balance[i] != balance[i-1] - debit + credit`.

- [ ] **Step 1: Write failing tests.** A consistent 5-row list → `ok:true`, no flags. Changing one row's amount flags that row and the next one only (not the whole list). With `opening` given, the first row is checked against it. Rows with `balancePaise: null` are skipped without a flag.
- [ ] **Step 2: Run the test.** Expected: FAIL.
- [ ] **Step 3: Implement `verifyBalances`.**
- [ ] **Step 4: Run the tests.** Expected: pass.
- [ ] **Step 5: Commit.** `git add -A && git commit -m "feat: running-balance verification"`

### Task 12: Merchant extraction, rules, dedupe, tombstones, matching

**Files:**
- Create: `src/import/merchant.js`, `src/import/rules.js`, `src/import/dedupe.js`, `src/import/match.js`
- Test: `tests/merchant.test.js`, `tests/rules.test.js`, `tests/dedupe.test.js`, `tests/match.test.js`

**Interfaces:**
- Produces:
  - `extractMerchant(details: string): {merchant: string | null, vpa: string | null}`
  - `applyRules(txn: Txn, rules: Rule[]): Txn & {categoryId?: string, subcategoryId?: string}` where `Rule = {match: string, categoryId, subcategoryId?, type?: 'expense'|'income'|'transfer'}`; case-insensitive substring, first match wins, a rule `type:'transfer'` sets the type.
  - `refKeyFor(txn: Txn, occurrence: number): Promise<string>`: sha-256 hex (`crypto.subtle`) of the bank `ref` plus date and amount when `ref` exists, else date, amount, normalised details and `occurrence`.
  - `planImport(txns: Txn[], existing: {refKey: string, deleted?: boolean}[]): Promise<{toAdd: (Txn & {refKey: string})[], skipped: number}>`: numbers identical rows with the same date/amount/details in file order, skips any whose `refKey` is in `existing` (tombstones included).
  - `findMergeCandidates(txns: (Txn & {refKey: string})[], manual: Expense[]): Map<number, Expense>`: maps a txn index to a manual expense with the same amount within 3 days, no `refKey`, `source:'manual'`; one manual entry matches at most one txn.

- [ ] **Step 1: Write failing tests.** Merchant: `'UPI/DR/412345678901/SWIGGY/SBIN/swiggy@icici'` → merchant `'SWIGGY'`, vpa `'swiggy@icici'`; an unrecognised narration → `{merchant: null, vpa: null}`. Rules: `{match:'swiggy', categoryId:'food', subcategoryId:'swiggy'}` categorises the row above; a `transfer` rule on `'CARD PAYMENT'` sets `type:'transfer'`. Dedupe: importing the same list twice → second `planImport` has `toAdd.length === 0`, `skipped === n`; two identical same-day Rs 50 rows without `ref` both get added the first time and neither the second time; a tombstoned `refKey` is skipped. Match: manual Rs 250 on 2025-02-01 matches an imported Rs 250 on 2025-02-04 but not 2025-02-05; one manual entry is never matched to two txns.
- [ ] **Step 2: Run the four test files.** Expected: FAIL.
- [ ] **Step 3: Implement the four modules.** The SBI narration pattern in `extractMerchant` is a heuristic; unknown shapes fall back to null.
- [ ] **Step 4: Run the tests.** Expected: pass.
- [ ] **Step 5: Commit.** `git add -A && git commit -m "feat: merchant rules, dedupe and manual matching"`

### Task 13: Layout diagnostic

**Files:**
- Create: `src/import/diagnostic.js`
- Test: `tests/diagnostic.test.js`

**Interfaces:**
- Produces: `layoutDiagnostic(items: Item[]): string`: each text line printed with its page, row y, and column x values, every digit replaced by `9` and every letter by `a`, except the known header labels (date, debit, credit, balance, details, description, narration, withdrawal, deposit, ref) which are kept as typed.

- [ ] **Step 1: Write failing test.** For a fixture, the output contains no digit other than `9` and no letter outside the header label set and `a`; it contains `Date` and `Balance`; it contains none of the fixture's merchant names or account number.
- [ ] **Step 2: Run the test.** Expected: FAIL.
- [ ] **Step 3: Implement `layoutDiagnostic`.**
- [ ] **Step 4: Run the test.** Expected: pass.
- [ ] **Step 5: Commit.** `git add -A && git commit -m "feat: layout-only parse diagnostic"`

### Task 14: Import flow UI

**Files:**
- Create: `src/views/import.js`, `src/import/commit.js`, `vendor/sheetjs/` (pinned); modify `src/db.js`, `src/app.js`
- Test: `tests/rules/import.test.js`

**Interfaces:**
- Consumes: everything in Tasks 8-13, `listenExpenses`.
- Produces: `commitImport(hid, uid, fileName, toAdd, merges: Map<number, string>): Promise<{importId: string}>`: in one batch writes expense docs (`source:'import'`, `refKey`, `importId`), applies merges (the manual doc gets the import's `refKey` and `importId` and no second doc is created), and writes the `imports/{id}` summary (`rowCount, addedCount, skippedDuplicates`).
  - `db.js`: `saveRule(hid, uid, rule)`, `loadRules(hid, uid)`; `deleteExpense` on an imported row writes a tombstone (`deleted: true`, keeps `refKey`) instead of removing it.

- [ ] **Step 1: Write failing emulator test.** `commitImport` of 3 rows writes 3 docs plus an `imports` doc with `addedCount: 3`; running it again through `planImport` adds 0; a merge updates the manual doc and creates no new doc; deleting an imported row leaves a doc with `deleted: true`; the admin cannot write to a member's imported rows.
- [ ] **Step 2: Run `npm run test:rules`.** Expected: FAIL.
- [ ] **Step 3: Implement `commitImport`, tombstone delete, rules storage, and the Import view:** file picker (PDF, CSV, XLSX), password prompt, parse, then a preview table with suggested category, row flags (balance mismatch, uncategorised, duplicate, possible match), inline category fix with "always do this for `<merchant>`", the opening/closing check, an Import button, and a "Why didn't my PDF parse?" link showing `layoutDiagnostic` with a copy button. When `headerFound` is false or zero rows come back, show the message and a column-mapping screen (tap a column header region to label it) that re-runs `parseStatementItems` with an override.
- [ ] **Step 4: Run `npm run test:rules`, then check by hand.** Expected: tests pass. Import a generated fixture PDF through the UI: preview matches the fixture; Import saves it; importing again adds nothing; a deliberately corrupted row is flagged; a wrong password gives a retry prompt; an empty PDF shows the mapping screen.
- [ ] **Step 5: Commit.** `git add -A && git commit -m "feat: statement import flow"`

---

## Phase 4: Family

### Task 15: Invites, member experience and privacy copy

**Files:**
- Create: `src/views/settings.js` (extend), `tests/rules/family.test.js`; modify `src/db.js`, `src/views/dashboard.js`, `README.md`

**Interfaces:**
- Consumes: `ensureHousehold` (Task 3), rules (Task 2).
- Produces in `db.js`: `inviteMember(hid, email: string)`, `listInvites(hid)`, `removeMember(hid, uid)`, `setDefaultVisibility(hid, uid, v: 'private'|'shared')`.

- [ ] **Step 1: Write failing emulator test** `family.test.js`: admin invites `b@example.com`; user B signs in and joins; B logs a private and a shared expense; admin sees both under "Everyone"; B's household "shared" scope shows only the shared one; a third user C with no invite cannot read anything in the household; after `removeMember`, B can no longer read shared expenses.
- [ ] **Step 2: Run `npm run test:rules`.** Expected: FAIL.
- [ ] **Step 3: Implement the Settings invite/member screens** (admin only), the default-visibility setting, the "Everyone" toggle (admin only, default "Mine"), and the privacy notice on the invite screen and in Settings: "The household admin can see all expenses." Document family setup in `README.md`.
- [ ] **Step 4: Run `npm run test:rules`, then check by hand with two Google accounts on two devices.** Expected: tests pass; member B never sees admin's private expenses; admin sees B's under Everyone; the privacy notice is visible before accepting an invite.
- [ ] **Step 5: Commit.** `git add -A && git commit -m "feat: family invites, member views and privacy copy"`

---

## Done when

All four phase acceptance lines in spec section 10 hold: foundation (sign-in works on phone and laptop, data syncs, rules tests pass); manual entry and dashboard (about 3 taps, totals match hand calculation); SBI import (fixtures parse in every column order, a corrupted row is caught, re-import adds nothing, the owner's real PDF imports or the diagnostic output lets us fix it); family (a second account cannot read the first account's private expenses).

## Calls made in this plan

- Weeks run Monday to Sunday.
- Statement dates are read day first (`dd/mm/yyyy`).
- A `users/{uid}` pointer doc finds a member's household, because Firestore cannot search for a member doc across households.
- `pdf-lib` and `pdfjs-dist` are dev-only for tests, while the browser uses the vendored pdf.js.
