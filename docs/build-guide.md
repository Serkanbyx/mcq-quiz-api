# MCQ Quiz API — Step-by-Step Build Guide

> **Archived: original build playbook.** This document is the original roadmap used to build the MCQ Quiz API from an empty folder to a deployable REST service. It is intentionally self-contained: each step can be executed in order to reproduce the project. The codebase may have evolved since this guide was written, so for the current setup, architecture, and deployment notes always defer to [../README.md](../README.md).

---

> **Project Summary:** MCQ Quiz API is a RESTful backend for multiple-choice quiz games. It exposes a full question bank (CRUD + text search), a quiz engine that builds randomized quiz sessions with the Fisher-Yates shuffle, optional timed quizzes with server-side countdown and auto-completion, instant per-answer feedback, automatic score calculation, and aggregate statistics plus a leaderboard. Data is persisted in an embedded SQLite database (`better-sqlite3`) using transactions, foreign keys, prepared statements, and indexes. The service ships with hardened defaults (Helmet, CORS, rate limiting, body size limit, recursive input sanitization, centralized error handling), interactive Swagger documentation, and an automated test suite built on the Node.js native test runner with zero extra dependencies.

Each step below is a self-contained prompt. Execute them in order.

Stack: Node.js (CommonJS), Express.js 4, SQLite via better-sqlite3, swagger-jsdoc + swagger-ui-express, Helmet, CORS, express-rate-limit, uuid, dotenv, nodemon (dev), node:test (test runner).

---

## Table of Contents

**PHASE 1 — Backend Foundation**

- STEP 1 — Project Scaffolding & Dependency Setup
- STEP 2 — Database Connection & Schema
- STEP 3 — Express App, Security Middleware & Error Handling

**PHASE 2 — Backend Resources**

- STEP 4 — Validation & Sanitization Middleware
- STEP 5 — Question Routes (CRUD, Search, Pagination)
- STEP 6 — Quiz Engine (Fisher-Yates, Timed Quizzes, Scoring)
- STEP 7 — Statistics & Leaderboard

**PHASE 3 — Documentation & Data**

- STEP 8 — Swagger / OpenAPI Documentation
- STEP 9 — Database Seeding

**PHASE 4 — Quality & Hardening**

- STEP 10 — Automated Tests (node:test)
- STEP 11 — Landing Page, Health Check & Graceful Shutdown

**PHASE 5 — Polish & Deploy**

- STEP 12 — Render Deployment & Environment Configuration

**Appendices**

- Appendix A — Shared Constants
- Appendix B — Response Envelope & Error Patterns
- Appendix C — Common Pitfalls
- Appendix D — Pre-flight Checklist

---

## Global Build Rules (apply to EVERY step)

- **No git operations.** Do not run `git init`, `git add`, `git commit`, `git push`, or any other `git` command. Version control is handled manually by the user.
- Do not install packages beyond the documented dependency list without explicit approval.
- Do not start long-running processes (servers, watchers) unless the step explicitly requires it; prefer `npm test` and one-shot scripts for verification.
- Treat every step as self-contained: it states its goal, the files it touches, the dependencies it needs, and a clear acceptance check.
- Prefer modern JavaScript (ES2020+, `async/await`, native methods) and reuse existing local patterns over introducing new abstractions.
- Every data-access path uses prepared statements; never build SQL by string-concatenating user input.
- Keep responses on a single envelope shape (`{ success, data | error }`) and route all failures through the centralized error handler.
- Prioritize security, input validation, performance (indexes, bounded pagination), and deployment readiness.

---

## Architecture at a Glance

```mermaid
flowchart LR
  Client[API Client / Swagger UI] -->|HTTP JSON| App[Express App]

  subgraph Middleware
    Helmet[Helmet] --> CORS[CORS] --> JSON[json limit 16kb] --> Sanitize[sanitizeBody] --> RateLimit[rate limiter /api]
  end

  App --> Middleware
  Middleware --> Routes

  subgraph Routes
    Q[questionRoutes] 
    QZ[quizRoutes]
    ST[statisticRoutes]
  end

  Routes --> Validate[validate.js]
  Routes --> DB[(better-sqlite3\nquiz.db WAL)]
  App --> Swagger[swagger-ui /api-docs]
  Routes --> ErrorHandler[errorHandler + notFoundHandler]
```

