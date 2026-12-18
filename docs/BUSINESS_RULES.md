# Business rules: what the system does, and what HR must confirm

None of the numbers below came from Amine or from HR. They are **assumptions** chosen as
reasonable defaults for a French company. Every value marked *configurable* can be changed
in the app (Admin > Règles) without a code change. Changes are **versioned with an
effective date**, so changing a rule never rewrites past months.

Where to find them in code: `private.policy_defaults()` in
`supabase/migrations/20261217090100_sites_policies_schedules.sql`.

## 1. Configurable rules (policy, per employee group, versioned)

| Setting | Default | Meaning | To confirm |
|---|---|---|---|
| `late_tolerance_min` | 5 | Arrival up to 5 min after the planned start is not counted late. | Yes |
| `early_leave_tolerance_min` | 5 | Departure up to 5 min before the planned end is not counted early. | Yes |
| `daily_overtime_after_min` | none | Optional daily overtime threshold. Off by default. | Yes |
| `weekly_overtime_after_min` | 2100 (35 h) | Overtime = worked time above this per ISO week (Mon–Sun). | Yes (collective agreement, BTP rules) |
| `count_leave_toward_overtime` | false | Whether paid leave hours count toward the weekly threshold. | Yes |
| `break_paid` | false | Breaks are deducted from worked time. | Yes |
| `min_break_after_work_min` / `min_break_min` | 360 / 20 | Flag a day with 6 h of work and less than 20 min break (Code du travail L3121-16). Flag only, nothing is deducted automatically. | Yes |
| `travel_counts_as_work` | true | Travel between sites during a shift counts as work time. | Yes |
| `night_start` / `night_end` | 21:00 / 06:00 | Window used to count night hours (reported separately, no premium is computed). | Yes |
| `missing_exit_after_min` | 840 (14 h) | An open shift older than this raises a "missing exit" alert. The shift is **never closed automatically**; a correction is required. | Yes |
| `max_location_accuracy_m` | 100 | GPS fixes less precise than this are flagged. | Yes |
| `offline_max_age_min` | 1440 (24 h) | A punch recorded offline is accepted up to 24 h later, with its device time and the flag "offline". Older ones are refused and need a correction. | Yes |
| `hourly_check_grace_min` | 10 | Grace before an hourly photo check counts as missed (only on sites where hourly checks are on). | Yes |
| `unassigned_site_mode` | flag | Clocking at a site the employee is not assigned to: `flag` = accept and flag, `enforce` = refuse. | Yes |
| `managers_can_approve` | false | If true, site managers and team leaders may approve corrections and leave for their scope. If false, only HR and admins. | Yes |

## 2. Configurable per site (Admin > Sites)

| Setting | Default for a new site | Meaning |
|---|---|---|
| Kind | office (choices: office, site, remote, other) | Remote sites need no zone. |
| Zone (lat, lng, radius) | radius 150 m | Geofence centre and radius in metres (10 to 50,000). |
| Geofence mode | `flag` | `off` = not checked, `flag` = accepted with "hors zone", `enforce` = refused with the distance shown. |
| Photo required | yes | Whether ENTRY/EXIT need a live photo. |
| Hourly check | 60 min | Interval for the hourly photo check (15 to 600 min), or empty to turn it off. 60 keeps today's behaviour; it is now a per-site choice (see audit C4). |

## 3. Fixed rules (in code, change needs a migration)

These protect data integrity. They are not business preferences.

1. **One open shift per person.** A second ENTRY while a shift is open is refused, even from two phones at the same second (database lock and unique index).
2. **Valid sequence only.** ENTRY → (BREAK_START → BREAK_END)* / TRAVEL_START → SITE_CHANGE / HOURLY … → EXIT. Anything else is refused with a French message.
3. **Server time is the truth.** The time of a live punch is the server's. The phone's clock is stored only for offline punches, within the limit above.
4. **Photos must be fresh and the employee's own.** The photo must have been uploaded by the same person less than 10 minutes before the punch, and can never be reused for another punch.
5. **History is append-only.** No punch is ever edited or deleted. A correction adds a new event and voids the old one, keeping who, when and why.
6. **No automatic absence.** A planned day without any punch shows "Aucun pointage". Only a manager decides whether it is an unjustified absence, leave, or other.
7. **No automatic clock-out.** A forgotten exit stays "Pointage manquant" until corrected.
8. **Closed periods are frozen.** After a period is closed, corrections, leave and day decisions inside it are refused and reports use the snapshot taken at closing. Only a super admin can reopen it, and that is logged.
9. **Planning is not retroactive.** Schedule versions and exceptions dated in the past cannot be changed; a new version starts today or later.
10. **Reports and employee pages use one calculation** (`private.compute_day`), so totals always match.
11. **A timesheet request covers at most 93 days** (protects the database).
12. **Weekly overtime in a monthly report** counts only full ISO weeks that end inside the month, so a week is never counted twice across two months.

## 4. Reference data inserted by the migrations

Only configuration, never people or punches:

- Leave types: CP (paid), RTT (paid), MAL (unpaid), SS (unpaid), FORM (paid, counts as worked), AUT (unpaid). **To confirm**, editable later.
- One default policy, "Politique par défaut", with no overrides (it uses the defaults above).
- Public holidays are **not** inserted: HR enters them in Admin > Calendrier (they depend on region, e.g. Alsace-Moselle).

## 5. Roles

| Role | Scope | Can |
|---|---|---|
| employee | self | Clock, see own hours, request corrections and leave. |
| team_leader | one team | See the team live and in reports. Approve only if `managers_can_approve`. |
| site_manager | one site | Same, for people assigned to the site. |
| hr_manager | company | See everyone, approve, classify days, report, close periods, manage employees. |
| admin | company | HR rights plus sites, rules, calendar. Cannot grant admin roles. |
| super_admin | company | Everything, including granting admin roles and reopening a closed period. |

Existing accounts are migrated as: everyone gets `employee`; current `admin` accounts get `admin` and `super_admin`.

## 6. Open legal points (not decided in code)

- **Photo retention period.** No automatic deletion was built, because deleting data needs a decision (rule 4). Proposal: keep photos 30 to 90 days, keep the punch rows for the legal period. Needs the DPO / CSE.
- **Information to employees** (GDPR art. 13, CSE consultation for a monitoring tool). The app shows a short notice on the clock screen; the full notice is a company document.
- **Hourly photo checks** stay at 60 minutes by default so nothing changes for workers on day one. They can now be turned off per site, which is advised wherever they are not justified.
