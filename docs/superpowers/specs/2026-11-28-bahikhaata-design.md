# Bahikhaata: design

Status: draft for approval. Date: 2026-11-28.

## 1. Intent and why

A personal expense tracker that works on phone and laptop, keeps the data private, and eventually serves the owner's family. The owner (Garvit) uses it alone first, and shares it with family once it is smooth.

The main habit is **logging expenses from today onward**. Bank-statement import is a second feature: it backfills history and reconciles what was logged by hand. The owner banks with SBI, pays by GPay and Amazon Pay UPI, and will mostly import **PDF** statements.

Sibling project: Shelfmark (`../shelfmark`), a vanilla-JS PWA on GitHub Pages with Firebase Auth and Firestore. Bahikhaata reuses that stack and style so the owner already knows how to run and deploy it.

## 2. Goals, non-goals, anti-goals

**Goals**
- Categories and subcategories (Food > Zomato, Swiggy, Zepto; Bike > Servicing, Fuel).
- Dashboard: weekly, monthly and yearly totals, spend per category and subcategory, trend over time, top merchants.
- Fast manual entry (target: 3 taps and an amount from app open).
- Import SBI PDF statements, parsed on-device. CSV/XLSX uses the same pipeline.
- Same data on phone and laptop, offline-capable, installable as a PWA.
- Multi-user from day one: private by default, optional sharing, admin sees all.

**Non-goals (v1)**
- Live bank feeds, Account Aggregator, SMS reading.
- LLM- or server-side statement parsing.
- GPay / Amazon Pay statement import (the bank statement already contains these debits; importing both double-counts).
- Budgets, alerts, multi-currency, recurring-expense automation.
- Client-side end-to-end encryption.
- A native app.

**Anti-goals (a failure even if it technically works)**
- Statement contents leave the user's device in any form other than the confirmed rows saved to their own account.
- Imports silently double-count (re-imports, manual vs imported, credit-card bill payments, own-account transfers).
- A family member's expenses visible to another member.
- Admin sees everyone's spending by accident (the default view is "mine").
- Logging an expense is slow enough that the owner stops doing it.

## 3. Constraints

- Static hosting (GitHub Pages) and no server of our own. All logic runs in the browser.
- One Firebase project owned by the admin. Firebase Auth with Google sign-in. Firestore as the database.
- Money is stored as integer paise. Dates are stored as `YYYY-MM-DD` local-date strings, so weekly and monthly grouping never shifts with UTC.
- The owner will not upload a real statement to the assistant. Parser development therefore uses **synthetic fixtures** and a **layout-only diagnostic** (section 7.5).
- Admin visibility is accepted by the owner, and the app must tell members about it.

## 4. Approaches considered

**Import**
- A. Parse in the browser (chosen). Private and free. Needs a per-bank parser, but the SBI layout is described in section 7.
- B. Upload to a server or LLM. Handles any format, but sends full bank history to a third party and costs money. Rejected.
- C. Bank feeds or SMS. Needs a licensed provider or a native Android app. Rejected.

**Data layout**
- A. Per-user only, retrofit sharing later. Rejected: the later migration is the expensive part.
- B. Household-scoped from day one (chosen). With a single member it behaves like a solo app, and adding family later is an invite.

**Privacy**
- Per-member private data with admin read-all, plus an opt-in "shared" flag (chosen by the owner). Pure shared-everything and strict no-admin-access were both rejected.

## 5. Architecture

- PWA: plain ES modules, no build step (matches Shelfmark). Service worker caches the app shell, Chart.js, SheetJS and pdf.js, all pinned to exact versions and vendored in the repo, so the app and import work offline.
- Firestore offline persistence on, with multi-tab support.
- All aggregation (week, month, year, category share) runs client-side. A personal or family tracker produces thousands of rows a year, not millions.
- Hosting at `https://<user>.github.io/bahikhaata/`.
- Sign-in: Google sign-in via Firebase, reusing whatever approach Shelfmark already uses on GitHub Pages. The owner's phone is Android with Chrome (per Shelfmark's setup notes). Installed iOS PWAs are not tested in v1, and family members' phones are checked when they join.

## 6. Data model