The Express app applies a fixed middleware chain to every request, then dispatches to three route groups. All routes share a single synchronous SQLite connection (singleton, WAL mode, foreign keys enabled). Errors are normalized by `AppError` and a centralized handler. Swagger UI is generated from JSDoc annotations co-located with the route handlers. There is no separate frontend; the only HTML is a static landing page served at `/`.

Directory layout produced by this guide:

```
src/
  server.js                 # bootstrap: init DB, listen, graceful shutdown
  app.js                    # express app, middleware, landing page, route mounting
  config/swagger.js         # OpenAPI definition + swagger-jsdoc setup
  database/
    connection.js           # singleton better-sqlite3 connection
    schema.js               # CREATE TABLE + lightweight migrations
    seed.js                 # idempotent sample-data seeder
  middleware/
    errorHandler.js         # AppError, errorHandler, notFoundHandler
    sanitize.js             # recursive input sanitizer
    validate.js             # request validators + shared constants
  routes/
    questionRoutes.js       # /api/questions
    quizRoutes.js           # /api/quizzes
    statisticRoutes.js      # /api/statistics, /api/leaderboard
  utils/
    pagination.js           # bounded page/limit parser
test/
  api.test.js               # end-to-end API tests (node:test + fetch)
```

---

# PHASE 1 — BACKEND FOUNDATION

---

## STEP 1 — Project Scaffolding & Dependency Setup

**Goal:** Create the project metadata, dependency manifest, scripts, and environment template.

**Files to create:**

- `package.json`
- `.env.example`
- `.gitignore`

**Dependencies:**

```bash
npm install better-sqlite3 cors dotenv express express-rate-limit helmet swagger-jsdoc swagger-ui-express uuid
npm install --save-dev nodemon
```

**Implementation notes:**

- Use CommonJS (`"type": "commonjs"`), entry point `src/server.js`.
- Define scripts:
  - `start`: `node src/server.js`
  - `dev`: `nodemon src/server.js`
  - `seed`: `node src/database/seed.js`
  - `test`: `node --test`
- `.env.example` documents the runtime configuration:

```bash
PORT=3000
NODE_ENV=development
DB_PATH=./data/quiz.db
CORS_ORIGIN=*
RATE_LIMIT_MAX=100
```

- `.gitignore` must exclude `node_modules/`, `data/`, `.env`, and `*.db` so the SQLite files and secrets never get committed.

**Acceptance check:** `npm install` completes, and `node -e "require('better-sqlite3')"` exits without error.

---

## STEP 2 — Database Connection & Schema

**Goal:** Provide a single, lazily-initialized SQLite connection and a self-migrating schema.

**Files to create:**

- `src/database/connection.js`
- `src/database/schema.js`

**Implementation notes:**

- `connection.js` exports `getConnection()` and `closeConnection()`. `getConnection()` returns a cached singleton; on first call it resolves `DB_PATH` (default `./data/quiz.db`), creates the parent directory if missing, opens the database, and sets pragmas:
  - `journal_mode = WAL` for concurrent reads.
  - `foreign_keys = ON` so cascades and references are enforced.
- `schema.js` exports `initializeDatabase()` which runs an idempotent `CREATE TABLE IF NOT EXISTS` batch for four tables:
  - `questions(id, question_text, category, difficulty CHECK(easy|medium|hard), created_at)`
  - `options(id, question_id FK→questions ON DELETE CASCADE, option_text, is_correct CHECK(0|1))`
  - `quizzes(id TEXT PK, total_questions, current_index, score, status CHECK(active|completed), category, difficulty, time_limit, started_at, created_at, completed_at)`
  - `quiz_questions(id, quiz_id FK→quizzes ON DELETE CASCADE, question_id FK→questions, question_order, selected_option_id FK→options, is_correct, time_spent, answered_at)`
- Add indexes on `options(question_id)`, `quiz_questions(quiz_id)`, `questions(category)`, and `questions(difficulty)`.
- Add a `hasColumn(db, table, column)` helper using `PRAGMA table_info` and apply lightweight `ALTER TABLE` migrations for `time_limit`, `started_at`, and `time_spent` so existing databases upgrade without data loss.

