# spike-job-queue

## Product position

The owner decided that one spike chooses Remit's queue and settles Redis (R9-Q2, R11-Q2): BullMQ
with an outbox relay against pg-boss enqueuing inside the business transaction, judged on enqueue in
the business transaction, group concurrency and an instance that can run without Redis. The outbox
stays either way. Three later changes build on the answer. `job-queues` gets queues per workload
class and fairness (GAP-19, R13 L8). `command-layer-outbox` gets the relay and transactional enqueue
(GAP-18, R11-2). The hosted T3 design gets per-instance footprint without a Redis per customer
(R9-7, R13 L13). GAP-30, the role of Redis, closes with the verdict.

The research facts were version-bound and have moved. R11 measured BullMQ 6.0.6; Remit installs
6.7.6 and npm's latest is 6.7.12. R11 and R13 cited pg-boss 12.38.2; npm's latest is 12.40.1
(checked on 2026-12-03). Re-checked on the installed 6.7.6 and current docs:

- BullMQ's Postgres backend still owns its own `pg.Pool` and `LISTEN` client, and its `addJob` takes
  no client or transaction (`dist/esm/postgres/postgres-queue-backend.d.ts`), so C11-2 still holds.
- Group concurrency is still documented only for BullMQ Pro's `WorkerPro` (C13-6).
- pg-boss 12's `send(..., { db: fromDrizzle(tx, sql) })` joins a Drizzle transaction on postgres.js.
  Remit's driver is postgres.js.
- pg-boss's `groupConcurrency` is coordinated in the database and `localGroupConcurrency` is per
  process.
- A pg-boss queue has its own retry policy and a dead-letter queue, and cron schedules are checked
  every 30 seconds, at most one job a minute.

The spike turns these documented claims into measured pass/fail verdicts on Remit's stack.

## Scope