```
households/{hid}
  adminUid, name, createdAt

households/{hid}/invites/{email}
  email, hid, invitedBy, invitedByEmail, createdAt
                                      // email lowercased; created by the admin only;
                                      // invitedByEmail = the admin's verified email (rules
                                      // enforce it), shown to the invitee on the join card

households/{hid}/categories/{id}
  name, icon, color, kind: expense|income|transfer, archived
households/{hid}/subcategories/{id}
  categoryId, name, archived

households/{hid}/expenses/{id}
  ownerUid
  type: expense | income | transfer     // transfer is excluded from all totals
  amountPaise (integer, > 0)
  date "YYYY-MM-DD"
  categoryId, subcategoryId?
  merchant?, note?
  visibility: private | shared          // default private
  source: manual | import
  importId?, refKey?                    // for dedupe
  linkedTo?                             // reserved; see merge semantics in 7.4
  deleted?: true                        // tombstone kept for deleted imported rows (7.4)
  createdAt, updatedAt

households/{hid}/members/{uid}
  displayName, rules[]                  // per-member merchant rules (section 7.4)
  defaultVisibility: private | shared   // applied to new expenses, default private
  // Membership = this doc exists. There is no memberUids array on the household.

households/{hid}/imports/{importId}
  ownerUid, fileName, bank, rowCount, addedCount, skippedDuplicates, createdAt
```

Categories and subcategories are shared across the household (so charts line up), and any member can add one. Rules are per member, because each member categorises their own spending.

### Security rules (intent)
- `expenses` read: `uid == ownerUid` OR `uid == household.adminUid` OR (`visibility == 'shared'` AND the caller has a `members/{uid}` doc, checked with `exists()`). The membership check is on the caller, not on each returned document, so a client query of `visibility == 'shared'` is allowed.
- `expenses` create: caller is a member and `ownerUid == auth.uid`.
- `expenses` update and delete: owner only. The admin can read but not edit or delete another member's data.
- `categories` and `subcategories`: members create and edit. Nothing is hard-deleted, only archived, so an expense never points at a missing category.
- `members/{uid}` and `imports`: owner and admin read; owner writes.
- Joining without a server: a signed-in user may create their own `members/{uid}` doc only if `invites/{their verified email}` exists (or they are the admin creating the household). The admin creates invites and can remove a member. Joining is always explicit: the app lists every pending invite with the inviter's email and joins only when the user taps Join (also for a brand-new user, who can instead start their own household); joining consumes only that invite.
- Rules are not filters. The client issues separate queries: "mine" (`ownerUid == me`), "shared" (`visibility == 'shared'`), and "everyone" (admin only).
- Rules must be tested in the Firebase emulator, including "member B cannot read member A's private expense" and "non-member cannot read anything".

## 7. SBI PDF import

### 7.1 Known layout (from the owner, not a verified sample)
The PDF has **preamble before the transactions** (account summary, account details). The transaction table has columns for date, debit, credit, details (from or to), balance and a reference number. **Column order may differ from the order listed here**, and the owner is fine ignoring the ref number. Treat all of this as unverified until a real file is run through the diagnostic in 7.5.

### 7.2 Pipeline
1. **Open the PDF** with pdf.js in the browser. If it is password protected, prompt for the password. The password is held in memory only and never stored.
2. **Extract text items with positions** (x, y, text) for every page.
3. **Group into rows** by y coordinate with a tolerance.
4. **Find the header row** by matching label tokens (date, debit/withdrawal, credit/deposit, details/description/narration, balance, ref). Everything above the first header row is preamble and is ignored. Repeated header rows on later pages are skipped.
5. **Derive column boundaries from the header's x positions**, not from a fixed order. This is what makes a different column order work.
6. **Build transaction rows**: a row starting with a date begins a transaction. Rows without a date in the date column are continuation lines and are appended to the previous transaction's details (narrations wrap across lines).
7. **Normalise**: parse the date formats the file uses to `YYYY-MM-DD`; strip commas and currency marks; convert amounts to paise; a value in the debit column is an expense, in the credit column is income.
8. **Verify with the running balance**: for each row, `balance[i] == balance[i-1] - debit + credit`. Any break is flagged for review rather than guessed at. If opening and closing balances are present, the totals are checked too. This check is the main defence against misaligned columns and missed lines.
9. **Fallback**: if no header is found, show a manual column-mapping screen (tap the column that is date, debit, and so on). CSV and XLSX (via SheetJS) use the same normalise, verify and dedupe stages with the same mapping screen.

### 7.3 Preview before saving
Nothing is written until the user confirms. The preview lists parsed rows with a suggested category, highlights flagged rows (balance mismatch, no category, possible duplicate, possible match to a manual entry), and shows totals and the opening/closing balance check. The user fixes rows inline, then taps Import.

