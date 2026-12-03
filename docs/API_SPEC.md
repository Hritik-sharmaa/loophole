# Loophole — API Spec

Base URL: `https://api.<domain>` (local: `http://localhost:3001`). All bodies are JSON. Types shared with the frontend live in `packages/shared/src/`.

## Conventions

- **Auth:** `Authorization: Bearer <supabase access token>` on every route unless marked Public.
- **Errors:** `{ "error": { "code": "LESSON_LOCKED", "message": "Finish the previous lesson first." } }`

| HTTP | code                                      | When                                                                              |
| ---- | ----------------------------------------- | --------------------------------------------------------------------------------- |
| 400  | `VALIDATION_FAILED`                       | DTO validation failed                                                             |
| 401  | `UNAUTHENTICATED`                         | Missing or invalid token                                                          |
| 403  | `LESSON_LOCKED`                           | Lesson not yet unlocked                                                           |
| 404  | `NOT_FOUND`                               | Resource does not exist                                                           |
| 409  | `ILLEGAL_TRANSITION`                      | Duel action not allowed in its state                                              |
| 409  | `USERNAME_TAKEN`                          | `PATCH /me` with a username in use                                                |
| 429  | `RATE_LIMITED` / `DAILY_LIMIT_REACHED`    | Throttle, AI cap, or a run of yours still going (one at a time per user, ADR-054) |
| 500  | `INTERNAL_ERROR`                          | Unexpected server error                                                           |
| 502  | `EXECUTOR_UNAVAILABLE` / `AI_UNAVAILABLE` | Piston or Gemini down                                                             |
| 503  | `EXECUTOR_BUSY`                           | Piston's queue is full (20 runs waiting)                                          |

## REST endpoints

### Health

| Method | Path      | Auth   | Response                                                             |
| ------ | --------- | ------ | -------------------------------------------------------------------- |
| GET    | `/health` | Public | `{ status: "ok", piston: "ok" \| "down", database: "ok" \| "down" }` |

The `database` check runs `select 1`. A daily GitHub Actions job (`.github/workflows/keep-supabase-awake.yml`) calls this route so the free Supabase project never sees 7 idle days and pauses.

### Users — S1

| Method | Path           | Body                                                  | Response                                                                                                                                                                                                                                                                        |
| ------ | -------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/me`          | —                                                     | `{ id, username, avatarUrl, xp, streak: { current, longest, freezes }, rating, lessonsCompleted, dailyGoal, todayXp, lessonLanguage, avatar }` — `dailyGoal` is 10, 20, 30 or null; `todayXp` is XP since 00:00 IST (ADR-033); `lessonLanguage` is `en` or `hinglish` (ADR-042) |
| GET    | `/me/activity` | —                                                     | `{ from, today, days: [{ date, xp }] }` — XP per IST day from `from` (Monday four weeks ago) to `today`; days without XP are left out (ADR-033)                                                                                                                                 |
| PATCH  | `/me`          | `{ username?, dailyGoal?, lessonLanguage?, avatar? }` | updated profile; `dailyGoal` must be 10, 20 or 30 and `lessonLanguage` `en` or `hinglish` (400 otherwise); `avatarUrl` is no longer accepted (ADR-054)                                                                                                                          |

- **Lesson language (ADR-042):** `GET /lessons/:id`, the cheat sheet, the bug hunt and practice answer in the caller's `lessonLanguage`: card titles and bodies, bug fixes, the quick check's question, explanation and word options, the exercise prompt, and web and git checklist labels (also in `POST /submissions` results). Code, outputs and answers are the same in both. A lesson without Hinglish yet comes back in English. The response shapes don't change, and the stored Hinglish is never sent as such.

### Lessons — S2

| Method | Path                                      | Response                                                                                                                                                                                                                                                                                 |
| ------ | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/courses`                                | `[{ id, slug, title, language, description, lessonCount, completedCount, lastActivityAt }]` — the catalog with the user's progress; started courses first, most recent first, then by title (ADR-023)                                                                                    |
| GET    | `/courses/:slug/path`                     | `{ course, units: [{ id, title, bugs, lessons: [{ id, title, state: "locked" \| "active" \| "completed" }] }], certificateSlug }` — `bugs` is the unit's Bug hunt length (ADR-031); `certificateSlug` is the user's certificate for this course, or null (ADR-030)                       |
| GET    | `/courses/:slug/practice`                 | `{ course, items: [{ kind: "check", lesson, check } \| { kind: "bug", lesson, body, code, bug: { line, fix } }] }` — up to 8 questions from lessons the user finished, older ones more likely; empty before any lesson is done; a new mix each call; 404 for an unknown course (ADR-037) |
| GET    | `/courses/:slug/units/:unitId/cheatsheet` | `{ unitId, title, lessons: [{ title, cards: [{ title, body, code? }] }] }` — the unit's teaching cards, open for locked units too; no bug cards, quick checks, outputs or exercises. 404 if the unit isn't in that course, 400 if `unitId` is not a uuid (ADR-030)                       |
| GET    | `/courses/:slug/units/:unitId/bug-hunt`   | `{ unitId, title, bugs: [{ lesson, title, body, code, bug: { line, fix } }] }` — the unit's spot-the-bug cards for its review; ungraded, no XP, so the answers may be sent. Same 404 / 400 as the cheat sheet (ADR-031)                                                                  |
| GET    | `/lessons/:id`                            | `{ id, title, course: { slug, title, language }, learn, exercise: { id, kind, prompt, starterCode, sampleTests: [{ input, expectedOutput }], checks: [label] } }` — 403 `LESSON_LOCKED` if locked, 404 if unknown, 400 if `id` is not a uuid                                             |

