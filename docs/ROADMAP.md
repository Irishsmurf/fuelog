# Fuelog Roadmap (`v2.6.0` -> `v4.0`)

> Authored 2026-12-16 on top of released **v2.6.0** (`930c1a9`, https://fuel.paddez.com).

## Shipped Baseline (`v2.6.0`)

Fuelog has completed its domain-invariant hardening, UX foundation, and automation baseline:
- [x] **Exact Domain Maths (`@fuelog/core`):** Full-to-full interval efficiency (`computeLogEfficiencies`, `aggregateIntervalEfficiency`) across partial/missed chains, monotonic per-vehicle odometer bracketing (`validateOdometerReading`, `deriveDistances`), multi-currency `cost = originalCost × exchangeRate` isolation, and Zod schemas.
- [x] **Nocturne UI & Navigation:** 4-tab primary navigation (`Log`, `History`, `Dashboard`, `Places`) with persistent header profile access, live `efficiencyUnit` (`L/100km`, `mpg_uk`, `mpg_us`, `km/L`) & `distanceUnit` (`km`, `mi`) formatting, inline onboarding, slide-over `EditLogSheet`, unified `Places` split-pane Map + Stations view, and RFC-4180 CSV/TSV dry-run importer.
- [x] **Multi-Vehicle Support & PWA:** Manage multiple cars/rentals under one account with an installable offline-first PWA (`< 4200 KiB` precache).
- [x] **Global & Automated Platform:** 10 locales (EN, GA, ES, FR, DE, JA, KO, SV, NO, FI; 492 keys with zero interpolation mismatches), Frankfurter multi-currency conversion, PDF export, MapLibre heatmaps & clustering, Cloud Functions (`onLogWrite`, `stationStats`, budget alerts), REST API (`/api/rest`), MCP server (`/api/mcp`), and CI/CD (OIDC Firebase + Vercel Production + `release-please` SBOM).

---

## Wave 1: Fuelog v3.0 — Intelligence, Garage TCO & Velocity *(Implementing Now via 5 Stacked PRs)*

### Epic 1 — Predictive Driver Intelligence Engine (`PR 1` + `PR 2`)
Turn raw fuel logs into proactive savings, anomaly detection, and cadence intelligence computed from a single shared `@fuelog/core` engine across Web, REST API, and MCP:
1. **Monthly Spend Forecast & Budget Pace (`computeSpendForecast`):**
   - Blends current month-to-date burn rate (`mtdSpend / dayOfMonth`) with trailing 90-day daily average using a progressive ramp (`weight = Math.min(1, dayOfMonth / 10)`) so early-month days (days 1–3) do not produce noisy spikes.
   - Evaluates against `userProfiles.monthlyBudget` into `on_track`, `caution` (`>= 80%`), `over_pace` (`>= 100%`), or `no_budget`.
2. **Full-to-Full Efficiency Anomaly Detection (`detectEfficiencyAnomalies`):**
   - Uses `computeLogEfficiencies` strictly over clean full-to-full intervals per vehicle (ignoring partial fills and missed/tainted chains).
   - Requires `>= 4` clean intervals per vehicle; compares latest 1–2 clean intervals against baseline median using Median Absolute Deviation (`15%+` drop and `> 1.5 × MAD`) to catch tyre pressure loss, sensor drift, or driving-cycle changes without false alarms.
3. **Per-Vehicle Refuel Cadence Predictor (`predictNextRefuels`):**
   - Computes median days between fill-ups per active vehicle (excluding same-day `< 0.5d` top-offs) and estimates next fill date & expected fill cost with 1-tap `/log?vehicleId=<id>` deep-linking.
4. **Best-Value Station Coach & Fuzzy Brand Grouping (`findBestValueStations`, `normalizeBrandName`, `buildCanonicalBrandList`):**
   - Groups trailing 90-day fill-ups strictly within matching `homeCurrency` by `stationId` or normalized brand name (`Circle-K` -> `Circle K`), computes weighted avg price/L savings vs overall baseline, and estimates monthly savings.
5. **Interfaces:** `@fuelog/core/src/insights.ts`, `GET /api/rest?type=insights`, MCP `get_driver_insights`, Nocturne Dashboard `InsightsSection`, QuickLog `?vehicleId=` + canonical brand pills, and normalized History brand filters.

### Epic 2 — Vehicle Maintenance, Service Log & Total Cost of Ownership (`PR 3` + `PR 4`)
Expand Fuelog from fuel-only tracking into complete garage health and per-km/mile TCO:
1. **Domain & Storage (`maintenanceLogs`):**
   - Categories: `oil_change`, `tyres`, `brakes`, `service`, `inspection`, `battery`, `insurance`, `tax`, `repair`, `other`.
   - Tracks `vehicleId`, `title`, `cost` (home currency), `timestamp`, optional `odometerKm`, `nextDueOdometerKm`, `nextDueDate`, `provider`, `notes`, `receiptUrl`.
   - Enforced by `validMaintenanceFields` in `firebase/firestore.rules` and composite indexes `(userId ASC, timestamp DESC)` & `(userId ASC, vehicleId ASC, timestamp DESC)`.
2. **Smart Reminder Engine (`evaluateMaintenanceReminders`):**
   - Uses only the latest service record per `(vehicleId, category)` with due targets, comparing `nextDueOdometerKm` against the vehicle's latest known fuel/service odometer and `nextDueDate` against now (`overdue`, `due_soon` within `1000 km` or `30 days`, `upcoming`).
3. **Total Cost of Ownership (`computeTotalCostOfOwnership`):**
   - Combines fuel + maintenance spend per vehicle or fleet into Fuel vs Maintenance split shares, category breakdowns, and true total cost per `km` / `mi`.
4. **Interfaces:** Lazy-loaded `/maintenance` route (keeping 4-tab `BottomNav` clean), accessible `MaintenanceSheet` drawer with smart presets (`+10,000 km`, `+15,000 km`, `+6 mo`, `+1 yr`), Dashboard TCO + Urgent Service Alert card, `VehicleCard` service shortcut, REST `/api/rest?type=maintenance*`, and MCP `list_maintenance` / `log_maintenance` / `get_maintenance_reminders`.

### Epic 3 — Everyday Logging Velocity, Appearance & Receipt AI v2 (`PR 5`)
1. **3-Way Theme Preference (`System / Light / Dark`):** Explicit `themePreference` persisted in `localStorage` with automatic migration from legacy `'theme'` and live OS `matchMedia` tracking while preserving navbar toggle compatibility.
2. **Receipt AI v2 & Totals Verification:** Extend `/api/extract-receipt` + Gemini prompt to return `currency` (3-letter ISO-4180 validated, triggering automatic FX lookup on QuickLog) and `unitPrice` (`/L`), surfacing a gentle yellow verification banner when `|cost - litres × unitPrice| / cost > 5%`.
3. **1-Tap Repeat Last Brand Pill:** One-tap fill chip in QuickLog when switching or logging for an active vehicle.

---

## Wave 2: Fuelog v3.1 — Frictionless Capture & Tax/Expense Export *(Next)*
- **Natural-Language & Voice Entry:** Quick-parse bar / Web Speech capture turning `"Spent 58 euro at Circle K for 34.2L odo 84210"` into pre-filled validated form fields using fuzzy brand canonicalization and odometer bounds.
- **Trip Purpose & Business Expense Tagging:** Optional `purpose: 'personal' | 'business' | 'commute'` tag on fuel/maintenance logs + downloadable accountant-ready CSV/PDF expense summary per vehicle and tax year.
- **Station Price-Drop Push Alerts:** Server-side comparison on `stationStats` updates notifying subscribed local drivers via existing FCM infrastructure when a frequented station drops cleanly below their trailing 90-day median.

## Wave 3: Fuelog v3.5 — Native EV & Plug-In Hybrid Support
- **Dual Energy Units:** Extend `fuelLogs` / charging sessions for `Electric` and `Hybrid` vehicles with `energyKwh`, charger tier (`AC` / `DC Fast`), home-tariff vs public network pricing, and native `Wh/km`, `kWh/100km`, and `mi/kWh` efficiency metrics inside `@fuelog/core` and charts.
- **Mixed-Energy PHEV Cost Analytics:** Unified cost-per-km combining petrol + kWh energy spend into a single TCO curve.

## Wave 4: Fuelog v4.0 — Multi-Driver Ecosystem & Platform Scale
- **Shared Family & Small-Fleet Vehicles:** `vehicleMembers` ACLs (`owner`, `driver`, `viewer`), Cloud Function attribution stamps (`loggedByDisplayName`), and shared odometer/reminder queues across household drivers.
- **Monorepo Workspaces Split (GitHub Issue #262):** Complete migration into `apps/web`, `apps/functions`, `apps/api`, and `packages/core` so server SDKs (`firebase-admin`, `@google/genai`, MCP SDK) stay strictly isolated from browser manifests.
- **Capacitor Native Packaging & OBD-II Telemetry Research:** Native iOS/Android shell for geofenced auto-prompts at stations, OS Quick Actions, and opt-in Bluetooth ELM327/OBD-II live odometer reading sync.

---

*Note: This roadmap is a living document. Priorities are adjusted based on user feedback and technological advancements.*
