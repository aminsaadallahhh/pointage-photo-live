# Final report: Pointage Photo Live rebuild

Date: 17 December 2026. Audit and plan: "Pointage Photo Live: audit and improvement plan" (Claude Doc).

## 1. Status in one paragraph

Everything was built and tested **locally**, on a reconstructed copy of the database
(a local Postgres with Supabase-like auth, storage and PostgREST). Nothing was run against
the live Supabase project. Two things are still needed before production:
the **real `schema.sql`** (to confirm the migrations match the live database) and a
**test Supabase project** (to rehearse the migration on real infrastructure). The business
defaults in `BUSINESS_RULES.md` also need HR confirmation.

## 2. What was delivered

| Part | Where | What it is |
|---|---|---|
| Step 0 app | `legacy/` | The current app with its bugs fixed, same look and workflow. Works on the old and the new database. Can ship first, on its own. |
| Database | `supabase/migrations/` (7 files) | Roles and scopes, sites and zones, versioned rules and schedules, a validated clocking engine, shifts, leave, corrections, day decisions, period closing, audit log, timesheet engine, row-level security, alerts. Re-runnable. |
| Edge Function | `supabase/functions/admin-users/` | Creates and invites employees from the app. The service key stays on the server. |
| New app | `app/` | React PWA in French: clock screen (mobile), my hours, my requests, live dashboard, approvals, reports, employee page, admin (employees, sites, rules, calendar, closing, audit log). Offline queue. |
| Local stack | `devstack/`, `supabase/local/` | Runs everything without Docker, with demo data that is never loaded in production. |
| Docs | `docs/` | `DEPLOYMENT.md`, `BUSINESS_RULES.md`, this report. |

## 3. Tests run (all passing on 17/12/2026)

| Suite | Result | Covers |
|---|---|---|
| Database (pgTAP) | 121/121 | Security and RLS per role (24), clocking rules (30), timesheet calculations (43), workflows and concurrency (24). |
| Two phones at the same second | Pass | Only one entry and one shift; the second phone gets a French refusal. |
| Migrations applied 3 times in a row | Pass | No error, no duplicated rows. |
| Migration of legacy history | Pass | Old ENTRY/HOURLY/EXIT rows rebuilt into shifts; a forgotten exit becomes "missing exit"; roles backfilled. |
| Step 0 app in Chrome | 13/13 on the old schema, 13/13 on the migrated schema | Double tap, date filter across time zones, search, paging, photos, CSV, session expiry. |
| New app in Chrome, every role | 35/35 | Site worker on a phone (entry, break, travel, site change, exit, month view, correction request), office worker refused outside the zone, remote worker offline then synced, team leader scope, HR approval with a concurrent second decision refused, corrected day, absence classification, reports equal to the employee page, CSV, hours by site, admin creating a site, an employee, a role, a rule version and closing a month, audit log, and no JavaScript errors. |
| New app unit tests | 12/12 | Time formatting and DST, CSV, offline queue. |
| Type check and build | OK | Strict TypeScript, 0 npm vulnerabilities. |

### Bugs found by the tests and fixed

- Rules written as `current_user in ('authenticated','anon')` silently did nothing inside
  database triggers (they run as the owner). Replaced everywhere by a role check that works.
- **Concurrent approvals froze the API.** A stale-version refusal used SQLSTATE 40001, which
  PostgREST (and therefore Supabase) treats as a serialization failure and retries forever,
  leaving the request hanging and a row locked. Changed to `PT409` (HTTP 409).
- Step 0 app ordered shifts by `created_at`, which broke once corrections exist. It now
  detects the schema and orders by the real punch time.
- Future planned days showed "-8 h 00" in the difference column; they now show "–".
- The navigation hid its last link on desktop; error messages could pile up on screen.

## 4. Audit findings: what happened to each