`hidden_tests` must never appear in any of these responses. `test/lessons.e2e-spec.ts` searches every response body for it.

**Projects (ADR-043):** each unit's last lesson may be a checkpoint project: `project: true` in `GET /courses/:slug/path` lessons and in `GET /lessons/:id`, `learn: null`, and a prompt of several lines (one step each). A project opens when the lesson before it is done and doesn't lock the lessons after it; a first pass pays 30 XP instead of 10.

`learn` is the Learn step (ADR-021), or `null` for a lesson without one: `{ cards: [{ title, body, code?, input?, output? }], check: { question, code?, options, answer, explanation } }`. The quick check's `answer` is sent on purpose: the check is ungraded, pays no XP and records nothing.

### Runs — Learn step (ADR-021)

| Method | Path    | Body                                                                  | Response                                                                                                                                                                                                                                           |
| ------ | ------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/runs` | `{ lessonId: uuid, code: string (≤ 20 KB), input?: string (≤ 1 KB) }` | 200 `{ stdout, stderr, timedOut }` — 400 `NOT_RUNNABLE` for a web lesson (its examples preview in the browser), 403 `LESSON_LOCKED`, 404 unknown lesson, 400 for any extra field (e.g. `language`), 429 `RATE_LIMITED`, 502 `EXECUTOR_UNAVAILABLE` |

Runs the code once in the lesson's course language (never one the client picks), for the Learn step's examples. Ungraded: nothing is stored, no XP is paid. `stdout` and `stderr` are cut to 4 KB; a time-out with no error output gets the same time-limit message as submissions. Throttle: 10 per minute per user, like submissions.

### Git terminal (ADR-026)

| Method | Path       | Body                                                              | Response                                                                                                                               |
| ------ | ---------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/git/run` | `{ lessonId: uuid, commands: string (≤ 20 KB), fresh?: boolean }` | 200 `{ transcript: [{ command, output }], cwd }` — 400 `NOT_A_GIT_LESSON`, 403 `LESSON_LOCKED`, 404 unknown lesson, 429 `RATE_LIMITED` |

Replays a git lesson's simulated terminal: the lesson's hidden setup, then `commands` (one per line, at most 200; blank and `#` lines skipped), each with its output. `fresh: true` skips the setup (Learn examples). Nothing real runs and nothing is stored; the simulator is deterministic, so the same commands always give the same output and commit ids. Learner commands can never use the setup-only `@` commands. Throttle: 60 per minute per user (no Piston involved).

A git exercise (`exercise.kind: "git"`) is submitted through `POST /submissions` with the commands as `code`. Results are `kind: "check"` rows, as for web exercises; `stderr` is empty.

### Submissions — S3

