# Grocery Store — Claude Code Guide

## Current status

**Phase 2 complete.** GitHub OAuth 2.1 + PKCE is implemented. Browser frontend (Preact + Vite + FullCalendar) is deployed on Cloudflare Pages. Both Claude.ai and the browser UI authenticate via the same OAuth server.

---

## Project overview

A remote MCP server that gives Claude persistent memory for weekly dinner planning, with a browser UI for direct pantry and meal-plan management.
Core features: pantry/grocery tracking (what's in stock, what's run out), meal planning with a drag-and-drop calendar.

**Stack:**
- Cloudflare Worker (MCP server + OAuth 2.1)
- Cloudflare Pages (browser frontend — Preact + Vite + FullCalendar)
- Cloudflare D1 (SQLite — pantry, meal plans, users)
- TypeScript throughout (shared types in `types/shared.ts`)
- Wrangler for local dev and deployment
- GitHub Actions for CI/CD

---

## Repository structure

```
/
├── src/                      # Cloudflare Worker
│   ├── index.ts              # Entry point — routing + CORS
│   ├── mcp/
│   │   ├── server.ts         # MCP protocol handler
│   │   └── tools/
│   │       ├── pantry.ts
│   │       └── meals.ts
│   ├── auth/
│   │   ├── middleware.ts     # Bearer JWT + dev token auth
│   │   ├── oauth.ts          # GitHub OAuth 2.1 + PKCE server
│   │   └── jwt.ts            # JWT sign/verify
│   ├── db/
│   │   ├── schema.sql        # Source of truth for D1 schema
│   │   ├── queries.ts        # Typed query helpers
│   │   └── oauth.ts          # OAuth table queries
│   └── types.ts              # Worker types (re-exports shared.ts + adds Env)
├── types/
│   └── shared.ts             # Data types shared by Worker and frontend
├── frontend/                 # Cloudflare Pages SPA
│   ├── src/
│   │   ├── auth.ts           # Browser PKCE OAuth flow + token storage
│   │   ├── api.ts            # MCP transport abstraction
│   │   ├── App.tsx           # Root component, routing
│   │   └── views/
│   │       ├── Pantry.tsx
│   │       └── MealPlan.tsx
│   ├── index.html
│   ├── vite.config.ts
│   ├── tsconfig.json
│   └── package.json
├── migrations/               # D1 migration files
├── scripts/
│   └── backfill-embeddings.ts  # One-off: embed existing meals into Vectorize
├── test/
│   ├── mcp.test.ts           # Unit/integration tests — AI + Vectorize mocked via vi.spyOn
│   ├── mcp.integration.test.ts  # Real-service integration tests (requires Cloudflare creds)
│   ├── setup.ts              # Applies D1 migrations before each test file
│   ├── env.d.ts              # Cloudflare.Env augmentation for test bindings
│   └── tsconfig.json
├── .github/workflows/
│   ├── ci.yml                # Typecheck + test on push/PR
│   ├── deploy-prod.yml       # Worker production deploy (manual)
│   ├── deploy-pages.yml      # Frontend production deploy (manual)
│   └── deploy-staging.yml    # Sequential staging deploy: Worker then Pages (manual)
├── vitest.config.ts              # Default test config — remoteBindings: false, AI/Vectorize mocked
├── vitest.integration.config.ts  # Integration test config — remoteBindings: true
├── tsconfig.json
├── wrangler.toml
└── package.json
```

---

## Commands

```bash
# Install dependencies
npm install
cd frontend && npm install && cd ..

# Local development
npm run dev                   # Worker on http://localhost:8787
cd frontend && npm run dev    # Frontend on http://localhost:5173

# Run tests (single pass, AI + Vectorize mocked)
npm test                      # vitest run

# Run tests in watch mode
npm run test:watch            # vitest

# Run integration tests against real Cloudflare AI + Vectorize
CLOUDFLARE_API_TOKEN=<token> CLOUDFLARE_ACCOUNT_ID=<id> npm run test:integration

# Type-check
npm run typecheck             # Worker + test
cd frontend && npm run typecheck  # Frontend

# Apply DB migrations locally
npm run migrate:local

# Apply DB migrations to production
npm run migrate:prod

# Deploy Worker to Cloudflare
npm run deploy

# Create a new migration file
npm run migration:new -- <name>

# Tail production logs
npm run logs
```