### 7.4 Categorisation, dedupe and matching
- **Merchant extraction**: UPI narrations (for example `UPI/DR/<ref>/<name>/<bank>/<vpa>`) are parsed heuristically for a name and VPA. This pattern is a guess until verified on a real file. If extraction fails, the raw narration is used.
- **Rules**: a member rule is `{match: substring, categoryId, subcategoryId, type}`. When the user categorises a row, the app offers "always do this for `swiggy`". The first import needs a lot of tagging, and later imports mostly auto-categorise.
- **Transfers and credits**: rules can mark a pattern as `transfer` (own-account moves, credit-card bill payments) so it is excluded from totals. Credits default to `income`, and refunds can be re-tagged.
- **Dedupe**: `refKey` is the bank reference number when present (hashed with date and amount), otherwise a hash of date, amount and normalised narration plus an occurrence index for identical same-day rows. Rows whose `refKey` already exists are skipped and counted, so re-importing the same or an overlapping statement is safe.
- **Manual vs imported**: an imported expense with the same amount, within 3 days of an unlinked manual entry, is offered as a merge ("looks like your Rs 250 Zomato entry"). Merging does not create a second document: the manual entry gets the import's `refKey` and `importId` and keeps its own category and note. A later re-import then finds that `refKey` and skips the row, so the match is not offered again and nothing is counted twice.
- **Edits and deletes of imported rows**: editing category, type or note never changes `refKey`. Deleting an imported row keeps a tombstone (`deleted: true` with its `refKey`), so re-importing the same statement does not bring it back.
- **Amazon Pay balance payments** never touch the bank, so they remain manual entries.

### 7.5 Testing without the real statement
- **Synthetic fixtures**: generate sample PDFs that mimic the described layout (preamble, shuffled column orders, wrapped narrations, repeated headers, multi-page). Parser tests run against these.
- **Layout-only diagnostic**: a hidden "Why didn't my PDF parse?" tool that prints the structure of the owner's real PDF with all digits replaced by `9` and all letters by `a` (positions and headers kept as typed labels). The owner can paste this safely, with no amounts, names or account numbers, if the parser fails on a real file.
- The owner runs the real PDF in the app on their own device. Parsing happens locally, so the file never reaches the assistant.

## 8. Dashboard

- Period switcher: week, month, year with previous/next, defaulting to the current period.
- Tiles: total spent, daily average, change vs the previous period, biggest category, and income vs spend for the period.
- Donut of category share, with drill-down to subcategories on tap.
- Bar chart of spend per day (week view), per week (month view) or per month (year view).
- Top merchants list, for example Zomato vs Swiggy.
- Scope toggle: "Mine" (default), "Household shared", and "Everyone" (admin only).
- Transfers are excluded from every total. Income is shown separately and never subtracted from expenses inside category charts.

## 9. Family and privacy behaviour

- Admin creates the household and invites members by email (an `invites/{email}` doc). A member can join only with the Google account the admin invited.
- Every expense defaults to `private`. Sharing is per expense. Each member also has a "default visibility for new expenses" setting, so someone can make everything they log shared if they want to.
- Category names are visible to the whole household, so sensitive items should get neutral names.
- The invite and settings screens state plainly: the household admin can see all expenses.
- The admin cannot edit or delete another member's expenses.

## 10. Build order and acceptance

1. **Foundation**: Firebase project, Auth, household auto-created for the first user, security rules with emulator tests, PWA shell and offline.
   Accepted when: sign-in works on phone and laptop, data syncs, and the rules tests pass.
2. **Manual entry and dashboard**: categories (with a starter set), expense entry, edit/delete, dashboard, JSON/CSV export.
   Accepted when: an expense can be logged in about 3 taps, and the week, month and year totals and charts match hand calculation on a test set.
3. **SBI PDF import**: pipeline in section 7, preview, rules, dedupe, manual-match, CSV/XLSX path.
   Accepted when: synthetic fixtures parse correctly in every column order, the balance check catches a deliberately corrupted row, re-importing the same file adds nothing, and the owner's real PDF imports (or the diagnostic output lets us fix it).
4. **Family**: invites, member views, shared flag, admin "everyone" toggle, privacy copy.
   Accepted when: a second account cannot read the first account's private expenses (verified by emulator tests and by hand).

GPay and Amazon Pay import are deferred and added only if the SBI narration proves too cryptic to categorise.

## 11. Decisions left to the builder

- Starter category and subcategory list (food, grocery, bike, and similar, drawn from the owner's examples).
- Exact visual design, as long as it follows Shelfmark's look (dark and light theme, accent colour).
- Specific pdf.js, SheetJS and Chart.js versions (pinned, at least two weeks old).
- Exact tolerances for row grouping and the 3-day merge window, tuned on fixtures.
- Firestore indexes and query shapes for the three scopes.

## 12. Risks

- **SBI layout unverified.** Mitigated by header-based column detection, the balance check, the manual mapping fallback and the layout-only diagnostic.
- **Wrapped or merged lines in PDF text extraction.** Mitigated by position-based row grouping and the balance check flagging mismatches.
- **Admin visibility and family trust.** An accepted trade-off, and surfaced in the UI. Client-side encryption is an option for a later version if it matters.