- In: five proofs, each with a pass/fail threshold. Each runs against the arms it applies to:
  - **A**: BullMQ 6.7.6 on Redis, fed by an outbox relay. This is today's queue plus the outbox.
  - **B**: BullMQ 6.7.6 on its Postgres backend, fed by the same relay. This is R9-7's Redis-free
    path, and it adds no new queue library.
  - **C**: pg-boss 12.40.1, enqueued directly inside the business transaction. For proof 2 only, it
    is also fed by the relay.

  Each business transaction runs on Remit's own Drizzle client over postgres.js.

  1. **Transactional enqueue.**
     - **Commit or roll back with the transaction.** 200 business transactions write a row and
       enqueue one job: C directly, A and B through an outbox row the relay reads. Half commit and
       half throw after the enqueue.
       - Pass: exactly 100 jobs run, and none for a rolled-back transaction.
       - Pass: no job is visible to a worker while its transaction is still open (held open for 2
         s).
       - Pass: a duplicate enqueue with the same deterministic key inside one committed transaction
         runs once.
     - **Relay crash.** For A and B, the relay process is killed after the commit and before it
       enqueues.
       - Pass: after a restart, the job runs exactly once.
     - **C11-2 re-checked.** A plain BullMQ `Queue.add` inside a transaction that rolls back is
       re-measured on 6.7.6 for both backends.
       - Expected (recorded, not a pass condition): the job survives the rollback.
  2. **Relay lag under load against direct transactional enqueue.**
     - Load: 100 business commits a second for 120 s, one event each, so 12,000 events. Then one
       transaction carrying 2,000 events, which is the invoice run.
     - Measured per arm: commit-to-enqueued and commit-to-handler-start, at p50, p95 and p99. Also
       the extra commit latency the in-transaction insert costs.
     - Thresholds:
       - commit-to-handler-start p95 ≤ 500 ms and p99 ≤ 2 s at the sustained rate;
       - the 2,000-event transaction fully enqueued within 30 s;
       - zero events lost or run twice;
       - added commit latency p95 ≤ 5 ms.
     - Rationale: profile E's background burst of 100,000 an hour is about 28 a second (R13 2.2), so
       100 a second is roughly 3.5 times headroom.
     - The host and the test stack are recorded with the numbers.
  3. **Open-source group concurrency with fairness** (R13 L8, C13-6).
     - Setup: two worker instances with separate connection pools run three queues.
       - **interactive**: a single invoice render a user waits for;
       - **scheduled**: a sweep;
       - **bulk**: render jobs.
     - Load: 2,000 bulk jobs for entity 1, then 20 for entity 2 one second later. Each handler takes
       50 ms; the timings are scaled from R13 M11's 378 ms p50 so the run fits in a test. Bulk
       concurrency is 4 per instance and the group cap is 2 per entity. One interactive job is
       enqueued every 200 ms throughout.
     - Thresholds, all while entity 1 still has more than 1,000 bulk jobs pending:
       - interactive start latency p95 ≤ 1 s and max ≤ 2 s;
       - a sweep enqueued mid-run starts within 2 s;
       - entity 2's 20 jobs all complete within 5 s of enqueue;
       - sampled every 50 ms, never more than 2 of entity 1's jobs running across both instances.
     - Open-source packages only, with no hand-built allocator (decision 3).
  4. **Retries, scheduling and repeatable jobs covering what the worker does today.**
     - The behaviours, read from `apps/web/lib/jobs/` and `apps/worker/` (one pass/fail test each,
       per arm):
       1. Five attempts with exponential backoff by default, and a per-job attempts and backoff
          override (as the webhook job uses).
       2. A failure signal on every attempt that can tell the final attempt apart.
       3. An exhausted handler that runs exactly once after the final failed attempt, and never
          after a retry that recovers.
       4. A deterministic job id that collapses a re-enqueue while the job is pending.
       5. Completed jobs kept 24 h (at most 1,000) and failed jobs 7 days.
       6. The six cron schedules of `apps/web/lib/jobs/schedules.ts`, as six-field patterns in UTC.
       7. Schedule registration that is idempotent across restarts and removes a schedule no longer
          in code.
       8. One run per occurrence with two worker instances.
       9. A job held by a worker killed with SIGKILL is redelivered to the other instance.
       10. Graceful shutdown that waits for the in-flight job.
       11. A job name with no handler fails rather than completing.
       12. The per-state queue counts and the scheduled-job stats (completed, failed, last success)
           that `/api/metrics` reads, readable from a process that runs no worker.
     - Threshold: every behaviour reproduced through the arm's documented API, with no patch to the
       library.
     - A schedule fires within 60 s of its occurrence. pg-boss documents up to one 30 s check
       interval of delay; the nightly sweeps tolerate a minute.
     - Redelivery after a crash happens within the lock or expiry setting the arm declares, and that
       setting is at most 5 minutes.
  5. **An instance with no Redis.**
     - In this suite `ioredis` is replaced by a module that throws when constructed, and arms B and
       C repeat proofs 1, 3 and 4.
     - Pass (A28): nothing constructs a Redis client, and each arm's verdicts on proofs 1, 3 and 4
       match its verdicts in the runs with Redis available.
     - What Redis does today: the BullMQ queue and its schedulers, the scheduled-job stats hash, and
       the rate-limit counters and trip counter. Better Auth's rate limits run through those
       counters. Redis holds no cache today. Realtime is already decided as `LISTEN/NOTIFY` with
       server-sent events, no Redis (owner, phase 4).
     - The proof covers both remaining uses:
       - **Rate limits across processes:** a fixed-window counter in a Postgres table in the spike
         schema. Two processes send 1,000 concurrent attempts on one key with a limit of 10. Pass:
         exactly 10 are admitted per window, and a check takes p95 ≤ 5 ms at 500 checks a second. It
         also implements Better Auth's `customStorage` contract, an atomic `consume`, held to the
         same count (A29).
       - **Stats:** the scheduled-job stats kept in Postgres.
     - The verdict states what Redis is still for: nothing, or a named optional use with the
       measurement that keeps it. GAP-30 closes with that sentence.
     - Recorded, no threshold: the Postgres connections an idle worker and a busy worker hold per
       arm (R13-8).

