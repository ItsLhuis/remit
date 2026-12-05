# spike-job-queue — tasks

Each task is one commit whose body contains `Change: spike-job-queue, task <n>`. Tick the box in the
same commit. A ticked box is a claim; `next-step` checks it against `git log`.

Shared ground for every task (read the proposal's Scope and Decisions first):

- Suite: `apps/web/tests/job-queue/`, helpers in `apps/web/tests/job-queue/support/`, shaped like
  `apps/web/tests/better-auth/`. Business transactions run on the integration suite's Drizzle client
  over postgres.js (`apps/web/tests/integration/database.ts`), the driver production uses.
- Throwaway Postgres schemas, created when a file starts and dropped when it ends, never `public`:
  `queue_spike` (spike business rows, outbox, rate-limit counters, stats), `queue_spike_pgboss`
  (pg-boss `schema` option), `queue_spike_bullmq` (BullMQ Postgres backend `schema`). Arm A uses the
  test Redis on 6380 (`REDIS_URL` in `apps/web/vitest.integration.config.ts`) under queue names
  prefixed `remit-spike`, never `remit`.
- Arms: A = BullMQ (installed 6.7.6) on Redis fed by the outbox relay; B = BullMQ 6.7.6 on its
  Postgres backend (`createPostgresBackend`, given a `pg.Pool`) fed by the same relay; C = pg-boss
  12.40.1, enqueued inside the business transaction with
  `boss.send(name, data, { db: fromDrizzle(tx, sql) })`.
- A test that proves an arm lacks a behaviour stays committed as `test.fails` with its gap id in the
  test name, and the gap is registered in `openspec/backlog.md` (owner `job-queues` or
  `command-layer-outbox`) in the same commit. Libraries are never patched.
- Each proof task records its verdict per arm (passed, failed or partial) and the evidence under
  "Verdicts" at the end of this file in its own commit.
- No production file changes: nothing under `apps/web/lib/`, `apps/web/features/`, `apps/worker/`,
  `apps/web/database/`, `apps/web/drizzle/` or `apps/web/app/`.

- [x] 1. Suite foundation: dependencies, schemas, arms and relay
  - Do: add `pg-boss` `12.40.1`, `pg` and `@types/pg` (exact versions) to `apps/web`
    `devDependencies` with `pnpm --filter @remit/web add -D -E`. In `support/`: the schema lifecycle
    (create and drop the three schemas, the `queue_spike` tables as Drizzle `pgSchema` definitions
    created with SQL at start: business rows and an outbox with a time-ordered id, a published
    marker and a claim lease); an arm harness with one interface per arm (start, enqueue inside a
    business transaction, work a queue with a handler and concurrency options, stop) and an
    `QUEUE_SPIKE_ARMS` environment filter defaulting to `A,B,C`; and the outbox relay for arms A and
    B (claims unpublished rows with `FOR UPDATE SKIP LOCKED`, woken by `LISTEN`/`NOTIFY` sent in the
    business transaction with a poll fallback, enqueues with a job id derived from the outbox id,
    marks the row published). One test file `armSmoke.integration.test.ts`: per arm, a job enqueued
    in a committed business transaction reaches its handler once, and after the file the three
    schemas are gone and `public` holds no spike table.
  - Done when: the smoke test passes for all three arms; `pnpm lint` and `pnpm typecheck` pass.
  - Verify:
    `pnpm --filter @remit/web exec vitest run --config vitest.integration.config.ts tests/job-queue`

- [x] 2. Proof 1: transactional enqueue
  - Do: `transactionalEnqueue.integration.test.ts`, scenario code in `support/` so task 6 can rerun
    it. Per arm: 200 business transactions, 100 committing and 100 throwing after the enqueue; a
    transaction held open 2 s while a worker polls; a duplicate enqueue with one deterministic key
    inside one committed transaction. Arms A and B: the relay stopped after the commit and before
    the enqueue, and again after the enqueue and before marking published, then restarted. Both
    backends: a plain BullMQ `Queue.add` inside a transaction that rolls back (C11-2 re-check,
    recorded, expected to survive the rollback).
  - Done when: exactly 100 jobs run and none for a rolled-back transaction; no job starts while its
    transaction is open; the duplicate runs once; each relay crash point ends with exactly one run;
    the C11-2 result recorded; verdicts recorded.
  - Verify:
    `pnpm --filter @remit/web exec vitest run --config vitest.integration.config.ts tests/job-queue/transactionalEnqueue.integration.test.ts`

- [x] 3. Proof 3: group concurrency and fairness invariants
  - Do: `groupFairness.integration.test.ts`, scenario in `support/` parameterised by job counts so
    task 7 reuses it at full size. Two worker instances with separate connection pools; queues
    interactive, scheduled and bulk; bulk handler 50 ms, bulk concurrency 4 per instance, group cap
    2 per entity (pg-boss `groupConcurrency` with `group: { id }` on send; open-source BullMQ has no
    group option, decision 3: no allocator). Integration size: 200 bulk jobs for entity 1, then 20
    for entity 2, one interactive job every 200 ms, one sweep mid-run. Active jobs sampled every 50
    ms across both instances.
  - Done when: per arm, asserted without time thresholds: entity 1 never has more than 2 jobs
    active; every entity 2 job completes while entity 1 still has jobs pending; every interactive
    job and the sweep start while bulk jobs are pending. Verdicts recorded.
  - Verify:
    `pnpm --filter @remit/web exec vitest run --config vitest.integration.config.ts tests/job-queue/groupFairness.integration.test.ts`

- [x] 4. Proof 4, part 1: retries, exhausted handler, ids, retention, metrics
  - Do: `workerBehaviours.integration.test.ts`, scenarios in `support/`. Proposal proof 4 behaviours
    1 to 5, 11 and 12, per arm, with delays scaled down: default five attempts with exponential
    backoff and a per-job override; a per-attempt failure signal that tells the final attempt apart;
    an exhausted handler run exactly once after the final failure and never after a recovered retry;
    a deterministic job id collapsing a re-enqueue while pending (and the id shapes each arm
    refuses, as `apps/web/lib/jobs/jobId.ts` guards); completed retention 24 h at most 1,000 and
    failed 7 days, read back from the arm's configuration; an unhandled job name failing; per-state
    queue counts and scheduled-job stats (completed, failed, last success) read from a process
    running no worker, kept in Postgres for B and C.
  - Done when: each behaviour passes per arm through the documented API, or is a `test.fails` with
    its gap, or is reproduced only through a documented workaround that the verdict names (A31).
    Verdicts recorded.
  - Verify:
    `pnpm --filter @remit/web exec vitest run --config vitest.integration.config.ts tests/job-queue/workerBehaviours.integration.test.ts`

- [x] 5. Proof 4, part 2: schedules, two instances, crash and shutdown
  - Do: `workerLifecycle.integration.test.ts`, scenarios in `support/`. Proposal proof 4 behaviours
    6 to 10, per arm: the six patterns of `apps/web/lib/jobs/schedules.ts` (six fields, seconds 0,
    UTC) registered and their next occurrences compared with `cron-parser`, translated to five
    fields where pg-boss takes five only (A30); one live schedule fires within 60 s of its
    occurrence; registration idempotent across a restart and a schedule no longer in code removed;
    one run per occurrence with two worker instances; a worker child process killed with SIGKILL
    mid-job and the job redelivered to the other instance within the arm's declared lock or expiry
    (at most 5 minutes); graceful shutdown waiting for the in-flight job.
  - Done when: as task 4. Verdicts recorded.
  - Verify:
    `pnpm --filter @remit/web exec vitest run --config vitest.integration.config.ts tests/job-queue/workerLifecycle.integration.test.ts`

- [x] 6. Proof 5: an instance with no Redis
  - Do: `redisFree.integration.test.ts` reruns the proof 1, 3 and 4 scenarios for arms B and C with
    a guard that makes any Redis client construction or connection fail. `vi.mock` does not reach
    imports inside `bullmq`, which Vitest externalises, so the guard patches the `ioredis` module
    instance `bullmq` resolves (`createRequire` from the `bullmq` package) or refuses sockets to the
    Redis ports; a control test proves the guard trips. A Postgres fixed-window limiter in
    `support/` implementing `RateLimitAdapter` (`apps/web/lib/rateLimit/types.ts`), and Better
    Auth's `customStorage` through `toBetterAuthRateLimitStorage`
    (`apps/web/lib/rateLimit/betterAuthStorage.ts`) over it. Two child processes send 1,000
    concurrent attempts on one key with a limit of 10. Scheduled-job stats kept in Postgres. The
    Postgres connections an idle and a busy worker hold per arm, recorded.
  - Done when: nothing constructs a Redis client; each arm's results match its results in tasks 2 to
    5 (A28); exactly 10 attempts admitted per window through the limiter and through the Better Auth
    adapter (A29); connection counts recorded. Verdicts recorded.
  - Verify:
    `pnpm --filter @remit/web exec vitest run --config vitest.integration.config.ts tests/job-queue/redisFree.integration.test.ts`

- [x] 7. Proof 2 and the timing samples: the queue-spike command
  - Do: `apps/web/vitest.queue-spike.config.ts` extending the integration configuration with
    `include: ["tests/job-queue/**/*.load.ts"]` (a suffix neither `pnpm test` nor
    `pnpm test:integration` collects), and the script `test:queue-spike` in `apps/web/package.json`.
    `relayLag.load.ts`: per arm, 100 business commits a second for 120 s with one event each, then
    one transaction carrying 2,000 events; arm C measured both direct and through the relay.
    `timing.load.ts`: proof 3 at full size (2,000 bulk jobs for entity 1, 20 for entity 2) with its
    time thresholds, and the limiter's check latency at 500 checks a second. Record host (CPU,
    memory, OS, Docker, Postgres and Redis images) and versions.
  - Done when: the command prints p50, p95 and p99 per arm for commit-to-enqueued and
    commit-to-handler-start, burst drain time, loss and duplicate counts, added commit latency, the
    proof 3 timings and the limiter latency; each threshold judged pass or fail. Verdicts and
    numbers recorded.
  - Verify: `pnpm --filter @remit/web test:queue-spike`