| Method | Path                       | Body                                           | Response                                                                                                                                              |
| ------ | -------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/submissions`             | `{ exerciseId: uuid, code: string (≤ 20 KB) }` | 201, see below — 403 `LESSON_LOCKED`, 404 unknown exercise, 400 for any extra field (e.g. test cases), 429 `RATE_LIMITED`, 502 `EXECUTOR_UNAVAILABLE` |
| GET    | `/submissions?exerciseId=` | —                                              | last 10 of the user's submissions for that exercise, newest first: `[{ id, status, testsPassed, totalTests, code, submittedAt }]`                     |

```json
{
  "id": "uuid",
  "status": "passed",
  "testsPassed": 3,
  "totalTests": 3,
  "lessonCompleted": true,
  "xpAwarded": 10,
  "results": [
    {
      "kind": "sample",
      "passed": true,
      "input": "2 3",
      "expected": "5",
      "actual": "5"
    },
    { "kind": "hidden", "passed": true }
  ],
  "stderr": ""
}
```

Hidden test results show only `passed`, never input or expected output. Throttle: 10 per minute per user.

**Web exercises (ADR-024).** When `exercise.kind` is `"web"`, `sampleTests` is empty and `checks` lists the labels of the page's rules, all visible. A submission's `code` is the whole page (HTML with its CSS in `<style>`); it is parsed and checked, never run, so Piston is not involved and `EXECUTOR_UNAVAILABLE` cannot happen. Each result is `{ "kind": "check", "passed": true, "label": "The <h1> says Hello, web!" }`; `status` is `passed` or `failed` (never `error`), and `stderr` holds CSS syntax errors, if any (`CSS error: Unclosed block (line 1 of your <style>)`). XP, streaks, progress and certificates work exactly as for programs.

- `status`: `passed` (every test passed), `error` (some test crashed or ran out of time), otherwise `failed`.
- `expected` and `actual` are the trimmed strings that were compared (ADR-011).
- `stderr` is the first non-empty stderr of a **sample** test, never a hidden one (a traceback can quote the hidden input). If none, and any test ran out of time, it is a fixed time-limit message. Truncated to 4 KB.
- `certificateSlug` is set only on the submission that finished the whole course (FR-15).
- `lessonCompleted` is true whenever every test passed, including a repeat pass of a finished lesson. `xpAwarded` is 10 on the first completion of a lesson and 0 on every later pass (FR-09). Only a first completion moves the streak.
- A 502 saves nothing.

### Gamification — S4

| Method | Path                           | Response                                                                             |
| ------ | ------------------------------ | ------------------------------------------------------------------------------------ |
| GET    | `/leaderboard/weekly?limit=50` | `{ weekStart, entries: [{ rank, userId, username, avatar, xp }], me: { rank, xp } }` |
| GET    | `/leaderboard/rating?limit=50` | `{ entries: [{ rank, userId, username, avatar, elo }], me: { rank, elo } }` (S8)     |

- **Avatars (ADR-046):** `avatar` is an avatar code, ten part ids joined with dots in this order: skin, face, hair, hair colour, top, top colour, glasses, item, extra, background (`s3.dots.fluffy.black.hoodie.violet.none.cat.none.lilac`). It is the one the user made with `PATCH /me { avatar }`, or a default worked out from their id. The same field is in `GET /me`, league members and `duel:matched.opponent`. A code with an unknown part, a missing part or a part in the wrong slot is 400, and so are the old preset ids.

- Rating: only players who have finished a duel are listed; until then `me` is `{ rank: null, elo: 1200 }`. Equal Elo shares a rank. `GET /me` `rating` and `duel:matched` `opponent.elo` use the same numbers.

- Weekly: XP from `xp_events` created since Monday 00:00 IST; `weekStart` is that instant (ISO). `limit` is 1–50 (default 50), else 400.
- Equal XP shares a rank (1, 1, 3); ties are listed by username. `me` is always present: `{ rank: null, xp: 0 }` with no XP this week.
- `GET /me` gives all-time `xp`. `streak.current` shows 0 once more days are missed than the saved freezes cover, even before the next lesson resets it; `freezes` is how many streak freezes are saved (ADR-019).

### Duel replays — Phase 3 (FR-27, ADR-041)

| Method | Path                | Response                                                                                                                                                                               |
| ------ | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/duels/history`    | `[{ id, title, language, opponent, outcome, result, endedAt, myBest, opponentBest, totalTests }]` — the caller's 20 latest finished duels, newest first                                |
| GET    | `/duels/:id/replay` | `{ id, problem: { title, language, description, buggyCode, sampleTests }, opponent, outcome, result, durationMs, totalTests, events: [{ atMs, who, testsPassed, totalTests, code }] }` |

- `outcome` is `won`, `lost` or `draw` from the caller's side; `result` is how it ended (`win`, `draw`, `forfeit`).
- `events` are the graded submissions in time order; `atMs` is measured from the start and capped at `durationMs`. `who` is `me` or `opponent`. `code` is the caller's own code, and always `null` for the opponent (hard rule 2).
- 404 if the caller didn't play the duel (or it doesn't exist); 409 `ILLEGAL_TRANSITION` while it is still running; 400 for a bad id.

### Bot duels — Phase 3 (ADR-039)