---

## Development workflow

- OAuth is always on (`ENABLE_OAUTH = "true"` in `wrangler.toml`). For local dev you need a GitHub OAuth App pointed at `http://localhost:8787/oauth/callback` — see SETUP.md.
- Required `.dev.vars` for full local dev:
  ```
  GITHUB_CLIENT_ID=<local oauth app client id>
  GITHUB_CLIENT_SECRET=<local oauth app client secret>
  JWT_SECRET=<any 32+ char random string>
  ALLOWED_ORIGIN=http://localhost:5173
  ```
- Optional `.dev.vars` additions for curl testing (not needed for the browser frontend):
  ```
  DEV_TOKEN=some-local-secret
  DEV_USER_ID=usr_local
  ```
- Required `frontend/.env.local`:
  ```
  VITE_WORKER_URL=http://localhost:8787
  ```
- Use `--local` flag for all D1 operations during development — this hits a local SQLite file, not the remote database.
- Automated tests live in `test/mcp.test.ts`. They use `@cloudflare/vitest-pool-workers` (real Workers runtime, Miniflare, in-memory D1). AI and Vectorize bindings are mocked via `vi.spyOn` so no Cloudflare credentials are needed — this is what CI runs.

---

## Testing: two modes

### `npm test` (default, no credentials needed)

Uses `vitest.config.ts` with `remoteBindings: false`. A `beforeAll` block in `test/mcp.test.ts` mounts `vi.spyOn` mocks on `env.AI.run`, `env.MEAL_EMBEDDINGS.upsert`, `env.MEAL_EMBEDDINGS.deleteByIds`, and `env.MEAL_EMBEDDINGS.query` before any test runs. This bypasses the workerd remote-binding proxy stubs, which would otherwise throw at the C++ layer when accessed without credentials.

- Works in CI without any Cloudflare account
- Keyword fallback in `meal_search` ensures search tests pass even though the Vectorize mock returns empty

### `npm run test:integration` (real AI + Vectorize)

Uses `vitest.integration.config.ts` with `remoteBindings: true`. D1 is still in-memory; AI and Vectorize hit real Cloudflare services.

**Prerequisites:**
```bash
export CLOUDFLARE_API_TOKEN=<token with Workers AI + Vectorize permissions>
export CLOUDFLARE_ACCOUNT_ID=daa76d4bc2fe0d7a9db6a072096fc5b5
# The Vectorize index must exist:
# wrangler vectorize create meal-embeddings --dimensions=768 --metric=cosine
```

**Why a separate test file?** The default `test/mcp.test.ts` mocks the bindings unconditionally in `beforeAll`, so running it with `remoteBindings: true` would still use mocks — not real services. `test/mcp.integration.test.ts` contains no `vi.spyOn` setup and exercises the actual AI embedding + Vectorize upsert/query code paths.

**Eventual consistency:** Vectorize may not reflect a freshly-upserted vector immediately. `meal_search` handles this via a keyword fallback (`meal_plan_suggest` does not — it may return "No past meals found" on the first run after a fresh upsert).

---

## Database schema

Canonical schema lives in `src/db/schema.sql`. Never edit D1 directly — always go through migrations so the schema stays in sync across local/prod.

```sql
CREATE TABLE users (
  id TEXT PRIMARY KEY,          -- GitHub user ID (oauth sub)
  email TEXT,
  household_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE households (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE pantry_items (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  name TEXT NOT NULL,
  category TEXT,
  quantity REAL,
  unit TEXT,
  in_stock INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);

CREATE TABLE meal_entries (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  date TEXT NOT NULL,           -- ISO date (YYYY-MM-DD)
  slot TEXT NOT NULL,           -- breakfast | lunch | dinner | snack
  servings REAL,
  name TEXT NOT NULL,
  ingredients TEXT,             -- JSON-encoded MealIngredient[]
  steps TEXT,                   -- JSON-encoded string[]
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_pantry_household ON pantry_items(household_id);
CREATE INDEX idx_meal_entries_household_date ON meal_entries(household_id, date);
```