**Performance/security:** WAL mode plus targeted indexes keep reads fast; CHECK constraints and foreign keys guarantee integrity at the storage layer.

**Acceptance check:** Running a one-off script that calls `initializeDatabase()` creates `data/quiz.db` with all four tables (verify via `PRAGMA table_info`).

---

## STEP 3 — Express App, Security Middleware & Error Handling

**Goal:** Assemble the Express application with a hardened middleware chain and centralized error handling, then mount routes.

**Files to create:**

- `src/app.js`
- `src/middleware/errorHandler.js`

**Implementation notes:**

- `errorHandler.js` exports:
  - `AppError` — an operational error carrying `statusCode` and `isOperational`.
  - `errorHandler(err, req, res, next)` — maps to `err.statusCode || 500`, returns `{ success: false, error }`, and only leaks stack traces when `NODE_ENV === "development"`.
  - `notFoundHandler(req, res, next)` — forwards a 404 `AppError` for unmatched routes.
- `app.js` middleware order matters:
  1. `helmet({ contentSecurityPolicy: false })` (CSP off so Swagger UI assets load).
  2. `cors({ origin: process.env.CORS_ORIGIN || "*", methods: [GET, POST, PUT, DELETE], allowedHeaders: ["Content-Type"] })`.
  3. `express.json({ limit: "16kb" })` to cap payload size.
  4. `sanitizeBody` (added in STEP 4).
  5. `rateLimit({ windowMs: 15m, max: RATE_LIMIT_MAX || 100 })` mounted on `/api`.
- Mount order: `/api-docs` (Swagger), `/api/questions`, `/api/quizzes`, `/api` (statistics), then `notFoundHandler` and `errorHandler` LAST.
- Export the `app` without calling `listen` (the bootstrap in STEP 11 owns the lifecycle, and tests import the app directly).

**Acceptance check:** Importing `app.js` does not throw; hitting an undefined route returns a 404 JSON envelope.

---

# PHASE 2 — BACKEND RESOURCES

---

## STEP 4 — Validation & Sanitization Middleware

**Goal:** Centralize request validation and input sanitization.

**Files to create:**

- `src/middleware/validate.js`
- `src/middleware/sanitize.js`

**Implementation notes:**

- `validate.js` exports the shared constants `VALID_CATEGORIES` (`general`, `web`, `javascript`, `computer-science`, `database`) and `VALID_DIFFICULTIES` (`easy`, `medium`, `hard`), plus four validators that fail fast via `next(new AppError(message, 400))`:
  - `validateStartQuiz` — `totalQuestions` integer 1–50, `timeLimit` integer 30–3600, category/difficulty within the allow-lists.
  - `validateSubmitAnswer` — `optionId` required integer, optional non-negative `timeSpent`.
  - `validateCreateQuestion` — `questionText` ≥ 5 chars, `options` array of 2–6 items, exactly one `isCorrect`, every option has non-empty text.
  - `validateUpdateQuestion` — same rules but each field optional (partial update).
- `sanitize.js` exports `sanitizeBody` and `sanitizeValue`. The sanitizer recurses through objects/arrays and, for strings, trims whitespace and strips invisible control characters (`\u0000-\u001F`, `\u007F`). It must **not** strip printable characters such as `<` or `>`, so legitimate content like `"Is 5 > 3?"` is preserved; XSS output-encoding is the consuming client's responsibility because this API only returns JSON.

**Security/accessibility:** Validators return human-readable messages listing valid options, which improves API ergonomics and client-side error display.

**Acceptance check:** Posting an invalid question (e.g., one option) returns 400 with a descriptive message; a question containing `>` round-trips unchanged.

---

## STEP 5 — Question Routes (CRUD, Search, Pagination)

**Goal:** Implement the question bank API with bounded pagination and full-text-ish search.

**Files to create:**

- `src/utils/pagination.js`
- `src/routes/questionRoutes.js`

**Implementation notes:**