| Method | Path                         | Body                     | Response                                                                                                                                                               |
| ------ | ---------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/bot-duels`                 | `{ opponent, language }` | `BotDuel`: `{ id, opponent, problem: { title, language, description, buggyCode, sampleTests }, startedAt, endsAt, totalTests, botSchedule, result, timeMs, attempts }` |
| GET    | `/bot-duels/:id`             | —                        | `BotDuel`; 404 for someone else's                                                                                                                                      |
| POST   | `/bot-duels/:id/submissions` | `{ code }`               | `{ status, testsPassed, totalTests, results, stderr, duel: BotDuel }` — 409 `ILLEGAL_TRANSITION` once the race is over; 10 a minute per user                           |
| POST   | `/bot-duels/:id/forfeit`     | —                        | `BotDuel` with `result: "gave-up"`; 409 once over                                                                                                                      |

- `opponent` is `meera`, `arjun` or `harpreet`; `language` is `python` or `javascript` (ADR-040); anything else is 400. Starting is limited to 10 a minute. The problem is random from that language's duel pool.
- `botSchedule` is the ms after `startedAt` at which the bot passes each test; its last entry is when the bot finishes. `result` is `null`, `won`, `lost` or `gave-up`; `timeMs` is set when won.
- Any read after the bot's finish marks the race `lost`. A full pass received before the bot's finish wins, even if a read marked the race lost while that pass was being graded. No rating or XP changes.

### Leagues — Phase 3 (ADR-038)

| Method | Path               | Response                                                                                                                                                                                                                      |
| ------ | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/leagues/current` | `{ weekStart, endsAt, tier: { level, name }, joined, zones: { up, down }, members: [{ rank, userId, username, avatar, xp, zone }], lastWeek: { tier, rank, size, zone } \| null }` — the caller's group this IST week, ranked |

- `zone` is `up`, `down` or `stay`: where the member would go if the week ended now. `zones` are the counts: up is a quarter of the group rounded up (at most 5, 0 in Diamond); down is the same, but only in groups of 10 or more and never in Bronze.
- `joined` is false until the caller earns XP this week; then `members` is empty and `tier` is the one they will join (from `lastWeek`, else Bronze).
- Members are ranked by XP earned this week, then by who joined the group first. `lastWeek` is the caller's most recent league week before this one, whenever it was.

### AI tutor — S5

| Method | Path               | Body                                 | Response                                                                                                                                 |
| ------ | ------------------ | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/ai/explain`      | `{ submissionId: uuid }`             | `{ explanation, line: number \| null, remainingToday }`                                                                                  |
| POST   | `/ai/hint`         | `{ exerciseId: uuid, code: string }` | `{ hint, remainingToday }`                                                                                                               |
| POST   | `/ai/explain-card` | `{ lessonId: uuid, card: 0–4 }`      | `{ explanation, remainingToday }` — a teaching card explained again (ADR-036); 404 for a bug card or a missing card, 403 `LESSON_LOCKED` |

The server loads the exercise, failing test and stderr itself; the client sends only IDs and current code.

- Both return 200. `remainingToday` counts down from `AI_DAILY_LIMIT` (20) per IST day; the next request after 0 is 429 `DAILY_LIMIT_REACHED`.
- 502 `AI_UNAVAILABLE` when Gemini fails or answers badly; that request is not counted.
- Explain: 404 for an unknown submission or someone else's. Hint: 403 `LESSON_LOCKED`, 404 unknown exercise. Neither is counted.
- `explanation` and `hint` are at most 120 words; `line` is null unless it points at a real line of the submitted code; a hint that contains a code block is replaced by a generic one.

### Certificates — Phase 3 (FR-15)

| Method | Path                  | Auth   | Response                              |
| ------ | --------------------- | ------ | ------------------------------------- |
| GET    | `/certificates`       | Yes    | the user's certificates               |
| GET    | `/certificates/:slug` | Public | `{ username, courseTitle, issuedAt }` |

- Issued automatically by the `POST /submissions` that completes the last lesson of a course; that response carries `certificateSlug` (otherwise `null`). One per user per course. Slugs are 10 random characters from `a–z` and `2–9` without look-alikes; anything else is 404. The web page is `/c/:slug`, public.

### Bug of the day — Phase 3 (FR-28, ADR-035)

| Method | Path                          | Body       | Response                                                                                                                                                                           |
| ------ | ----------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/bug-of-the-day`             | —          | `{ day, problem: { title, description, buggyCode, sampleTests }, me: { openedAt, solvedAt, timeMs, attempts } }` — the first call of the IST day starts the caller's clock         |
| GET    | `/bug-of-the-day/board`       | —          | `{ day, title, solvers, entries: [{ rank, userId, username, timeMs, attempts }], me: { rank, timeMs } \| null, started }` — today's 10 fastest solves; never starts the clock      |
| POST   | `/bug-of-the-day/submissions` | `{ code }` | `{ status, testsPassed, totalTests, results, stderr, solved, xpAwarded, timeMs, rank, solvers }` — 409 `NOT_STARTED` if the caller hasn't opened today's bug; 10 a minute per user |