- [x] 8. Verdict and recommendation
  - Do: under "Verdicts", a summary table of proof by arm, the recommendation for the queue and for
    Redis judged by decision 5 (A31: misses listed for the owner, not automatic), and what Redis is
    still for. Remove GAP-30 from `openspec/backlog.md` with that sentence recorded here. Confirm
    every failed or partial proof has its gap. Nothing is deleted yet: the losing arms leave the
    suite at close, once the owner decides (decision 4).
  - Done when: the summary, recommendation and GAP-30 closure are committed;
    `pnpm exec vitest run tests/docs` passes.
  - Verify: `pnpm exec vitest run tests/docs`

- [x] 9. Reduce the suite to a pg-boss guard (A36)
  - Do: remove arms A and B from `apps/web/tests/job-queue/`: `support/bullmqArm.ts`, the arm
    selection (`QUEUE_SPIKE_ARMS`), the BullMQ-only scenarios (relay crash points, the C11-2 record)
    and every A or B expectation, `KNOWN_GAPS` entry and `test.fails` (GAP-115 leaves the suite with
    them). The outbox relay stays only while a pg-boss measurement uses it (proof 2's relay path).
    The Redis guard's control test refuses a raw `ioredis` client instead of an arm A instance.
    `pnpm test:integration` keeps only the fast pg-boss correctness proofs: proof 1, proof 3 at
    integration size, proof 4 part 1 and graceful shutdown. Schedules, schedule registration, one
    run per occurrence, crash redelivery, the Redis-free reruns, fairness at full size, relay lag
    and limiter latency run only from the explicit command, renamed from `test:queue-spike` to
    `test:job-queue` with `apps/web/vitest.job-queue.config.ts`, collecting a suffix neither
    `pnpm test` nor `pnpm test:integration` collects. The limiter latency judges the hot key against
    the 5 ms threshold as a `test.fails` under GAP-126 (A35); the 100-key reading stays recorded.
    `pg-boss`, `pg` and `@types/pg` stay pinned `devDependencies`; `bullmq` and `ioredis` stay
    production dependencies. One paragraph in `docs/architecture/ARCHITECTURE.md` names the guard
    suite, its two commands and the versions it guards, as it does for
    `apps/web/tests/better-auth/`.
  - Done when: no file under `apps/web/tests/job-queue/` imports `bullmq`; the integration run of
    the folder and the explicit command both pass; the time the folder adds to
    `pnpm test:integration` is recorded under a `### Suite reduction (A36)` verdict.
  - Verify:
    `pnpm --filter @remit/web exec vitest run --config vitest.integration.config.ts tests/job-queue`
    and `pnpm --filter @remit/web test:job-queue`

## Verdicts

### Proof 1: transactional enqueue

Run on 2026-12-03 with BullMQ 6.7.6 and pg-boss 12.40.1, against the test stack's PostgreSQL 18.7
(5433) and Redis 8.10.3 (6380). Suite:
`apps/web/tests/job-queue/transactionalEnqueue.integration.test.ts`, scenarios in
`support/proofs/transactionalEnqueue.ts`.

| Criterion                                           | A      | B      | C      |
| --------------------------------------------------- | ------ | ------ | ------ |
| 200 transactions: exactly the 100 committed run     | passed | passed | passed |
| No job starts while its transaction is held open    | passed | passed | passed |
| Duplicate with one key in one transaction runs once | passed | passed | passed |
| Relay stopped after claim, before enqueue           | passed | passed | n/a    |
| Relay stopped after enqueue, before mark            | passed | passed | n/a    |
| **Verdict**                                         | passed | passed | passed |

Evidence:

- Commit or roll back: per arm, 100 committed and 100 rolled-back transactions (one in two throws
  after its enqueue, five in flight at a time); 100 business rows persisted; the handler ran 100
  times, once for each committed row and never for a rolled-back one; the back end held exactly 100
  jobs, all completed; no outbox row left unpublished (A and B: 100 published rows).
- Held open 2 s with the worker already running: 0 runs while open, 1 after commit, the handler
  starting 51 ms (A), 33 ms (B) and 4 ms (C) after the commit returned.
- Duplicate key: one run and one job in the back end (1 completed of 1). Mechanisms:
  - A and B: the key is hashed to a name-based UUID (`toKeyedJobId`, version 8 over SHA-256) stored
    in the outbox row's `job_id`; the relay publishes both rows (2 published) with that BullMQ job
    id, and BullMQ ignores an add whose id already exists in the queue, whatever its state. The
    collapse lasts only as long as the first job is kept: once `removeOnComplete` or `removeOnFail`
    removes it (production keeps completed jobs 24 h, at most 1,000, in
    `apps/web/lib/jobs/queue.ts`), the same id enqueues again.
  - C: the same UUID as the `send` option `id`. pg-boss's job primary key is `(name, id)` and a send
    inserts with `ON CONFLICT DO NOTHING`, so the second send returns `null` and collapses for as
    long as the first row exists in any state, until retention deletes it (read from
    `pg-boss/dist/plans.js`; measured here inside one transaction only). `singletonKey` was not
    used: on a `standard` queue it collapses nothing without `singletonSeconds` or a `short`,
    `singleton`, `stately` or `exclusive` policy, each of which collapses only within the states it
    names.
- Relay crash, A and B, each point ending with 1 run, 1 job (1 completed) and the row published
  once:
  - after claim, before enqueue: the row was claimed with a 2 s lease and never enqueued; 0 runs
    before the restart; the restarted relay reclaimed it once the lease ran out (about 2.2 s).
  - after enqueue, before mark: the row's job ran once before the restart; the restarted relay
    reclaimed and re-published it, BullMQ collapsed the add on the job id, and the relay marked it
    published.
- C11-2 re-check (recorded, not a pass condition): a plain BullMQ `Queue.add` inside a business
  transaction that then throws survives the rollback on both backends of BullMQ 6.7.6. The business
  row is gone, the queue holds 1 job, and the worker runs it once, on Redis (A) and on the Postgres
  backend (B) alike: the add goes over BullMQ's own connection, never the business transaction's.
- Each assertion was seen failing for the right reason with the arms mutated: pg-boss `send` without
  `db` ran 200 jobs (100 for rolled-back rows) and ran the held-open job during the hold; job ids
  without the key ran the duplicate twice on every arm; a fresh job id per publish ran the
  after-enqueue crash twice on A and B.

### Proof 3: group concurrency and fairness (invariants)

Run on 2026-12-04 with BullMQ 6.7.6 and pg-boss 12.40.1, against the test stack's PostgreSQL 18.7
(5433) and Redis 8.10.3 (6380). Suite: `apps/web/tests/job-queue/groupFairness.integration.test.ts`,
scenario in `support/proofs/groupFairness.ts`, parameterised by entity 1 and entity 2 job counts,
handler duration and interactive interval. Integration size: 200 bulk jobs for entity 1, then 20 for
entity 2, 50 ms handlers, one interactive job every 200 ms. Asserted without time thresholds; two
full runs gave the same verdicts.

| Criterion                                                    | A       | B       | C      |
| ------------------------------------------------------------ | ------- | ------- | ------ |
| Entity 1 never has more than 2 jobs running                  | failed  | failed  | passed |
| Every entity 2 job completes while entity 1 has jobs pending | failed  | failed  | passed |
| Every interactive job starts while entity 1 has jobs pending | passed  | passed  | passed |
| The sweep starts while entity 1 has jobs pending             | passed  | passed  | passed |
| **Verdict**                                                  | partial | partial | passed |

A and B are partial (decision 3): queue-level isolation is all open-source BullMQ offers, and it
holds; the group cap and the interleaving of a second entity's jobs inside one queue do not. Both
failures stay committed as `test.fails` under GAP-115.

Evidence:

- Setup: two arm instances with their own connections stand for two worker processes, each working
  the three queues: bulk at concurrency 4 with a group cap of 2 (pg-boss `groupConcurrency`, counted
  in the database across instances; jobs sent with `group: { id }`), interactive and scheduled at
  concurrency 1 each. Bulk jobs are enqueued 20 to a business transaction, with the entity as the
  group id (on A and B carried in the outbox row's `group_id` and not passed on, since open-source
  BullMQ's add takes no group). On A and B only the first instance runs the relay. Interactive jobs
  are enqueued, one business transaction each, until the sweep, which is enqueued on the scheduled
  queue once entity 1 has half its jobs or fewer pending. Handlers count running jobs per instance,
  entity and queue; a sampler reads them every 50 ms.
- Entity 1's concurrency: A and B ran 8 of entity 1's jobs at once (4 per instance, every bulk
  slot), in the samples and in the exact count kept at each handler start. C ran at most 2, sampled
  and exact. pg-boss enforces the cap after claiming: two fetches that race past it give the excess
  job back before any handler runs, so the handler-level count never exceeded 2.
- Entity 2: on A and B every entity 2 job started and finished with 0 of entity 1's jobs pending;
  the queue runs in order and entity 2's jobs waited behind entity 1's whole backlog (enqueued about
  0.35 s into the run, the last finished at 1.7 to 1.8 s). On C all 20 completed with 160 to 184 of
  entity 1's 200 jobs still pending, the last by 3.9 to 4.7 s.
- Interactive jobs: A ran 4 per run, starting 9 to 63 ms after enqueue with 104 to 152 of entity 1's
  jobs pending; B ran 3, 13 to 111 ms, 115 to 136 pending; C ran 85 to 94, 7 to 17 ms, 74 to 184
  pending.
- The sweep: A enqueued it at about 0.91 s and started it 57 to 59 ms later with 88 of entity 1's
  jobs pending; B at about 0.76 s, 40 to 41 ms later, 91 pending; C at 17 to 19 s, 7 to 8 ms later,
  99 pending.
- Run duration, first enqueue to last job run: A 1.8 s, B 1.7 s, C 38 to 40 s. Every job ran exactly
  once and every queue's back-end count matched what was committed (bulk 220 of 220).
- pg-boss polling: a worker that finishes a job waits its polling interval before fetching again
  unless a NOTIFY wakes it, and only a send notifies; with NOTIFY on that interval defaults to 30 s
  (`notifyPollingIntervalSeconds`), so a queued backlog, or a group slot a finished job frees, waits
  up to 30 s. With the defaults the run had not reached half of entity 1's backlog after 180 s. Arm
  C therefore sets `pollingIntervalSeconds` and `notifyPollingIntervalSeconds` to 0.5 s, the
  shortest pg-boss accepts, which bounds entity 1 at the cap to about 5 to 7 jobs a second here. The
  timings of task 7 run with that setting.
- Each assertion was seen failing for the right reason with the arms mutated: C without
  `groupConcurrency` ran 8 of entity 1's jobs at once and finished entity 2 with 0 of entity 1's
  pending; A with interactive jobs and the sweep sent to the bulk queue started them with 0 of
  entity 1's pending. The same mutation on C still passed the interactive and sweep invariants: jobs
  with no group are not capped, so the 6 bulk slots entity 1 cannot take serve them.

### Proof 4, part 1: retries, exhausted handler, ids, retention, metrics

Run on 2026-12-04 with BullMQ 6.7.6 and pg-boss 12.40.1, against the test stack's PostgreSQL 18.7
(5433) and Redis 8.10.3 (6380). Suite:
`apps/web/tests/job-queue/workerBehaviours.integration.test.ts`, scenarios in
`support/proofs/workerBehaviours.ts`, about 65 s for the three arms. Production's backoff base of 5
s is scaled to 100 ms on A and B and to 1 s on C (pg-boss takes `retryDelay` in whole seconds);
retention keeps production's values, since it is read back rather than waited out.

| Behaviour                                                             | A      | B      | C          |
| --------------------------------------------------------------------- | ------ | ------ | ---------- |
| 1. Five attempts with exponential backoff, and a per-job override     | passed | passed | passed     |
| 2. A failure signal on every attempt that tells the final one apart   | passed | passed | workaround |
| 3. Exhausted handler once after the final failure, never after a save | passed | passed | passed     |
| 4. A deterministic id collapses a re-enqueue while the job is pending | passed | passed | passed     |
| 5. Completed jobs kept 24 h and failed jobs 7 days, read back         | passed | passed | workaround |
| 5. Completed jobs capped at 1,000, stored and enforced                | passed | passed | GAP-116    |
| 11. A job name with no handler fails rather than completing           | passed | passed | passed     |
| 12. Per-state counts and scheduled-job stats from a non-worker        | passed | passed | passed     |
| 12. Those counts follow a drained queue within 5 s                    | passed | passed | workaround |
| **Verdict**                                                           | passed | passed | partial    |

C is partial: one behaviour fails (GAP-116, a `test.fails`) and three are reproduced only through a
documented workaround, listed here for the owner under decision 5 (A31) rather than counted as
failures.

Workarounds on C, for the owner:

- Behaviour 2: pg-boss has no event for a failed attempt. The worker catches the handler's error on
  its way out and reads `retryCount` and `retryLimit` from jobs fetched with `includeMetadata`. An
  attempt failed by expiry or by a dead worker never returns to the handler and is not signalled.
- Behaviour 5, failed jobs: one `deleteAfterSeconds` applies to every finished job, completed or
  failed. Completed jobs are kept 24 h on the queue, and a failed job is kept 7 days only as the
  copy its final failure makes in the queue's dead letter queue, whose own `deleteAfterSeconds` and
  `retentionSeconds` are 7 days. The failed job itself goes after 24 h.
- Behaviour 12, freshness: `getQueueStats(name, { force: true })` serves the counts the monitor
  cached and reuses any under a minute old. With the defaults (`monitorIntervalSeconds` and
  `superviseIntervalSeconds` at 60 s) a count read after the queue drained stayed 58,995 ms behind;
  with both at 1 s on the reading instance it caught up in 871 ms. Each refresh runs a count over
  the job table. The 5 s bound is the spike's, chosen to tell a live count from a cached one.

Evidence:

- Retries (behaviour 1): the job that always fails ran 5 attempts under one job id on every arm.
  Gaps between attempt starts, against the floors `base * 2^(n-1)`:
  - A: 158, 301, 502 and 804 ms (floors 100, 200, 400, 800); B: 117, 213, 418 and 807 ms.
  - C: 1,521, 2,524, 7,135 and 8,674 ms (floors 1, 2, 4, 8 s). pg-boss waits
    `retryDelay * 2^(n-1) * (1 + random())`, so each gap lands between its floor and twice it, plus
    up to the 0.5 s polling interval.
  - The per-job override (3 attempts from twice the base) ran 3 attempts: A 253 and 502 ms, B 217
    and 418 ms, C 3,031 and 7,633 ms. A and B take it as the add's `attempts` and `backoff`, carried
    in the outbox row; C as `retryLimit` (2: it counts retries, not attempts), `retryDelay` and
    `retryBackoff` on the send, over the settings the queue was created with.
- The final attempt (behaviour 2): A and B use the worker's `failed` event, which fires for every
  attempt, and production's `isFinalJobAttempt(attemptsMade, opts.attempts)`; B's Postgres backend
  fires it with the same `attemptsMade`. Signals, final marked T: `FFFFT` for the default job, `FFT`
  for the override, `F` for the job that recovers, on all three arms. On C `retryCount` is 0 on the
  first attempt and goes up by one per claim; the final attempt is `retryCount >= retryLimit`.
- The exhausted handler (behaviour 3): ran once, with the failed job's id, for the default and the
  override job, and never for the job that failed once and then completed, two seconds of grace
  included. A and B run it from the `failed` event of the final attempt, as `lib/jobs/worker.ts`
  does. C runs it as a worker on the queue's dead letter queue (`deadLetter`, `retryLimit` 0), with
  the original id from the copy's `sourceId`. This is counted as passed rather than as a workaround:
  the dead letter queue is pg-boss's own mechanism for a job that has used its retries, it is
  written in the same statement that fails the job, and it reaches the handler however the job
  failed. It runs as a job of its own, on any instance, after the failure is stored, and needs a
  second queue per queue.
- Ids (behaviour 4): with no worker running, a second enqueue with the same key in a transaction of
  its own left 1 job in the back end, which ran once. On A and B both outbox rows were published and
  BullMQ ignored the second add; on C the second send collapsed on the `(name, id)` primary key. The
  key is a name-based UUID (`toKeyedJobId`) on every arm. Id shapes, added straight to each back
  end:
  - A and B refuse `invoice:42` ("Custom Id cannot contain :") and `4242` ("Custom Id cannot be
    integers"). They accept `invoice:42:2026` (BullMQ's three-part exemption), `invoice-42`, and an
    empty id, which is stored under BullMQ's counter (`2` on A, `1` on B) and so collapses nothing.
    B applies the same rules: they live in BullMQ's `Job` class, shared by both backends.
    `apps/web/lib/jobs/jobId.ts` rejects the colon, the all-digit and the empty id, the three-part
    exemption included.
  - C refuses every id that is not a UUID, all five shapes above ("invalid input syntax for type
    uuid"). Production's readable ids would have to become name-based UUIDs.
- Retention (behaviour 5): read back from the stored jobs.
  - A and B: `removeOnComplete` with age 86,400 and count 1,000, `removeOnFail` with age 604,800. A
    queue capped at 2 that ran 4 jobs kept 2 on both, so B's Postgres backend enforces the count.
  - C: `deleteAfterSeconds` 86,400 on the completed and on the failed job, 604,800 on the dead
    letter copy, which is kept 604,800 s unworked too. There is no count option, and the queue
    capped at 2 kept all 4 (GAP-116).
  - The count cap is registered as a gap rather than called equivalent: production bounds its
    completed jobs whatever the volume, and pg-boss bounds them by age alone, so its table holds
    every job completed in the window. Whether the age bound suffices in Postgres is `job-queues`'
    call.
  - pg-boss also deletes a job still waiting or due to retry once `retentionSeconds` (14 days by
    default) has passed, which a BullMQ queue never does.
- Unhandled names (behaviour 11): one queue dispatching by job name, as `processJob` does; `known`
  completed, `unknown` (one attempt) failed for good with `No handler registered for job "unknown"`
  and never completed. A and B carry the name as the BullMQ job name; C carries it in the payload,
  since a pg-boss job's name is its queue, which queues per workload class need anyway. With a queue
  per job name instead, a job on a queue no worker serves was still `created` after 3 s and never
  failed, and a send to a queue never created was refused: there the production check would become a
  startup comparison of created queues with registered handlers.
- Metrics (behaviour 12): a second arm instance that never works read the queue once it held 2
  completed jobs, 1 failed, 1 waiting out a 60 s retry, 1 running and 3 waiting behind it.
  - Counts: every arm read 3 waiting, 1 active, 1 delayed and 1 failed. A and B from `getJobCounts`
    (`prioritized` and `waiting-children` 0); C from `getQueueStats` (`readyCount` 3, `activeCount`
    1, `deferredCount` 1, `failedCount` 1). After the queue drained, A and B read the new counts 2
    ms later.
  - Scheduled-job stats: 2 completed, 1 failed and a last success inside the run on every arm,
    written by the worker on completion and on the final failure. A keeps them in a Redis hash as
    `lib/jobs/stats.ts` does; B and C in a table `queue_spike.scheduled_job_stats`, one upsert per
    outcome. Neither back end's own tables carry lifetime counts: finished jobs are deleted by
    retention, and pg-boss's `completedDelta` and `failedDelta` cover one monitor pass and are kept
    only with `persistQueueStats`.
- Each assertion was seen failing for the right reason with the arms mutated:
  - A: the per-job override ignored (5 attempts instead of 3), the count cap dropped
    (`completedCount` null), `removeOnFail` at 24 h, ids probed with a suffix (`4242x` accepted),
    `delayed` counted from `waiting`, the key dropped (2 jobs pending), a fixed backoff (retry 2 at
    101 ms against a 200 ms floor), the exhausted handler run on every attempt, the attempt number
    off by one, and an unhandled name swallowed (`unknown` completed).
  - C: the dead letter copy kept 24 h, `attempts` off by one, the exhausted handler given the copy's
    own id, and the reader on the default stats interval (58,990 ms behind).
  - B: the Postgres stats store not counting failures.

### Proof 4, part 2: schedules, two instances, crash and shutdown

Run on 2026-12-05 with BullMQ 6.7.6 and pg-boss 12.40.1, against the test stack's PostgreSQL 18.7
(5433) and Redis 8.10.3 (6380). Suite:
`apps/web/tests/job-queue/workerLifecycle.integration.test.ts`, scenarios in
`support/proofs/workerLifecycle.ts`, the crash worker in `support/crashWorker.ts`. The three arms
run at once, each its four scenarios in turn; the file takes about 200 s, most of it the live
schedule waiting out real minutes. Two full runs gave the same verdicts.

| Behaviour                                                                         | A      | B      | C      |
| --------------------------------------------------------------------------------- | ------ | ------ | ------ |
| 6. The six production schedules stored in UTC, next occurrences match cron-parser | passed | passed | passed |
| 6. A schedule's job starts within 60 s of its occurrence                          | passed | passed | passed |
| 7. Registration idempotent across restarts, a schedule no longer in code removed  | passed | passed | passed |
| 8. One run per occurrence with two worker instances                               | passed | passed | passed |
| 9. A job held by a worker killed with SIGKILL redelivered within the lease        | passed | passed | passed |
| 10. Graceful shutdown waits for the in-flight job                                 | passed | passed | passed |
| **Verdict**                                                                       | passed | passed | passed |

No gap and no workaround: each behaviour goes through the arm's documented API. On C, two settings
production would have to add are listed under behaviour 9: a `heartbeatSeconds` on every queue and a
`monitorIntervalSeconds` small enough to bound redelivery.

Evidence:

- Registration (behaviours 6 and 7): the six patterns of `apps/web/lib/jobs/schedules.ts` go on one
  queue, keyed by job name, and each sends its key as the job's name.
  - A and B: `upsertJobScheduler(key, { pattern, tz: "UTC" }, { name: key })`, as production does.
    B's Postgres backend keeps schedulers in a `scheduler` table of its own schema.
  - C: `schedule(queue, pattern, { jobName: key }, { tz: "UTC", key })`. A pg-boss schedule is keyed
    by `(queue, key)`.
  - pg-boss 12.40.1 takes the six-field patterns as they are, so A30's translation to five fields
    was not needed. The stored `cron` is the production pattern verbatim. A seconds field of 0 keeps
    the pattern on the cron pass, which sends at most one job a minute. `precision: 'second'` is
    opt-in, and it changes only an expression whose seconds field is not 0 (`isSecondCron` in
    `pg-boss/dist/timekeeper.js`).
- Patterns (behaviour 6): read back on every arm verbatim, with timezone `UTC`. The library's own
  next 5 occurrences of each matched `cron-parser` evaluated in UTC from the moment the last boot
  began registering.
  - A and B read the stored `next` and walk it with BullMQ's exported `getNextMillis`, the strategy
    the scheduler calls itself. C reads `previewSchedule(cron, { tz, from, count: 5 })`.
  - First occurrences, registered at 10:17:47 UTC: `storage.deletion.sweep` 10:45:00 (then hourly),
    `backup.run.sweep` 01:00:00 the next day, `recurring.schedule.sweep` 02:00:00,
    `invoice.overdue.sweep` 02:15:00, `retention.purge.sweep` 02:30:00, `invoice.reminder.sweep`
    08:00:00.
  - The reference is cron-parser 5.10.4, the copy BullMQ resolves. It is loaded with `createRequire`
    from BullMQ's package, since `apps/web` cannot resolve `cron-parser` and no dependency was
    added; pg-boss bundles 5.10.7. On A and B the reference is the parser BullMQ itself uses, so
    there the comparison proves the stored pattern and zone rather than a second implementation.
- Idempotent registration (behaviour 7): three boots, each a fresh arm instance that registers and
  stops, as three worker starts would.
  - The first boot still has a retired seventh schedule in code; the next two do not. Each boot
    upserts every schedule and then removes any the queue holds that the code does not name, as
    `removeUnknownJobSchedulers` does. A and B list with `getJobSchedulers` and remove with
    `removeJobScheduler`; C lists with `getSchedules(queue)` and removes with
    `unschedule(queue, key)`.
  - Keys after each boot: 7, 6, 6, with no key twice and the retired one gone from the second boot.
  - Pending jobs after each boot: 7, 6 and 6 on A and B (one delayed job per scheduler; removing a
    scheduler removes its job; re-registering replaces the job rather than adding one); 0 on C,
    where a job exists only once a cron pass sends it.
- Live schedule (behaviour 6) and two instances (behaviour 8): pattern `0 * * * * *`, the shortest
  six-field pattern with the seconds at 0. Two arm instances stand for two worker processes; each
  registers on boot and works the queue at concurrency 1. The two occurrences after both had
  registered (10:19 and 10:20 UTC) were awaited, then 62 s more, pg-boss's 60 s due window plus a
  poll.
  - Delay from occurrence to handler start: A 20 and 84 ms, B 41 and 30 ms, C 18,702 and 18,713 ms.
    C runs its cron pass every `cronMonitorIntervalSeconds`, kept at the default 30 s.
  - Runs per occurrence: exactly one on every arm. A ran both, and the 10:21 occurrence in the tail,
    on the second instance; B split them across both; C ran both on the second. BullMQ's upsert by
    the second instance replaces the scheduler's one delayed job, whose id is
    `repeat:<scheduler>:<millis>`. pg-boss claims each pass across instances and moves a schedule's
    `sent_on` cursor with a compare-and-set, so a second instance's pass sends nothing for an
    occurrence already sent.
  - BullMQ records the occurrence on the job (`opts.prevMillis`). A pg-boss job does not: its
    `singletonOn` is null and it carries only the schedule's data. The spike attributes a pg-boss
    job to the latest occurrence at or before its `createdOn`, which is unambiguous because the pass
    sends an occurrence only within 60 s of it and this pattern's occurrences are a minute apart. A
    handler that needs to know which occurrence it runs for gets it on BullMQ and not on pg-boss.
- Crash (behaviour 9): the worker holding the job is a child process, spawned as
  `node --import tsx support/crashWorker.ts <arm> <queue> <lease>`. tsx resolves the `@/` alias from
  `apps/web/tsconfig.json`. The `tsx` command was not used, because it puts a second process between
  the parent and the worker.
  - Sequence: the child takes the job and reports it on stdout, the parent instance starts its own
    worker on the queue, and the parent kills the child with `SIGKILL` (TerminateProcess on this
    Windows host). The child's exit reported code `null` and signal `SIGKILL`, and
    `process.kill(pid, 0)` then found no process.
  - Declared leases, test-sized: A and B `lockDuration` 5 s and `stalledInterval` 5 s (BullMQ's
    defaults, which production runs on, are 30 s each). C `heartbeatSeconds` 10 (the minimum pg-boss
    accepts) on the queue, `monitorIntervalSeconds` and `superviseIntervalSeconds` 2 s, and the
    queue's `retryDelay` 1 s with backoff.
  - Bounds, in `redeliveryBoundMs`, each asserted with a 2 s allowance for the round trips, a
    worker's fetch and pg-boss's 0.5 s polling:
    - A and B: lease + 2 × check interval = 15 s. The lock lapses at most a lease after the kill.
      BullMQ's stalled checker runs once per interval across the queue (its `stalled-check` key) and
      takes two passes: one marks the active job and the next moves it to waiting once the lock is
      gone (`moveStalledJobsToWait-9.lua`). With production's defaults this is 90 s.
    - C: heartbeat + check interval + 2 × retry delay = 14 s. The heartbeat lapses, the next monitor
      step fails the attempt into a retry, and the retry waits its jittered backoff.
  - Measured kill-to-redelivery: A 10,013 ms, B 10,016 ms, C 13,281 ms. On every arm the survivor
    ran the held job's id exactly once and the job completed (1 of 1).
  - pg-boss fails a job whose heartbeat lapsed in the monitor step of a supervise pass. That step
    runs only on queues whose monitor claim is due, every `monitorIntervalSeconds` (60 s by
    default). With `superviseIntervalSeconds` at 2 s and the monitor left at its default,
    kill-to-redelivery was 62,298 ms. Without `heartbeatSeconds` a dead worker's job waits for
    `expireInSeconds`, 15 minutes by default. Production on pg-boss would set both.
  - Redelivery costs C one retry (`retryCount` + 1, within the queue's `retryLimit`). On A and B it
    counts as a stall: `maxStalledCount` is 1 by default, so a second stall fails the job, except a
    scheduler's job, which the stalled script never fails for it.
- Graceful shutdown (behaviour 10): one instance works the queue with a 2 s handler. A second
  instance that owns the queue reads it after the stop, then works it for 2 s.
  - `stop` was called 217 ms (A), 236 ms (B) and 259 ms (C) into the handler. The handler finished
    at 2,007, 2,006 and 2,000 ms, and `stop` resolved at 2,052, 2,016 and 2,031 ms.
  - On every arm: one completion signal, no failed attempt, the job completed (1 of 1), and no
    second run while the other instance worked the queue. A and B stop through BullMQ's
    `Worker.close()`; C through `stop({ graceful: true })`, which waits up to its `timeout`, 30 s by
    default.
- Each assertion was seen failing for the right reason with the arms mutated in one run, which
  failed 15 of 24 tests, as predicted:
  - Schedules registered in `America/New_York` failed the pattern test on all three arms.
  - The reconcile's removal disabled kept the retired schedule on all three.
  - A second instance registering a copy of the live schedule under another key ran each occurrence
    twice on all three.
  - The child worker given a 30 s `lockDuration` took 30,053 ms (A) and 30,057 ms (B) against 17 s.
    C was seen failing with the monitor interval at its default (62,298 ms against 16 s, above).
  - A forced close (`close(true)`) or `stop({ graceful: false })` resolved 214 ms (A), 238 ms (B)
    and 293 ms (C) after the handler started, before it finished.
  - The live-fire limit lowered to 5 s failed C at 17,996 ms and passed A and B. No mutation was
    found that makes A or B miss the 60 s limit itself.

### Proof 5: an instance with no Redis

Run on 2026-12-05 with BullMQ 6.7.6, pg-boss 12.40.1 and Better Auth 1.7.25, against the test
stack's PostgreSQL 18.7 (5433), on Node 26.13.1. Suite:
`apps/web/tests/job-queue/redisFree.integration.test.ts`, the guard in `support/redisGuard.ts`, the
limiter in `support/postgresRateLimit.ts`, the support processes in `support/rateLimitWorker.ts` and
`support/connectionWorker.ts`, and the measurements in `support/proofs/redisFree.ts`. The file takes
about 4.5 minutes: arms B and C run at once, each its scenarios in turn, with the rate-limit runs
beside them. Three full runs gave the same proof verdicts; the last, on the final code, ran inside a
run of the whole folder (6 files, 154 passed and 8 failed as expected, 551 s).

| Criterion                                                        | B      | C      |
| ---------------------------------------------------------------- | ------ | ------ |
| Nothing constructs a Redis client or opens a socket to Redis     | passed | passed |
| Proof 1 verdicts match the runs with Redis                       | passed | passed |
| Proof 3 verdicts match (B partial under GAP-115, as before)      | passed | passed |
| Proof 4 verdicts match (C partial under GAP-116 and workarounds) | passed | passed |
| Scheduled-job stats kept and read in Postgres                    | passed | passed |
| **Verdict**                                                      | passed | passed |

| Instance-wide criterion                                                  | Result   |
| ------------------------------------------------------------------------ | -------- |
| Postgres limiter: exactly 10 of 1,000 concurrent attempts, two processes | passed   |
| Better Auth `customStorage` over the limiter: exactly 10 of 1,000        | passed   |
| A second window admits 10 again, through both                            | passed   |
| Postgres connections an idle and a busy worker hold, per arm             | recorded |

Both arms pass proof 5 (A28). No new failure appeared, so no gap was added.

Evidence:

- The guard is installed when the file loads, before any arm exists, and stays until the file ends.
  `vi.mock` cannot reach the `ioredis` BullMQ imports, which Vitest leaves to Node, so the guard
  patches the module instance itself:
  - `Redis.prototype.parseOptions`, the first call ioredis's constructor makes, throws, so
    construction fails, lazy clients included. `Cluster.prototype.connect` throws too, though a
    cluster's node clients go through the same constructor.
  - Every copy the suite can resolve is patched: from `apps/web` and from BullMQ's package. Both
    resolve to one file, `ioredis@6.0.0_supports-color@7.2.0/node_modules/ioredis/built/index.js`
    under `node_modules/.pnpm`, so one instance is patched. pg-boss has no Redis dependency.
  - `net.Socket.prototype.connect` refuses a connection to port 6379 or 6380, whatever library opens
    it.
  - A child process does not inherit an in-process guard. The support processes (the crash worker of
    behaviour 9, the connection worker and the rate-limit workers) install the same guard when
    `QUEUE_SPIKE_REDIS_GUARD_LOG` names a file, and append each trip to it as a JSON line, so a trip
    in a child later killed with SIGKILL is still on record.
- Controls, run first and alone, all refused:
  - a client constructed as arm A constructs one
    (`new IORedis(REDIS_URL, { maxRetriesPerRequest: null })`, lazily), and one constructed from
    each resolved copy;
  - a raw socket to 6380;
  - an arm A instance asked to work a queue, refused when BullMQ's `Worker` constructs its
    connection;
  - an arm A crash worker run as a child with the log set: it exited non-zero before reporting
    `ready`, with a `construct` trip in its log.
- Each control was seen failing for the right reason. With the construction patch removed, the
  arm-A-style client was constructed (`isRefused: false`) and arm A was refused only at the socket.
  With the socket patch removed, the raw socket connected and the in-process trips fell from 4 to 3.
- Nothing constructs a Redis client: after the controls, 0 trips in the test process and an empty
  trip log for every support process across all reruns. Seen failing with two mutations in one run:
  arm C's scheduled-job stats store moved to Redis (one `construct` trip in the test process, and
  the metrics scenario failed) and the connection worker constructing a client and swallowing the
  error (one `construct` trip in the worker log).
- Reruns: the scenario code of tasks 2 to 5, with the same sizes and in the same order per arm. The
  tests are shared too: each proof file's assertions and `KNOWN_GAPS` list moved to
  `support/suites/` (`defineTransactionalEnqueueSuite`, `defineGroupFairnessSuite`,
  `defineWorkerBehavioursSuite`, `defineWorkerLifecycleSuite`), which the proof files and this one
  both register, so matching means the same tests pass and the same `test.fails` fail. 65 passed and
  3 failed as expected:

  | Proof | B                                                     | C                                             | Match  |
  | ----- | ----------------------------------------------------- | --------------------------------------------- | ------ |
  | 1     | 3, both relay crash points, C11-2 recorded (job ran)  | 3                                             | passed |
  | 3     | soundness and isolation; GAP-115 cap and interleaving | soundness and all 4 invariants                | passed |
  | 4, 1  | all 11, the count cap included                        | 10 and the unserved-queue record; GAP-116 cap | passed |
  | 4, 2  | all 8                                                 | all 8                                         | passed |

- Rate limits: a fixed window in `queue_spike.rate_limit_window`, one row per key, counted in one
  `INSERT ... ON CONFLICT (key) DO UPDATE ... RETURNING` that restarts the count at 1 when
  `reset_at <= clock_timestamp()` and otherwise adds 1. The upsert locks the key's row, so consumes
  on one key from any process run one after another. It implements `RateLimitAdapter` exactly, and
  Better Auth's `customStorage` is production's `toBetterAuthRateLimitStorage` over it, under the
  key `auth:203.0.113.7|/sign-in/email`.
  - Two processes (`node --import tsx support/rateLimitWorker.ts`), each with its own postgres.js
    pool of 10, sent 500 attempts each at once on one key, limit 10, window 5 s: 10 admitted of
    1,000, and the window row counted 1,000, so every attempt landed in one window. Once the
    database said the window had closed, 50 each: 10 admitted of 100, counted 100. Through Better
    Auth the same: 10 of 1,000, then 10 of 100.
  - Seen failing with the limiter made read-then-write (a `SELECT`, then an upsert of the count it
    read): 1,000 of 1,000 admitted on both paths, the row ending at 3 and 1.
  - Latency, recorded only (task 7 measures checks at 500 a second): with 500 checks issued at once
    per process, each waits for one of 10 connections and then for the row's lock, so the figures
    are time in that queue, measured while the reruns ran. Over two runs, limiter: p50 481 to 775 ms
    and p95 830 to 1,310 ms in the burst of 1,000; p50 51 to 67 ms and p95 87 to 110 ms in the burst
    of 100. Better Auth: p50 677 to 868 ms and p95 1,287 to 1,352 ms; then p50 71 to 84 ms and p95
    112 to 126 ms.
- Scheduled-job stats: B and C record them in `queue_spike.scheduled_job_stats`, one upsert per
  outcome (`support/scheduledJobStats.ts`). The reader instance read 2 completed, 1 failed and a
  last success inside the run on both arms, under the guard.
- Connections, from `pg_stat_activity` by `application_name`, the most seen in 10 samples 200 ms
  apart. The worker is a process of its own (`support/connectionWorker.ts`). Its postgres.js
  business client (the transactions it enqueues in; on B the outbox relay and its LISTEN) runs under
  one name, and everything the queue library opens under another, set in the connection string
  because pg-boss sets `application_name` to `pgboss` over `PGAPPNAME`. Idle: started, working one
  queue at concurrency 1, no jobs. Busy: three queues at concurrency 4, 1 and 1, all 6 slots holding
  a job.

  | Arm | State | Business client (of them LISTEN) | Queue library (of them LISTEN) |
  | --- | ----- | -------------------------------- | ------------------------------ |
  | B   | idle  | 2 (1)                            | 3 (0)                          |
  | B   | busy  | 2 (1)                            | 9 (0)                          |
  | C   | idle  | 0 (0)                            | 5 (1)                          |
  | C   | busy  | 1 (0)                            | 7 (1)                          |
  - B: the business client holds the relay's LISTEN and its claim connection. BullMQ's Postgres
    backend builds a `pg.Pool` for each `Queue` and each `Worker`, so its count grows with the
    queues a process works: 3 idle with one queue, 9 busy with three, their last statements its job
    claim, job insert and claimable-job check. No queue connection's last statement was a LISTEN in
    any sample, so the LISTEN client the proposal names was not seen this way.
  - C: one pg-boss pool (10 at most by default) and its LISTEN connection: 5 idle, among them
    supervise and cron statements, and 7 busy. The business client connects only for the
    transactions that enqueue: 0 idle, 1 busy.

- What Redis is still for (proposed for task 8): nothing on the default instance. The queue and its
  schedules (pg-boss, or BullMQ on its Postgres backend), the scheduled-job stats and the
  cross-process rate limits ran here with no Redis client constructed, and Better Auth's limits go
  through the same Postgres limiter. Redis holds no cache today, and realtime is decided as
  `LISTEN/NOTIFY` with server-sent events. Redis would return as an optional store only if task 7
  measures the Postgres limiter's check above p95 5 ms at 500 checks a second.
- The trip counter (`apps/web/lib/rateLimit/tripCounter.ts`) is not covered by this limiter as
  written: besides a window count it carries the previous window's suppressed refusals to the next
  window's first refusal, for 24 h. The same single statement would cover it with two more columns
  (the carried count and when it lapses): on the first refusal of a new window the update restarts
  the count and returns the carry the old row held, which `ON CONFLICT DO UPDATE` reads under the
  row's lock. Not built or measured here.

### Proof 2 and the timing samples

Run on 2026-12-05 with `pnpm --filter @remit/web test:queue-spike`
(`apps/web/vitest.queue-spike.config.ts`, which collects only `tests/job-queue/**/*.load.ts`;
neither `pnpm test` nor `pnpm test:integration` lists a load file). Suite:
`apps/web/tests/job-queue/relayLag.load.ts` and `timing.load.ts`, scenarios in
`support/proofs/relayLag.ts`, `support/proofs/groupFairness.ts` (judged at full size by
`support/proofs/groupFairnessTimings.ts`) and `support/proofs/limiterLatency.ts`. The command ran
twice, about 18 minutes each (relay lag 627 s, timings 446 to 457 s), the two files one after the
other and the arms one after another, with nothing else running on the host. Both runs gave the same
verdicts; numbers below are run 1 ; run 2.

Host and versions, as the command prints them:

| Item      | Value                                                                                       |
| --------- | ------------------------------------------------------------------------------------------- |
| CPU       | 11th Gen Intel Core i5-11400H @ 2.70GHz, 12 logical cores                                   |
| Memory    | 15.7 GiB                                                                                    |
| OS        | Windows 11 Pro (Windows_NT 10.0.26300), Node v26.13.1                                       |
| Docker    | engine 29.9.3 linux/amd64; Docker Desktop VM on WSL2 kernel 6.18.33.2, 12 CPUs, 7.6 GiB     |
| Postgres  | `postgres:18-alpine` (image sha256:b6972e1115a4) on 5433, server 18.7                       |
| Redis     | `redis:8-alpine` (image sha256:7958cfbb9d15) on 6380, server 8.10.3                         |
| Libraries | bullmq 6.7.6, pg-boss 12.40.1, pg 8.23.1, postgres 4.1.1, drizzle-orm 0.45.4, ioredis 6.0.0 |

| Threshold                                                   | A      | B      | C-relay | C-direct |
| ----------------------------------------------------------- | ------ | ------ | ------- | -------- |
| Proof 2: commit-to-handler-start p95 at most 500 ms         | passed | passed | passed  | passed   |
| Proof 2: commit-to-handler-start p99 at most 2 s            | passed | passed | passed  | passed   |
| Proof 2: the 2,000-event transaction enqueued within 30 s   | passed | passed | passed  | passed   |
| Proof 2: no event lost and none run twice                   | passed | passed | passed  | passed   |
| Proof 2: added commit latency p95 at most 5 ms              | passed | passed | passed  | passed   |
| Proof 3 at full size: entity 1 never above 2 running        | failed | failed | n/a     | passed   |
| Proof 3 at full size: interactive start p95 1 s and max 2 s | passed | passed | n/a     | passed   |
| Proof 3 at full size: the sweep starts within 2 s           | passed | passed | n/a     | passed   |
| Proof 3 at full size: entity 2's 20 jobs done within 5 s    | failed | failed | n/a     | passed   |

Proof 3 runs arm C once, enqueued in the transaction; its column is C-direct's.

| Instance-wide threshold                                                      | Result |
| ---------------------------------------------------------------------------- | ------ |
| Proof 5: a Postgres limiter check p95 at most 5 ms at 500 a second, 100 keys | passed |
| Proof 5: one hot key at 500 a second (A35: a miss accepted by the owner)     | failed |

Every arm passes proof 2, and arm C passes every proof 3 time threshold at full size. A and B miss
the group cap and entity 2's completion, as proof 3 found at integration size; both stay committed
as `test.fails` under GAP-115, not registered again. No threshold was missed that needs a new gap.

Evidence:

- Proof 2 setup: one arm instance per arm, its worker at concurrency 10 with a handler that only
  records its start, ten times what 100 trivial jobs a second need, so the lag measured is delivery.
  A, B and C-relay are fed by the outbox relay (batches of 100, woken by `NOTIFY`, a 1 s poll). The
  arm's own relay is off and the same relay runs around the arm's publish step, so the moment each
  row reaches the queue is recorded. C-relay publishes with `boss.send` outside the transaction and
  the outbox id as the job id (`publishOutboxRow` in `support/pgBossArm.ts`). C-direct sends inside
  the business transaction. Each event is its own business transaction, a business row and one
  enqueue. One clock: the test process's `performance.now()` at commit return, at the relay's
  publish returning and at the handler's start.
- The rate: a slot every 5 ms, alternating an event transaction and a baseline transaction (the same
  business row, no enqueue), so the added commit latency is measured under the same load. The
  database took 200 commits a second, twice the events. Each slot starts without waiting for the one
  before, and a late timer starts every slot already due. Events started at 100.0 a second on every
  arm, the latest 14 to 17 ms behind its slot (the Windows timer), and all 12,000 committed on every
  arm with no failed transaction.
- Sustained rate, in ms, p50 / p95 / p99:

  | Arm      | Commit-to-enqueued                | Commit-to-handler-start           | Handler start max |
  | -------- | --------------------------------- | --------------------------------- | ----------------- |
  | A        | 2.6 / 3.9 / 5.3 ; 2.6 / 4 / 5.3   | 3.5 / 4.9 / 6.3 ; 3.5 / 5 / 6.3   | 92.8 ; 90.5       |
  | B        | 3.4 / 4.2 / 5.2 ; 3.4 / 4.3 / 5.5 | 5.5 / 6.7 / 8.1 ; 5.5 / 6.8 / 8.5 | 43.1 ; 40.6       |
  | C-relay  | 4.4 / 7 / 13.4 ; 4.5 / 7.4 / 14   | 7.4 / 10.6 / 17.2 ; 7.4 / 11 / 18 | 42.2 ; 43         |
  | C-direct | at commit, inside the transaction | 2.8 / 4.2 / 7.9 ; 3 / 7.1 / 8.5   | 33.6 ; 39.7       |

- Added commit latency, the event transaction's p95 minus the baseline's, in ms: A 5.1 − 3.3 = 1.8
  and 5.2 − 3.4 = 1.8 (an outbox row and a `pg_notify`); B 4.4 − 2.7 = 1.7 and 4.5 − 2.7 = 1.8;
  C-relay 6.4 − 3.5 = 2.9 and 6.3 − 3.6 = 2.7; C-direct 6.7 − 4.2 = 2.5 and 6.6 − 4.6 = 2.0
  (pg-boss's job insert and its `pg_notify`).
- The 2,000-event transaction, in ms:

  | Arm      | Transaction   | Commit to last enqueued | Commit to last handler start |
  | -------- | ------------- | ----------------------- | ---------------------------- |
  | A        | 2,139 ; 2,100 | 914 ; 912               | 915 ; 913                    |
  | B        | 2,103 ; 2,136 | 3,653 ; 3,679           | 3,657 ; 3,683                |
  | C-relay  | 2,148 ; 2,107 | 7,239 ; 7,335           | 7,242 ; 7,339                |
  | C-direct | 3,695 ; 3,602 | at commit               | 100,961 ; 100,851            |
  - The relay publishes one row at a time, so a relayed burst drains at the pace of one add: about
    0.45 ms on Redis, 1.8 ms on BullMQ's Postgres backend and 3.6 ms through pg-boss's `send`. Each
    relayed send notifies, so pg-boss's workers stay awake and the handlers keep up.
  - C-direct's 2,000 sends notify once, since Postgres folds identical notifications within a
    transaction. The workers wake once, each takes one job and then waits its 0.5 s polling
    interval, so 10 workers start 20 jobs a second and the burst took 101 s to start. Every job was
    enqueued at commit; only the start waited. pg-boss documents `batchSize` with
    `burstWhenBatchFull` (fetch again at once while batches come back full) for this; it was not
    used, so the arm runs with the settings every other proof used.

- Loss and duplicates: after the sustained phase and again after the burst, the run waited until
  every committed event had started (at most 300 s), then 5 s more. Each of the 14,000 events per
  arm started exactly once on every arm in both runs: 0 lost, 0 run twice.
- Wall time per arm: A 128 s, B 131 s, C-relay 135 s and C-direct 230 s (its burst) in both runs.
- Proof 3 at full size: the proof 3 scenario with 2,000 bulk jobs for entity 1, then 20 for entity 2
  (as soon as entity 1's last transaction committed, not a second later), 50 ms handlers, two
  instances at bulk concurrency 4 with a group cap of 2, and an interactive job every 200 ms until
  the sweep, which goes in once entity 1 has 1,500 or fewer pending. The thresholds' window ends
  when entity 1's jobs not yet started fall to 1,000, counted against all 2,000 so the window
  includes the first second of enqueueing. Interactive jobs enqueued inside it are judged, and
  entity 2's jobs must all finish inside it. In ms unless marked:

  | Measure                                 | A                             | B                                     | C                                   |
  | --------------------------------------- | ----------------------------- | ------------------------------------- | ----------------------------------- |
  | Window ends (s after the first enqueue) | 7.2 ; 7.2                     | 7.1 ; 7.1                             | 169.6 ; 162.0                       |
  | Interactive jobs in the window          | 16 ; 16                       | 17 ; 18                               | 308 ; 320                           |
  | Interactive start p50 / p95 / p99       | 7.9 / 60 / 60 ; 9.6 / 63 / 63 | 77 / 87.7 / 87.7 ; 85.2 / 91.7 / 91.7 | 8.4 / 9.3 / 10.4 ; 8.3 / 9.6 / 10.3 |
  | Interactive start max                   | 60 ; 63                       | 87.7 ; 91.7                           | 13.8 ; 14.3                         |
  | Sweep start after its enqueue           | 52 ; 51                       | 84 ; 89                               | 9 ; 8                               |
  | Entity 2's slowest, enqueue to finish   | 12,425 ; 12,407               | 11,610 ; 11,550                       | 2,556 ; 3,443                       |
  | Entity 2 finished inside the window     | 0 of 20 ; 0 of 20             | 0 of 20 ; 0 of 20                     | 20 of 20 ; 20 of 20                 |
  | Entity 1's most running at once         | 8 ; 8                         | 8 ; 8                                 | 2 ; 2                               |
  | Entity 1's throughput (jobs a second)   | 133.8 ; 133.7                 | 134.1 ; 134.2                         | 5.3 ; 5.4                           |
  | Entity 1's 2,000 drained (s)            | 15.0 ; 15.1                   | 15.0 ; 15.0                           | 379.5 ; 368.2                       |
  - A and B give entity 1 all 8 bulk slots and finish it in 15 s, and entity 2 waits behind the
    whole backlog. C holds entity 1 to 2 and finishes entity 2 within 2.6 to 3.4 s, but runs entity
    1 at 5.3 to 5.4 jobs a second, so a 2,000-job run takes about 6 minutes. The cap would allow 40
    a second with 50 ms handlers; the bound is pg-boss's 0.5 s polling, as proof 3 found: a worker
    whose job finished waits its interval before fetching again unless a send wakes it. With
    production's 378 ms p50 render the cap of 2 alone would hold an entity near the same rate.
  - Every job ran exactly once, and the bulk queue completed 2,020 of 2,020 on every arm.

- Proof 5, the Postgres limiter at 500 checks a second for 20 s (10,000 checks) after a 2 s warm-up,
  from the test process through the integration suite's postgres.js pool of 10, limit 10 a minute
  per key, in ms:

  | Keys | p50 / p95 / p99                   | Max         | Admitted      | p95 at most 5 ms |
  | ---- | --------------------------------- | ----------- | ------------- | ---------------- |
  | 100  | 2.6 / 3.5 / 4 ; 2.6 / 3.5 / 4     | 31.8 ; 31.9 | 1,000 ; 1,000 | passed           |
  | 1    | 2.5 / 6.1 / 8.2 ; 2.5 / 6.2 / 8.6 | 47.4 ; 44.5 | 10 ; 10       | recorded         |
  - The reading taken, for the owner: the threshold names a rate and no key spread, so it is judged
    over 100 keys, each checked 5 times a second, a spread per-address limits would see. One hot key
    at the same rate serialises every check on the key's row lock and reached p95 6.1 to 6.2 ms,
    recorded without a threshold. Task 6's p95 of about 1 s came from 1,000 checks issued at once,
    each waiting for a connection and then for the lock; at a steady 500 a second that queue never
    builds.
  - Each key admitted exactly its 10 in the window.

- What the run does not show: one host, Postgres in a Docker Desktop VM of 12 CPUs and 7.6 GiB, the
  workers in the same process as the producer, and no other load on the database. Proof 2's 12,000
  events are about 7 minutes of profile E's background burst, delivered in 2.

### Summary and recommendation

Arms: A BullMQ 6.7.6 on Redis with the outbox relay, B BullMQ 6.7.6 on its Postgres backend with the
relay, C pg-boss 12.40.1 enqueued in the business transaction (and through the relay for proof 2).
Host and versions as recorded under Proof 2.

| Proof                                      | A                 | B                 | C                                |
| ------------------------------------------ | ----------------- | ----------------- | -------------------------------- |
| 1. Transactional enqueue                   | passed (relay)    | passed (relay)    | passed (direct)                  |
| 2. Relay lag and direct enqueue under load | passed            | passed            | passed (relay and direct)        |
| 3. Group concurrency and fairness          | partial (GAP-115) | partial (GAP-115) | passed                           |
| 4. Today's worker behaviours, part 1       | passed            | passed            | partial (GAP-116, 3 workarounds) |
| 4. Today's worker behaviours, part 2       | passed            | passed            | passed                           |
| 5. No Redis (A28)                          | n/a (is Redis)    | passed            | passed                           |

Every failed or partial proof has its gap: GAP-115 (A and B, proof 3) and GAP-116 (C, proof 4). No
proof 2 threshold was missed.

**Queue: pg-boss is recommended** (decision 5 as amended by A31). It passes proofs 1, 3 and 5; it is
the only arm that passes proof 3 with open-source packages, and the only one whose enqueue commits
with the business transaction without a relay. BullMQ on its Postgres backend (B) remains the
fallback: it passes proofs 1, 4 and 5 through the relay and fails only proof 3 (GAP-115).

Listed for the owner at close (A31), none of them a verdict:

- Proof 4, GAP-116: no count cap on finished jobs; completed jobs are bounded by age only.
- Proof 4 workarounds: the final-attempt signal is read from `retryCount` and `retryLimit` in the
  handler (an attempt failed by expiry or a dead worker is not signalled); a failed job is kept 7
  days only as its dead letter copy; per-state counts are the monitor's cache unless
  `monitorIntervalSeconds` and `superviseIntervalSeconds` are lowered on the reading instance.
- Settings production would need, measured in proof 4 part 2: crash redelivery in about 13 s took
  `heartbeatSeconds` 10 and a 2 s monitor interval; with the 60 s monitor default it took 62 s, and
  without a heartbeat a dead worker's job waits `expireInSeconds` (15 minutes by default).
- Throughput, measured in proof 2 and proof 3 at full size: a pg-boss worker fetches again only
  after its polling interval (0.5 s at the least) unless a send notifies it. Entity 1's 2,000 capped
  jobs drained at 5.3 to 5.4 jobs a second (368 to 380 s; BullMQ uncapped: 134 a second, 15 s), and
  a 2,000-job transaction sent directly drained in about 101 s at 10 workers. `batchSize` with
  `burstWhenBatchFull` is pg-boss's documented remedy; it was not measured.
- Job ids must be UUIDs: production's readable deterministic ids become name-based UUIDs
  (`toKeyedJobId`), and a waiting or retrying job is deleted after `retentionSeconds` (14 days by
  default), which a BullMQ queue never does.
- `pnpm test:integration` now runs the `apps/web/tests/job-queue/` folder, about 9 minutes on this
  host (551 s), most of it schedules, crash redelivery and the Redis-free reruns.

**Redis: it leaves the default instance.** The Postgres limiter passed proof 5: exactly 10 of 1,000
admitted across two processes, directly and through Better Auth's `customStorage`, and a check at
500 a second over 100 keys at p95 3.5 ms. One hot key at 500 a second measured p95 6.1 to 6.2 ms
(A35: the threshold named no key count, so this is a miss of the 5 ms threshold, accepted by the
owner as GAP-126; the 100-key reading is recorded, not the one taken).

What Redis is still for, closing GAP-30: nothing on the default instance. The queue and its
schedules, the scheduled-job stats and the cross-process rate limits (Better Auth's included) run on
Postgres, Redis holds no cache today, and realtime is decided as `LISTEN/NOTIFY` with server-sent
events; Redis returns only as an optional store where a measurement shows a need, and none was
measured. The rate-limit trip counter (`apps/web/lib/rateLimit/tripCounter.ts`) needs the same
single-statement upsert with two more columns, not built here.

Nothing is deleted yet. Once the owner decides, the losing arms' tests and dependencies leave the
suite at close and the winning arm's correctness proofs stay as an upgrade guard until `job-queues`
replaces them (decision 4).

### Suite reduction (A36)

Done on 2026-12-05 with pg-boss 12.40.1 against the test stack's PostgreSQL 18.7 (5433), on Node
26.13.1. The suite is now a pg-boss guard; no file under `apps/web/tests/job-queue/` imports
`bullmq`.

- Removed: arms A and B (`support/bullmqArm.ts`), the arm selection (`support/arms.ts`,
  `QUEUE_SPIKE_ARMS`), the smoke file (`armSmoke.integration.test.ts`, covered by proof 1), the
  relay crash points and the C11-2 record, every A or B expectation, the GAP-115 `KNOWN_GAPS`
  entries and their `test.fails`, the Redis scheduled-job stats store, Redis and BullMQ in the
  printed host report, and the `queue_spike_bullmq` schema.
- Kept: proofs 1, 3, 4 and 5 and the timings on pg-boss, each with the same scenarios and sizes as
  its verdict above; GAP-116 as a `test.fails` in proof 4 part 1. The outbox relay stays only for
  proof 2's relay path into pg-boss (`publishOutboxRow`), trimmed to what that path uses: the outbox
  keeps its id, queue, data, lease and published marker, and the relay no longer filters by arm. The
  Redis guard now patches the one `ioredis` copy `apps/web` resolves; its controls refuse a raw
  `ioredis` client, a raw socket to 6379 and to 6380, and a raw client in a child process
  (`support/redisClientWorker.ts`, which replaces the arm A crash worker as the child control). The
  reference `cron-parser` is now the copy pg-boss resolves (5.10.7), since BullMQ's is no longer
  reached.
- Renamed: `SpikeJob` to `QueueJob`; the relay lag variants `C-relay` and `C-direct` to `relay` and
  `direct`; the connection worker's application names to `job-queue-guard-*`. Kept: the
  `queue_spike` and `queue_spike_pgboss` schema names, `spikeSchemas.ts` and the
  `QUEUE_SPIKE_REDIS_GUARD_LOG` variable, as `auth_spike` stayed for the Better Auth guard, and the
  `QueueArm` harness type.
- The limiter's hot key at 500 checks a second is judged against the 5 ms p95 threshold as
  `test.fails` under GAP-126 (A35); the 100-key reading is printed and recorded only.

The split, by suffix: `pnpm test:integration` collects `tests/job-queue/*.integration.test.ts`
(proof 1, proof 3 at integration size, proof 4 part 1, graceful shutdown). The explicit command,
renamed `pnpm --filter @remit/web test:job-queue` (`apps/web/vitest.job-queue.config.ts`), collects
`tests/job-queue/**/*.slow.ts`: `workerLifecycle.slow.ts` (schedules, registration, one run per
occurrence, crash redelivery), `redisFree.slow.ts` (the guard controls, every pg-boss proof rerun
without Redis, the rate limits across processes and the connection counts), `relayLag.slow.ts`
(proof 2) and `timing.slow.ts` (proof 3 at full size and the limiter latency). Collection, by
`vitest list --filesOnly`: the integration configuration lists the four `.integration.test.ts` files
and no `.slow.ts`; the job-queue configuration lists the four `.slow.ts` files only;
`apps/web/vitest.config.ts` and the root configuration of `pnpm test` list no file of the folder.

| Run                                          | Tests                           | Wall time |
| -------------------------------------------- | ------------------------------- | --------- |
| The folder through the integration config, 1 | 21 passed, 1 expected fail (22) | 88 s      |
| The folder through the integration config, 2 | 21 passed, 1 expected fail (22) | 87 s      |
| `pnpm --filter @remit/web test:job-queue`    | 64 passed, 2 expected fail (66) | 1,182 s   |

- The folder now adds about 87 s to `pnpm test:integration`, down from 551 s: worker behaviours 45
  s, group fairness 30 s, graceful shutdown 4.5 s, transactional enqueue 3.4 s (run 2's per-file
  times). The expected fail is GAP-116.
- The explicit command's files: timing 407 s, relay lag 366 s, Redis-free 241 s, schedules and crash
  163 s. Its expected fails are GAP-116 (in the Redis-free rerun) and GAP-126. Every threshold
  judged held as before: proof 2 commit-to-handler-start p95 9 ms (relay) and 7.4 ms (direct), no
  event lost or run twice, added commit p95 2.8 and 2 ms, the relayed burst enqueued in 7.0 s and
  the direct burst drained in 101 s; proof 3 at full size entity 1 at most 2 running, interactive
  p95 15.8 ms, the sweep 8 ms, entity 2 done within 4.8 s, entity 1 at 5.5 jobs a second; the
  limiter p95 3.9 ms over 100 keys and 7.2 ms on the hot key; connections 5 (1 LISTEN) idle and 7
  busy for pg-boss, 0 and 1 for the business client.