- `pagination.js` exports `parsePagination(query)` which returns `{ page, limit, offset }`. Defaults: `page = 1`, `limit = 20`, `MAX_LIMIT = 100`. Non-numeric, zero, or negative inputs fall back to defaults; oversized limits are clamped. This is the single source of truth for pagination across routes (DRY).
- Routes (all using prepared statements and the `{ success, data }` envelope):
  - `GET /` — list with optional `category`/`difficulty` filters, paginated; returns a `pagination` block (`page`, `limit`, `total`, `totalPages`).
  - `GET /search` — requires `q`; uses a parameterized `LIKE ?` (`%term%`); supports the same filters and pagination.
  - `GET /:id` — single question with options, or 404.
  - `POST /` — `validateCreateQuestion`, inserts question + options inside a transaction, returns 201.
  - `PUT /:id` — `validateUpdateQuestion`; partial update; if `options` provided, replaces them inside a transaction (delete + re-insert).
  - `DELETE /:id` — 404 if missing; cascade removes options.
- Define `GET /search` **before** `GET /:id` so `search` is not captured as an `:id`.
- Map snake_case columns to camelCase in responses and coerce `is_correct` to a boolean.

**Performance:** Pagination is always bounded; option lookups reuse a single prepared statement across the mapped result set.

**Acceptance check:** `GET /api/questions?limit=99999` returns `pagination.limit === 100`; `GET /api/questions/search` without `q` returns 400.

---

## STEP 6 — Quiz Engine (Fisher-Yates, Timed Quizzes, Scoring)

**Goal:** Implement the quiz lifecycle: start, answer, status, and final score.

**Files to create:**

- `src/routes/quizRoutes.js`

**Implementation notes:**

