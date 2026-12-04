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

- [ ] 4. Proof 4, part 1: retries, exhausted handler, ids, retention, metrics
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

- [ ] 5. Proof 4, part 2: schedules, two instances, crash and shutdown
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

- [ ] 6. Proof 5: an instance with no Redis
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

- [ ] 7. Proof 2 and the timing samples: the queue-spike command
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

- [ ] 8. Verdict and recommendation
  - Do: under "Verdicts", a summary table of proof by arm, the recommendation for the queue and for
    Redis judged by decision 5 (A31: misses listed for the owner, not automatic), and what Redis is
    still for. Remove GAP-30 from `openspec/backlog.md` with that sentence recorded here. Confirm
    every failed or partial proof has its gap. Nothing is deleted yet: the losing arms leave the
    suite at close, once the owner decides (decision 4).
  - Done when: the summary, recommendation and GAP-30 closure are committed;
    `pnpm exec vitest run tests/docs` passes.
  - Verify: `pnpm exec vitest run tests/docs`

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
