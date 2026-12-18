# Deployment guide

Nothing in this repository has been run against the live Supabase project. Every step
below that touches production needs a backup first and should be done by someone who can
restore it.

## 0. Before anything: get the real schema

The migrations were written against `supabase/local/01_assumed_baseline.sql`, a
**reconstruction** of the current database made from `index.html` and `INSTALLATION.txt`.
The real `schema.sql` was never provided. Before applying anything:

```bash
# read-only dump of the live schema (no data)
supabase db dump --db-url "$PROD_DB_URL" --schema public,storage -f prod_schema.sql
```

Compare it with `01_assumed_baseline.sql`. Points to check in particular:

| Assumed | Why it matters |
|---|---|
| `profiles(id, full_name, role)` with `role in ('agent','admin')` | Roles are backfilled from it. |
| `attendance_events(id, user_id, event_type, photo_path, workplace, latitude, longitude, location_accuracy, created_at)` | Columns are added, `photo_path` becomes nullable, the `event_type` check is widened. |
| A trigger enforcing 60 min between HOURLY photos | Replaced by the new validation trigger. |
| Private bucket `attendance-photos`, path `<user_id>/...` | Storage policies rely on the first folder being the user id. |
| `handle_new_user()` creating a profile on sign-up | The new role trigger hooks onto profile creation. |

If anything differs, adjust the migrations (or tell me and I will), then re-run the tests.

## 1. Test on a copy (staging project or Supabase branch)

1. Create a staging project (or a branch) and load `prod_schema.sql` into it.
2. Apply the migrations in order:
   ```bash
   for f in supabase/migrations/*.sql; do psql "$STAGING_DB_URL" -v ON_ERROR_STOP=1 -f "$f"; done
   ```
3. Run the database tests **on staging only** (they create and remove test users):
   ```bash
   psql "$STAGING_DB_URL" -f supabase/local/03_test_helpers.sql
   pg_prove -d "$STAGING_DB_URL" supabase/tests/*.sql
   ```
4. Deploy the Step 0 app and the new app to Vercel preview URLs pointing at staging, and
   run the browser tests against them (`legacy/tests/e2e-legacy.mjs`, `app/e2e/roles.e2e.mjs`,
   after changing their base URL and logins).

Optional but recommended: restore an anonymised copy of production data into staging and
check that `rebuild_shifts` gives sensible shifts for real history (open shifts, double
entries, forgotten exits).

## 2. Supabase settings

- **Auth > Sign-ups: disable public sign-up.** Accounts are now created by admins from the
  app. With sign-up open, anyone could create an account and would get the `employee` role.
- **Database > Extensions: enable `pg_cron`.** It runs `private.scan_alerts()` every 10
  minutes (missing exits, overdue hourly checks). Without it, the migration only prints a
  notice and alerts are not generated.
- **Edge Function `admin-users`:**
  ```bash
  supabase functions deploy admin-users
  supabase secrets set APP_URL=https://<your-app-domain> ALLOWED_ORIGIN=https://<your-app-domain>
  ```
  `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` are provided by
  Supabase automatically. The service role key stays on the server; it is never in the app.

## 3. Production rollout order

1. **Deploy Step 0 (`legacy/`) first.** Same app, bugs fixed, self-hosted supabase-js,
   security headers. It works on both the old and the new schema (13/13 browser checks on
   each), so it stays usable during and after the migration.
2. **Backup.** Confirm Point-in-Time Recovery is on, or take `pg_dump` of `public` and a
   copy of the `attendance-photos` bucket listing.
3. **Apply the migrations** in a quiet hour (no one clocking). They are written to be
   re-runnable (`if not exists`, `create or replace`). They only add columns and tables;
   no existing row is deleted. What changes behaviour for the old app:
   - all RLS policies on `profiles`, `attendance_events` and the `attendance-photos`
     storage policies are replaced by the new ones;
   - inserts into `attendance_events` now go through the validation trigger (sequence,
     photo, geofence), which the old app also benefits from.
4. **Check** with the queries in section 5.
5. **Deploy the new app (`app/`)** to a new Vercel project or a preview URL, with:
   - `VITE_SUPABASE_URL` = project URL
   - `VITE_SUPABASE_PUBLISHABLE_KEY` = publishable key
   - Root directory `app`, build `npm run build`, output `dist`. `app/vercel.json` holds
     the CSP and the SPA rewrite. **If the Supabase URL changes, update the CSP.**
6. **Configure before people use it:** sites and zones, schedules, holidays, rules
   (see `BUSINESS_RULES.md`), roles for HR and managers.
7. **Pilot** with a few people for a week, compare their hours with paper/known values,
   then point the main domain at the new app. Keep the Step 0 app on a second URL for a
   while.

## 4. Rollback

- **App:** redeploy the previous Vercel deployment (one click).
- **Database:** the migrations have no down scripts. Two options:
  - Keep the new schema and run the Step 0 app on it (tested, works).
  - Restore the backup taken in step 3.2 (PITR). Any punch made after the backup would be
    lost, which is why the migration should run when nobody is clocking.

## 5. Post-migration checks (read-only)

```sql
select count(*) from attendance_events where occurred_at is null;        -- expect 0
select count(*) from shifts where status = 'open';                        -- people currently in
select count(*) from profiles p where not exists
  (select 1 from user_roles r where r.user_id = p.id);                    -- expect 0
select role, count(*) from user_roles group by 1;
select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and relkind = 'r' and not relrowsecurity;     -- expect no row
```

## 6. Local development

No Docker needed. Requirements: PostgreSQL 16 with pgTAP, Node 22.

```bash
devstack/start.sh                 # fresh DB with migrations + demo data, API on :54321
cd app && cp .env.example .env.local   # then set the devstack URL and /anon-key value
npm install && npm run dev
```

Demo logins (local only, password `test1234`): admin@demo.local, rh@demo.local,
chef.chantier@demo.local, chef.equipe@demo.local, ouvrier@demo.local, bureau@demo.local,
teletravail@demo.local. `LEGACY=1 devstack/start.sh` gives the old schema instead.

Tests:

```bash
supabase/local/run_tests.sh         # 121 database tests (pgTAP)
supabase/local/concurrency_test.sh  # two phones clocking in at the same time
cd app && npm test                  # unit tests
node app/e2e/roles.e2e.mjs          # browser, all roles (needs devstack + vite preview :4173)
node legacy/tests/e2e-legacy.mjs    # browser, Step 0 app (prefix LEGACY=1 when the devstack runs the old schema)
```