- In: the proofs live in a throwaway suite `apps/web/tests/job-queue/` with its own `support/`
  folder, shaped like `apps/web/tests/better-auth/`.
  - Spike tables (business rows, outbox, rate-limit counters, stats) live in a throwaway Postgres
    schema `queue_spike`. pg-boss lives in `queue_spike_pgboss` through its `schema` option, and
    BullMQ's Postgres backend in `queue_spike_bullmq`.
  - The suite creates all three schemas when it starts and drops them when it ends. They are never
    created in `public`.
  - Arm A uses the test Redis on 6380 under the queue name `remit-spike`, never `remit`.
- In: `pg-boss` pinned exactly to `12.40.1` and `pg` (node-postgres, which both pg-boss and BullMQ's
  Postgres backend require) pinned exactly, as `devDependencies` of `apps/web`, following the
  `spike-better-auth` precedent. BullMQ stays the installed `^6.7.6` production dependency; the
  suite records the version it ran.
- In: verdicts and evidence (numbers, host, versions) in this change's `tasks.md`.
  - A recommendation of the queue and of Redis's role, judged against the decision rule (decision
    5).
  - Every failed or partial proof becomes a gap in `openspec/backlog.md`, owned by `job-queues` or
    `command-layer-outbox`.
  - GAP-30 closes.
- Out: any production change.
  - No change to `apps/web/lib/jobs/`, `apps/web/lib/rateLimit/`, `apps/worker/`, any job handler,
    `REDIS_URL` or the environment schema.
  - No Drizzle schema file, migration, route or Compose service.
  - Adopting the chosen queue, queues per workload class and pool sizes are `job-queues`. The
    outbox, command registry and transactional enqueue in product code are `command-layer-outbox`.
- Out: the worker completion log line. Today the worker logs failures but no job completion
  (`apps/web/lib/jobs/worker.ts`), so a check reads the queue instead. Adding the line is a
  production observability change. It is registered as GAP-114, owned by `job-queues`. The spike
  observes completion through its own handlers and queue state.
- Out: a BullMQ Pro licence, a Twenty-style fairness allocator built on BullMQ (decision 3),
  BullMQ's pub/sub relay (`createPostgresRelayBackend`), realtime transport, PgBouncer and
  multi-database fleet behaviour, an upgrade of BullMQ beyond 6.7.6, and Graphile Worker.

## Capabilities touched

- None. The change adds a throwaway test suite and test-only dependencies; no behaviour a user or
  operator can observe changes. No capability spec covers jobs today.

## Spec impact

- Added: none.
- Modified: none.
- Removed: none.
- Unchanged behaviour that must survive: the production queue `remit` on Redis, its schedules, job
  handlers, retries and metrics; the rate limiter and its Redis fallback; `pnpm test:integration`
  keeps truncating only the `public` schema and never touches the `remit` queue.

## Decisions

Decisions 1 to 5 were taken by the owner at Gate 1, each the recommended answer, with amendments A28
to A31.

1. **Arms.** All three: A (BullMQ on Redis with the relay), B (BullMQ on its Postgres backend with
   the relay), C (pg-boss enqueued in the business transaction). B is R9-7's own Redis-free path and
   adds no queue library; without it a Redis-free verdict could only pick pg-boss.
2. **Load profile and thresholds.** As proofs 2 and 3 state: 100 commits a second for 120 s, then a
   2,000-event transaction; p95 ≤ 500 ms, p99 ≤ 2 s, burst enqueued ≤ 30 s, zero loss or duplicates,
   added commit latency p95 ≤ 5 ms; proof 3 on scaled 50 ms handlers. Measured on the development
   host's test stack, with the host recorded. Profile E's background burst is about 28 a second,
   about 3.5 times below the sustained rate.
3. **Fairness on BullMQ.** No allocator is built. Arms A and B attempt proof 3 with open-source
   BullMQ only; a missing group cap is recorded as a failure with queue-level isolation as the
   partial result. Building and owning a fairness scheduler is the cost the criterion exposes, and
   the Twenty allocator is Redis-only (R13 3.3).