| ID | Finding (short) | Status | How |
|---|---|---|---|
| C1 | Browser writes any attendance row | **Fixed** | A database trigger checks every insert: own user, server time, valid sequence, photo uploaded by the same person less than 10 min ago and never reused, site assignment and zone. Applies to the old app too. GPS still comes from the phone and cannot be proven; poor accuracy is flagged. |
| C2 | Self-promotion to admin | **Fixed** | Roles moved to `user_roles`; a trigger ignores role changes from non-admins; no self-grant; only super admins grant admin roles. |
| C3 | No working-time engine | **Fixed** | One engine for planned, worked, breaks, travel, late, early, overtime (weekly, optional daily), night hours, leave, holidays, absences. |
| C4 | Photo and GPS monitoring, legal risk | **Partly** | Photo and position only at punch time, short notice on screen, hourly checks now per site. **Retention period not built**: deleting photos needs a decision (DPO/CSE). |
| H1 | Double tap creates two rows | **Fixed** | Busy lock in the app, plus a per-user database lock and a single-open-shift index. |
| H2 | Forgotten exit breaks the next day | **Fixed** | Day shown as "Pointage manquant", alert after 14 h, never closed automatically, correction workflow. |
| H3 | Admin date filter wrong time zone | **Fixed** | Local day bounds in Step 0; time-zone aware engine (per employee and site). |
| H4 | 250-row limit, filter after limit | **Fixed** | Paging and server-side filter in Step 0; full reports in the new app. |
| H5 | Overlapping reloads duplicate rows | **Fixed** | Debounce and request guard. |
| H6 | 250 sequential photo URLs | **Fixed** | One batch request; a missing photo no longer breaks the list. |
| H7 | GPS optional, never compared | **Fixed** | Sites with zones; per site `off` / `flag` / `enforce`; no position is refused on enforced sites and flagged elsewhere. |
| H8 | Only agent and admin | **Fixed** | Six roles with team, site and department scope, enforced by RLS. |
| H9 | No breaks, travel, site change, remote | **Fixed** | New event types, remote sites, travel counted per rule. |
| H10 | No corrections, no history | **Fixed** | Correction requests, append-only events with voiding, audit log of every change. |
| M1 | Accuracy shows ±0 m | **Fixed** | |
| M2 | Hourly check only while the page is open | **Partly** | Server job flags overdue checks every 10 min (needs `pg_cron` enabled). No push notification to the phone. |
| M3 | Orphan photos | **Fixed** | Removed on refusal; storage only lets the owner delete a fresh unused photo. |
| M4 | Network failure loses the punch | **Fixed in new app** | Offline queue with device time, sent once (idempotent). Step 0 shows a clear error only. |
| M5 | Floating CDN library | **Fixed** | Pinned and self-hosted (Step 0), bundled (new app). |
| M6 | No security headers | **Fixed** | CSP, HSTS, Permissions-Policy and others in both `vercel.json`. |
| M7 | Broken CSV | **Fixed** | Standard quoting, formula guard, local times, decimal hours. |
| M8 | Timers run after session end | **Fixed** | |
| M9 | Server time and edits unknown | **Fixed** | Server time enforced; events cannot be updated or deleted. |
| M10 | Photo path not checked | **Fixed** | Ownership checked in the database; storage policies rewritten. |
| M11 | Photo volume, no clean-up | **Open** | Same decision as C4. |
| L1 | `confirm()` dialogs, silent toasts | **Fixed** | New app: accessible dialogs and announced messages. Step 0: messages announced, keeps the native confirm. |
| L2 | English errors | **Fixed** | French messages, from the database and the app. |
| L3 | Missing profile gives a generic error | **Fixed** | |
| L4 | Camera stays on | **Fixed** | Off after each punch. |
| L5 | Workplace resets | **Fixed** | Remembered, and the open shift's site is shown. |
| L6 | Accounts only in the dashboard | **Fixed** | Admin > Employés with invitations by email. |

28 of 31 are fixed in code and covered by tests. C4 and M2 are partly done, and M11 (photo retention) is open.

## 5. Not done, and why

- **Not applied to production.** Waiting for `schema.sql` and a test project (instructions).
- **Photo retention / deletion.** Needs a legal decision; would destroy data otherwise.
- **Push notifications** for hourly checks and forgotten exits (alerts exist on the dashboard only).
- **Payroll export format** (Silae, Sage, etc.): the CSV is generic; the target format is unknown.
- **No down migrations.** Rollback is by backup, or by keeping the Step 0 app on the new schema.
- **Biometric checks** (face matching) were not built: the photo is evidence, not identification.

## 6. To verify by hand before go-live

1. The real schema matches the assumptions in `DEPLOYMENT.md` section 0.
2. The migrations and the 121 database tests pass on a test Supabase project.
3. HR confirms every default in `BUSINESS_RULES.md` (tolerances, 35 h, breaks, night window, travel, leave types).
4. Public sign-up is disabled and `pg_cron` is enabled.
5. Camera and GPS on the phones actually used on site (Android and iPhone Safari), indoors and outdoors.
6. Real site coordinates and radii: test the zone on each site with a real phone.
7. One week pilot: compare a few people's hours with a known source.
8. Legal: employee notice, CSE consultation, retention period.
