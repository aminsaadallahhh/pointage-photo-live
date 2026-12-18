# Pointage Photo Live

Attendance app (photo + GPS clocking) on Supabase and Vercel, being rebuilt into a full
workforce attendance system. UI in French.

| Folder | Content |
|---|---|
| `legacy/` | Step 0: the current single-page app with its bugs fixed. Deployable as is. |
| `app/` | New app (React + Vite PWA). |
| `supabase/migrations/` | Database changes, to apply in order. |
| `supabase/functions/admin-users/` | Edge Function to invite employees. |
| `supabase/tests/` | Database tests (pgTAP). |
| `supabase/local/`, `devstack/` | Local test environment only. Never point these at production. |
| `docs/` | [Deployment](docs/DEPLOYMENT.md), [business rules to confirm](docs/BUSINESS_RULES.md), [final report](docs/FINAL_REPORT.md). |

Start with `docs/FINAL_REPORT.md`, then `docs/DEPLOYMENT.md`.

## Deployment (Vercel)

The root `vercel.json` publishes the Step 0 app from `legacy/` (static, no build). It
works with the current Supabase database. The new app in `app/` needs the migrations
applied first; see `docs/DEPLOYMENT.md`.