- Add a pure `shuffleArray` helper implementing the Fisher-Yates algorithm (returns a new array; does not mutate input).
- Add a `getQuestionByOrder(db, quizId, order)` helper that returns the question at a given order with its options **shuffled** and without the `isCorrect` flag (so clients can't read the answer key).
- Endpoints:
  - `POST /` — `validateStartQuiz`. Select candidate question IDs filtered by category/difficulty; 400 if none. Pick `min(totalQuestions, available)` via Fisher-Yates. Insert the `quizzes` row and the ordered `quiz_questions` rows in a transaction. Store `started_at` and optional `time_limit`. Return 201 with the first question and (when timed) `timeLimit`/`timeRemaining`.
  - `GET /:quizId` — returns status and, while active, the current question. If timed and elapsed ≥ limit, lazily mark the quiz `completed` and set `completed_at`. Include `timeRemaining` for active timed quizzes.
  - `POST /:quizId/answer` — `validateSubmitAnswer`. Reject if quiz missing (404), already completed (400), timed out (400), question already answered (400), or option invalid for the question (400). Record the selection, correctness, and `time_spent`; increment score on correct; advance `current_index`; auto-complete on the last question. Respond with `isCorrect`, the `correctAnswer`, running `score`, and the `nextQuestion` while active.
  - `GET /:quizId/score` — 400 unless the quiz is `completed`. Join `quiz_questions` to questions and options to build a per-question breakdown including `answered` (true when `selected_option_id` is not null), `isCorrect`, `selectedAnswer`, `correctAnswer`, and `timeSpent`. Compute `percentage = round(score / total_questions * 100)` and `totalTimeSpent`.

**Security:** The answer key is never exposed during an active quiz; correctness is computed server-side from the stored `is_correct` flag.

**Acceptance check:** A full start → answer (N times) → score cycle ends with `status === "completed"` and a `results` array of length `totalQuestions`, each entry exposing an `answered` boolean.

---

## STEP 7 — Statistics & Leaderboard

**Goal:** Provide aggregate analytics and a ranked leaderboard.

**Files to create:**

- `src/routes/statisticRoutes.js`

**Implementation notes:**

- `GET /statistics` aggregates: total questions, breakdown by category and by difficulty, quiz counts (total/completed/active), score stats (avg score, avg percentage, max, min over completed quizzes), and per-difficulty/per-category success rates computed from answered `quiz_questions`. Guard divide-by-zero with `|| 0` fallbacks.
- `GET /leaderboard` ranks completed quizzes by `percentage DESC, durationSeconds ASC` with optional `category`/`difficulty` filters. Compute duration via `julianday(completed_at) - julianday(created_at)` × 86400. Clamp `limit` with `Math.min(Math.max(Number(limit) || 10, 1), 100)`. Attach a 1-based `rank`.
- This router is mounted at `/api`, so its paths resolve to `/api/statistics` and `/api/leaderboard`.

**Acceptance check:** `GET /api/statistics` returns the nested `questions/quizzes/performance` object; `GET /api/leaderboard` returns ranked rows with bounded `limit`.

---

# PHASE 3 — DOCUMENTATION & DATA

---

## STEP 8 — Swagger / OpenAPI Documentation

**Goal:** Generate interactive API docs from JSDoc annotations.

**Files to create:**

- `src/config/swagger.js`

**Implementation notes:**

- Configure `swagger-jsdoc` with OpenAPI `3.0.0`, project info, a single server entry `{ url: "/api" }`, and tag groups (`Questions`, `Quizzes`, `Statistics`).
- Point `apis` at `./src/routes/*.js` so schema/path annotations live next to their handlers.
- In `app.js`, mount `swaggerUi.serve` + `swaggerUi.setup(swaggerSpec, { explorer: true })` at `/api-docs`.
- Annotate each route with `@swagger` blocks: reusable `components.schemas` (e.g., `Question`, `Option`, `CreateQuestionBody`, `StartQuizBody`, `SubmitAnswerBody`, `QuizStatus`) plus per-path summaries, parameters, and response codes.

**Acceptance check:** Visiting `/api-docs` renders the Swagger UI with all three tag groups and working "Try it out".

---

## STEP 9 — Database Seeding

**Goal:** Provide an idempotent seeder with a representative question set.

**Files to create:**

- `src/database/seed.js`

**Implementation notes:**

- Call `initializeDatabase()` first so the seeder also works on a fresh database.
- Define ~20 sample questions spanning all categories and difficulties, each with one correct option.
- Skip seeding if `questions` already has rows (log the count and exit) to keep the command idempotent.
- Insert all questions and options inside a single transaction for speed and atomicity, then `closeConnection()`.

**Acceptance check:** `npm run seed` populates the database once; a second run reports "already has N questions" and makes no changes.

---

# PHASE 4 — QUALITY & HARDENING

---

## STEP 10 — Automated Tests (node:test)

**Goal:** Add an end-to-end test suite with zero additional dependencies.

**Files to create:**

- `test/api.test.js`

**Implementation notes:**

- Use the Node.js built-in runner (`node:test`), `node:assert/strict`, and the global `fetch` (Node 18+). No supertest, no jest.
- Before the suite: set `process.env.DB_PATH` to an isolated `test/test-quiz.db`, set `NODE_ENV=test`, remove any stale test DB files (`.db`, `.db-shm`, `.db-wal`), then `initializeDatabase()`, seed a few questions directly, and `app.listen(0)` to grab an ephemeral port.
- After the suite: close the server, `closeConnection()`, and delete the test DB files.
- Cover: health check, paginated list, limit clamping (`99999 → 100`), invalid pagination fallback, search (missing `q` → 400, hit → results), create question (and angle-bracket preservation), invalid-payload rejection, the full quiz flow (start → answer → score with the `answered` field), unknown-route 404, and statistics aggregation.

**Acceptance check:** `npm test` passes all cases and leaves no `test-quiz.db*` files behind.

---

## STEP 11 — Landing Page, Health Check & Graceful Shutdown

**Goal:** Add a polished entry point, a health probe, and a clean lifecycle.

**Files to create/edit:**

- `src/app.js` (add `GET /`, `GET /api`, `GET /api/health`)
- `src/server.js`

**Implementation notes:**

- `GET /` serves a self-contained, responsive HTML landing page (inline CSS, no external assets) linking to `/api-docs`, `/api`, and `/api/health`.
- `GET /api` returns API metadata and the list of endpoint groups; `GET /api/health` returns `{ success, status: "healthy", timestamp }`.
- `server.js` loads `dotenv`, calls `initializeDatabase()`, starts `app.listen(PORT)`, and registers `SIGTERM`/`SIGINT` handlers that close the server and the database before `process.exit(0)`.

**Accessibility:** The landing page uses semantic structure, sufficient contrast, and `rel="noopener noreferrer"` on external links.

**Acceptance check:** `npm start` logs the listen URL; `GET /api/health` returns `healthy`; `Ctrl+C` shuts down without dangling handles.

---

# PHASE 5 — POLISH & DEPLOY

---

## STEP 12 — Render Deployment & Environment Configuration

**Goal:** Make the service deployable on Render and document persistence constraints.

**Files to create:**

- `render.yaml`

**Implementation notes:**

- Define a single `web` service: `runtime: node`, `plan: free`, `buildCommand: npm install`, `startCommand: npm run seed && npm start`.
- Set env vars `NODE_ENV=production` and `DB_PATH=./data/quiz.db`.
- Document the key constraint: the free Render plan uses an **ephemeral filesystem**, so the SQLite database resets on every restart/redeploy. The seeder re-creates sample questions on boot, but user-created questions and quiz history do not persist. For durable data, attach a paid persistent disk (e.g., mount at `/var/data`, set `DB_PATH=/var/data/quiz.db`) or migrate to a managed database. Include the disk block as a commented example.

**Acceptance check:** `render.yaml` is valid and the documented start command boots a seeded instance.

---

# Appendix A — Shared Constants

Defined once in `src/middleware/validate.js` and reused across validators:

```js
const VALID_CATEGORIES = ["general", "web", "javascript", "computer-science", "database"];
const VALID_DIFFICULTIES = ["easy", "medium", "hard"];
```

Pagination defaults (in `src/utils/pagination.js`):

```js
const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
```

Environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP listen port |
| `NODE_ENV` | `development` | Toggles stack-trace exposure in errors |
| `DB_PATH` | `./data/quiz.db` | SQLite file location |
| `CORS_ORIGIN` | `*` | Allowed CORS origin |
| `RATE_LIMIT_MAX` | `100` | Max requests per 15-minute window on `/api` |

---

# Appendix B — Response Envelope & Error Patterns

Success responses always use:

```json
{ "success": true, "data": { } }
```

List endpoints add a `pagination` block. Errors always use:

```json
{ "success": false, "error": "Human-readable message" }
```

Throw operational errors with `next(new AppError(message, statusCode))`. The centralized `errorHandler` converts non-operational errors to a generic 500 and only includes `stack` when `NODE_ENV === "development"`. Always register `notFoundHandler` and `errorHandler` after all routes.

---

# Appendix C — Common Pitfalls

- **Route ordering:** `GET /questions/search` must be declared before `GET /questions/:id`, otherwise `search` is treated as an id.
- **Unbounded pagination:** Never pass raw `limit`/`page` to SQL. Route everything through `parsePagination` to clamp `limit` to `MAX_LIMIT`.
- **Over-aggressive sanitization:** Do not strip `<`/`>`; it corrupts legitimate question text. Strip only control characters and trim.
- **Leaking the answer key:** `getQuestionByOrder` must omit `isCorrect` while a quiz is active.
- **Divide-by-zero in stats:** Guard average/percentage calculations with `|| 0` and only aggregate over completed quizzes where appropriate.
- **Helmet vs Swagger:** Keep `contentSecurityPolicy: false` so Swagger UI assets render.
- **Test isolation:** Point `DB_PATH` at a throwaway file and clean up `.db`, `.db-shm`, and `.db-wal` before and after the run.
- **Ephemeral hosting:** On Render free tier, SQLite is wiped on restart; rely on the boot-time seeder for demos and document the limitation.

---

# Appendix D — Pre-flight Checklist

- [ ] `npm install` succeeds and `better-sqlite3` loads.
- [ ] `npm run seed` populates the database and is idempotent on re-run.
- [ ] `npm start` boots, logs the URL, and `GET /api/health` returns `healthy`.
- [ ] `/api-docs` renders all three tag groups.
- [ ] `npm test` passes and leaves no `test-quiz.db*` artifacts.
- [ ] Pagination clamps `limit` to 100 and falls back on invalid input.
- [ ] Active quizzes never expose `isCorrect`.
- [ ] `.gitignore` excludes `node_modules/`, `data/`, `.env`, and `*.db`.
- [ ] Errors return the `{ success: false, error }` envelope without leaking stack traces in production.