---

## MCP tools

Add new tools in `src/mcp/tools/`. Each file exports a `definition` (JSON Schema) and a `handler` function.

### Pantry tools

| Tool | Description |
|------|-------------|
| `pantry_list` | List all pantry items, optionally filtered by category or in_stock status |
| `pantry_update` | Update quantity/stock status for an item (or create if new) |
| `pantry_mark_out` | Mark one or more items as out of stock |
| `pantry_bulk_update` | Update multiple items at once (e.g. after a grocery shop) |

### Meal planning tools

| Tool | Description |
|------|-------------|
| `meal_plan_get` | Get meals for a date range |
| `meal_plan_set` | Set, update or clear meals (one per date and slot) |
| `meal_plan_delete` | Remove meals for specific days |
| `meal_plan_move` | Move or swap a meal, with its rating |
| `meal_plan_suggest` | (future) Suggest meals based on what's in the pantry |

A day holds one meal per slot (`breakfast`, `lunch`, `dinner` — the default — `snack`). An update keeps the ingredients, steps and servings it leaves out. Ratings are per date, slot and meal version, so move meals with `meal_plan_move`, not by clearing and re-adding them.

`servings` is how many people a recipe feeds: `food_log_log_meal` logs `portions / servings` of it and `meal_plan_evaluate` reports per person. It falls back to the servings saved with the targets, then 1.

### Quantities and units

Units are defined once in `types/units.ts`: mass, volume (including NZ tsp/tbsp/cup), counts (clove, slice…) and packs (can, jar, bunch…). Meals reject other units. The grocery list converts within a family and, for an in-stock item with a smaller pantry quantity, lists the shortfall (`quantity`) and what's on hand (`have`).

### Ingredients and their names

Pantry items, meal ingredients, product links and nutrition profiles each store a name. `ingredient_aliases` says which names are the same ingredient, and every lookup goes through `IngredientNames` (`types/ingredients.ts`, loaded with `loadIngredientNames`) — never compare ingredient names directly. A merge rewrites nothing, so `ingredient_unmerge` reverses it. Records under the main name win over those under an alias. `pantry_rename` keeps the old name as an alias. Linking a product also imports its nutrition when the ingredient has none; when the product lists none, the tools say how to add it and the details panel offers manual entry or copying another product's.

Tools: `ingredient_list` (with possible duplicates), `ingredient_get`, `ingredient_merge`, `ingredient_unmerge`. The Pantry tab's details panel uses them.

### Plan evaluation

`plan_targets_set` saves per-person daily nutrient ranges, a weekly budget and default servings (preference `nutrition_targets`). `meal_plan_evaluate` scores a draft (`meals`, unsaved) or the saved plan against them (`src/mcp/tools/plan.ts`). The web app's Targets tab edits the targets and evaluates the saved plan. The Nutrition tab's daily log shows a forecast for the day beside what was logged (`frontend/src/forecast.ts`): the logged entries plus each planned meal not yet logged (`costs: false` skips pricing). A meal counts as logged when an entry has its slot as category, or its name under a category that isn't a slot. A target is `unknown` when missing values could change the answer, and so is the budget when something is unpriced.

### Activity and calorie targets