- Everyone gets the same bug on the same IST day: the Python duel problems in slug order, one per day, wrapping round (`dailyPick`). A play keeps the bug it opened even if the pool changes that day.
- The time is `solved_at − opened_at`, both server times: from the first `GET /bug-of-the-day` of the day to the first passing submission. Later passes change nothing.
- The first solve pays 20 XP (`xp_events` source `daily-bug`, once per play). It counts toward the weekly board and the daily goal, not the streak.
- Graded like a duel submission; hidden tests report only `passed` and never appear in any response.

## Socket.io — duels (S7)

Namespace: `/duels`. Connect with `auth: { token: <supabase access token> }`; the server rejects bad tokens on connect.

### Client → server

| Event          | Payload            | Allowed when                         |
| -------------- | ------------------ | ------------------------------------ |
| `queue:join`   | `{ language? }`    | not in queue or duel                 |
| `queue:leave`  | `{}`               | in queue                             |
| `duel:submit`  | `{ duelId, code }` | duel `in_progress`, user is a player |
| `duel:forfeit` | `{ duelId }`       | duel `in_progress`                   |

### Server → client

| Event           | Payload                                                                                          | Sent to            |
| --------------- | ------------------------------------------------------------------------------------------------ | ------------------ |
| `queue:joined`  | `{ position }`                                                                                   | the player         |
| `duel:matched`  | `{ duelId, opponent: { username, avatar, elo } }`                                                | both players       |
| `duel:start`    | `{ duelId, problem: { title, language, description, buggyCode, sampleTests }, endsAt }`          | room `duel:<id>`   |
| `duel:progress` | `{ userId, testsPassed, totalTests }`                                                            | room               |
| `duel:result`   | `{ testsPassed, totalTests, results }`                                                           | the submitter only |
| `duel:end`      | `{ duelId, result: "win" \| "draw" \| "forfeit", winnerId, ratingChange: { [userId]: number } }` | room               |
| `duel:opponent` | `{ userId, connected }`: a player's last tab closed (`false`) or came back (`true`) (FR-23)      | room               |
| `error`         | `{ code, message }`                                                                              | the socket         |

Rules: the opponent's code is never sent; `endsAt` is an ISO timestamp the client counts down to; duel submissions are throttled to 1 every 3 s per player.

- **Connect:** a missing or bad token fails the handshake with `connect_error`, `err.data = { code: "UNAUTHENTICATED", message }`; a sixth open socket for one user fails with `RATE_LIMITED` (ADR-054). A player mid-duel who reconnects (reload, second tab) gets `duel:matched` and `duel:start` again for that duel.
- **Expired token (ADR-054):** the first event after the connect token's expiry closes the socket (`io server disconnect`); the web app reconnects with a fresh token.
- **Rematches (ADR-054):** a duel between two players who finished a duel together in the last 24 hours is unrated: `ratingChange` is 0 for both.
- **Errors** arrive as `error` events with the REST codes: `VALIDATION_FAILED` (bad payload), `NOT_FOUND` (unknown duel or not a player), `ILLEGAL_TRANSITION` (duel not running, or `queue:join` while in a duel), `RATE_LIMITED` (throttle).
- **Languages (ADR-040):** `queue:join` takes `language`, `python` or `javascript` (no payload means `python`; anything else is `VALIDATION_FAILED`). Only players who picked the same language are paired, and the duel's problem comes from that pool. `queue:joined.position` is the place among players waiting for that language. Queueing again from another tab may switch language and keeps the wait.
- `duel:result` uses the lesson grading (hidden tests report only `passed`); `duel:progress` goes to both players.
- `duel:end` reaches both players exactly once. `ratingChange` is each player's Elo change (S8): K = 32, a draw scores 0.5, a forfeit counts as a loss, and the two changes always add up to 0. A submission graded after `endsAt` or after the end changes nothing.
- At most 20 duels run at once (NFR-07); beyond that, matched pairs wait in the queue.
- **Pairing (FR-18):** two waiting players are paired when their Elo gap is within ±150, widening by 100 for every 15 s the longer-waiting one has waited. The longest wait is served first, and the queue is re-checked every 5 s.
- **Disconnects (FR-23):** when a player's last socket closes mid-duel, the room gets `duel:opponent` with `connected: false`. Back within 30 s, the duel resumes (`connected: true`); otherwise they forfeit: `duel:end` with `result: "forfeit"` and the opponent as winner.