4. **Suite fate and where the load runs.** The correctness proofs (1, 3, 4, 5) run in
   `pnpm test:integration`. The load proof (2), the timing samples of proof 3 and the rate-limit
   latency of proof 5 run only from `pnpm --filter @remit/web test:queue-spike`. At close the losing
   arms' tests and dependencies are removed; the winning arm's correctness proofs stay as an upgrade
   guard until `job-queues` replaces them with production tests.
5. **Decision rule** (as amended by A31).
   - **Queue.** pg-boss is recommended if it passes proofs 1, 3 and 5. A missed proof 2 threshold,
     or a proof 4 behaviour reproduced only through a documented workaround, is listed in the
     verdict for the owner to decide at close; it is not an automatic win for BullMQ. If pg-boss
     fails proof 1, 3 or 5, BullMQ stays, with arm B if it passes proof 5, and with the relay in
     either case.
   - **Redis.** Redis leaves the default instance if the Postgres rate limiter passes proof 5. It
     then stays optional only where a measurement shows a need. If the rate limiter fails, Redis
     stays for cross-process rate limits only.

   The spike recommends; the owner decides at close.

Amendments:

- A28 Proof 5 passes when nothing constructs a Redis client and each arm's verdicts on proofs 1, 3
  and 4, repeated without Redis, match its verdicts in the runs with Redis available. Arm B's
  expected proof 3 failure therefore does not fail proof 5.
- A29 The "exactly 10 admitted" threshold applies to Remit's Postgres limiter. If Better Auth
  1.7.25's `customStorage` offers only `get` and `set`, its adapter is tested for its contract only
  and the verdict says so. Checked before planning: it offers neither. `BetterAuthRateLimitStorage`
  (`@better-auth/core` 1.7.25, `dist/types/init-options.d.mts`) has one member, an atomic
  `consume(key, { window, max })`, and its documentation says separate `get`/`set` storage is no
  longer accepted. The adapter over the Postgres limiter is therefore held to the same count.
- A30 If pg-boss cron takes five fields only, a six-field schedule whose seconds field is 0,
  translated to five fields, counts as reproduced when its occurrences match.
- A31 Replaces the queue decision rule of question 5 (decision 5 above).

Taken by the owner at close, after the verdicts:

- A32 The queue is pg-boss on Postgres and Redis leaves the default instance. Arm B (BullMQ on its
  Postgres backend) is recorded as the fallback only. The `job-queues` Next entry says so.
- A33 Drain throughput becomes an acceptance criterion of `job-queues` (GAP-117): measure
  `batchSize` with `burstWhenBatchFull` and handlers at R13 M11's 378 ms; it passes when a
  group-capped bulk run is bounded by the cap and the handler time rather than the polling interval.
  Evidence: the 101 s direct burst of 2,000 jobs and the 5.4 jobs a second capped drain.
- A34 One gap each, owned by `job-queues` (GAP-118 to GAP-125): the production timing settings, an
  exhausted handler driven by the dead letter queue, failed jobs kept 7 days, per-state counts
  without the monitor cache, name-based UUID job ids, `retentionSeconds` for waiting and delayed
  jobs, the rate-limit trip counter upsert, and removing Redis from Compose, the environment schema,
  the installer and the docs.
- A35 The rate-limit threshold named no key count, so the hot key's p95 of 6.1 to 6.2 ms is recorded
  as a miss of the 5 ms threshold, accepted by the owner (GAP-126, `accepted`), not as a reading
  over 100 keys.
- A36 Arms A and B and their spike code leave the suite (task 9). `pg-boss` and `pg` stay pinned
  `devDependencies`, and `bullmq` and `ioredis` stay production dependencies until `job-queues`.
  `pnpm test:integration` keeps only the fast pg-boss correctness proofs; schedules, crash
  redelivery, the Redis-free reruns and fairness at full size run only from the explicit command,
  renamed to fit a guard suite.

## Open questions

## Gate 1

approved