`base_calories` (in the household's targets) is an optional calorie range before activity. Activity calories are per user (`activity_entries`), entered by hand or imported from Strava, and `activity_settings` holds the share eaten back (default 0.5) and whether to use it. The day's range is base + share × activity (`activityAdjusted` in `types/targets.ts`). Only the Nutrition tab and `activity_get` use it; `meal_plan_evaluate` keeps the fixed targets.

Tools: `activity_get`, `activity_log`, `activity_delete`, `activity_settings_set`.

Strava (`src/strava/`, routes in `src/routes/strava.ts`) needs `STRAVA_CLIENT_ID`, `STRAVA_CLIENT_SECRET` and `INTEGRATION_SECRET`. The callback hands the code to the web app, which completes the link while signed in. Importing a day replaces that day's Strava entries; calories come only from the single-activity endpoint, so it's one request per activity. Imports expire after `STRAVA_DATA_RETENTION_DAYS` (default 7, `0` never): reads skip them and an hourly cron deletes them.

### Supermarket tools

Product, ingredient and nutrition search. Every tool takes an optional `provider` (default `newworld`).

| Tool | Description |
|------|-------------|
| `supermarket_store_list` | Find stores |
| `supermarket_store_set` | Save the household's store (preference `supermarket_store:<provider>`) |
| `supermarket_product_search` | Search with prices, optionally with nutrition for the top 5 |
| `supermarket_product_get` | Ingredients, allergens, nutrition panel, barcode |
| `supermarket_macros_import` | Save a product's panel to `ingredient_macros` |
| `supermarket_product_link` / `_unlink` | Set which product an ingredient is bought as (`ingredient_products`) |
| `grocery_list_price` | Grocery list with per-item cost and total |

Search fetches up to 50 results and reorders them (`src/supermarkets/rank.ts`), because the chain orders by popularity and staples end up below flavoured or baby products.

Food log entries record what was left out (`missing_ingredients`, `partial_fields`), and day responses list `incomplete` totals — never report an unknown macro as a real zero. `ingredient_macros.unit_size` (one egg = 46 g) converts between counts and weight (`types/units.ts`, shared with the web app so its logging preview matches the server).

Prices come through `src/supermarkets/price-cache.ts` (table `product_cache`, per store, shared by all households). Under a day old, a price is reused; up to 7 days, it is shown dated (`price_as_of`) and refetched after the response (`waitUntil`); older or missing ones are fetched first. With `PRICE_BATCH_LOOKUP` not `"false"` (the default) the provider's `getPrices` fetches them 50 per request (New World `decorateProducts`, which has no nutrition); otherwise one request per product (at most 40), stopping once a whole batch of them fails. Product details, search and nutrition import are always live. Foodstuffs' `price` field is the shelf price: card specials and multi-buys come from `promotions`. Pack counts are estimated in `src/supermarkets/pricing.ts`; when units can't be compared it assumes one pack and says so.

The saved store is per household and used automatically; users can also pick it in the web app (Integrations tab).

`ingredient_macros.portion_size` is the usual serving (the default when logging without a quantity); `serving_size` is only what the values are quoted per. Imports take it from the pack's serving size.

Imported profiles feed `food_log_add` and `food_log_log_meal`, and record their origin in `ingredient_macros.source*` (`source` is the provider id). A manual `ingredient_macros_set` that changes the values clears it. Fresh produce and meat often have no panel.

**Providers** live in `src/supermarkets/`. To add a chain, implement `SupermarketProvider` (`types.ts`) and add it to `PROVIDERS` in `index.ts`; the tools need no changes. The provider maps its API into the shared shapes (money in dollars, nutrition per 100g/ml and per serving) and validates its own store and product ids.

The only provider is New World (`foodstuffs.ts`), using Foodstuffs' unofficial anonymous API: undocumented and can change without notice. Shapes follow the Foodstuffs provider in `trundler-mcp`; the guest token is a plain `POST /api/user/get-current-user`, so no `curl` is needed. Pak'nSave runs the same platform, so it should only need another banner config (untested).

---

## MCP protocol notes

- Transport: HTTP (Streamable HTTP, not SSE) — required for Cloudflare Workers
- Endpoint: `POST /mcp` — all MCP messages go here
- Auth header in prod: `Authorization: Bearer <OAuth access token>`
- Auth header for curl testing: `X-Dev-Token: <value from .dev.vars>` (requires `DEV_TOKEN` set)
- MCP version: target the latest stable spec (https://spec.modelcontextprotocol.io/specification/)

---

## Auth

GitHub OAuth 2.1 with PKCE. The Worker acts as both an OAuth server (to Claude.ai and the browser) and an OAuth client (to GitHub).

### Flow

1. Client discovers auth endpoints via `GET /.well-known/oauth-authorization-server` (RFC 8414)
2. Client hits `GET /authorize` → Worker redirects to GitHub OAuth
3. GitHub redirects to `GET /oauth/callback` → Worker exchanges code for GitHub token, looks up or creates user, issues a short-lived MCP auth code
4. Worker redirects to the client's `redirect_uri` with the auth code
5. Client POSTs to `POST /token` with the auth code + PKCE verifier → Worker returns a signed JWT
6. Client uses the JWT as `Authorization: Bearer` on MCP requests; refreshes proactively 5 min before expiry

### Endpoints

| Path | Purpose |
|------|---------|
| `GET /.well-known/oauth-authorization-server` | RFC 8414 metadata |
| `GET /.well-known/oauth-protected-resource` | RFC 9728 resource metadata |
| `POST /register` | Dynamic Client Registration (RFC 7591) |
| `GET /authorize` | Starts GitHub redirect |
| `POST /token` | Issues JWT for auth code or refresh token |
| `GET /oauth/callback` | GitHub OAuth callback |

### Token refresh

Returns `invalid_grant` (RFC 6749) when a refresh token is expired or invalid, so clients restart the auth flow rather than retrying indefinitely.

Refresh tokens rotate on each use and expire after 30 days unused. The web app shares one refresh between parallel requests and tabs, and stays signed in through temporary refresh failures (`frontend/src/auth.ts`).

### Installed app (PWA)

The last tab is restored when the app opens at `/`. Grocery list ticks are saved on the device for a day (`frontend/src/ticks.ts`). Views showing data that Claude can change refetch quietly on return to the app (`useRefreshOnReturn`); a new one should too, without resetting forms or showing a spinner. Home screen shortcuts are in both manifests.

---

## Environment variables

### `.dev.vars` (local only, gitignored)

```
GITHUB_CLIENT_ID=<local oauth app>
GITHUB_CLIENT_SECRET=<local oauth app>
JWT_SECRET=<32+ char random string>
ALLOWED_ORIGIN=http://localhost:5173

# Optional — enable dev token auth (curl + frontend VITE_DEV_TOKEN):
ENABLE_DEV_AUTH=true
DEV_TOKEN=some-local-secret
DEV_USER_ID=usr_local
```

### `frontend/.env.local` (gitignored)

```
VITE_WORKER_URL=http://localhost:8787
```

### Production secrets (set via `wrangler secret put <NAME>`)

```
GITHUB_CLIENT_ID
GITHUB_CLIENT_SECRET
JWT_SECRET
```

### `wrangler.toml` vars (non-secret, committed)

```
ENABLE_OAUTH = "true"
ALLOWED_ORIGIN = "https://grocery-store-frontend.pages.dev"
```

---

## Coding conventions

- TypeScript strict mode on
- No `any` — use `unknown` and narrow explicitly
- Shared data types go in `types/shared.ts`; Worker-specific types in `src/types.ts`
- D1 queries go in `src/db/queries.ts` — no inline SQL elsewhere
- Each MCP tool handler is a pure async function: `(args, env, userId) => Promise<ToolResult>`
- Errors returned as MCP error responses, not thrown (Workers have no uncaught handler)
- Dates stored as Unix timestamps (integers) in D1; ISO date strings (`YYYY-MM-DD`) in MCP responses

---

## Useful references

- [MCP specification](https://spec.modelcontextprotocol.io/specification/)
- [Cloudflare Workers docs](https://developers.cloudflare.com/workers/)
- [Cloudflare D1 docs](https://developers.cloudflare.com/d1/)
- [Wrangler CLI](https://developers.cloudflare.com/workers/wrangler/)
- [OAuth 2.1 draft](https://datatracker.ietf.org/doc/html/draft-ietf-oauth-v2-1)
