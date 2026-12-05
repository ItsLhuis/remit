import { createArm, toArmName } from "./arms"
import { installRedisGuardFromEnvironment } from "./redisGuard"

// A worker process of its own, spawned by `proofs/workerLifecycle.ts` to be killed with SIGKILL
// while it holds a job. Arguments: the arm, the queue, and the lease (`leaseMs`, `checkIntervalMs`)
// the parent declares. It reports on stdout, one JSON object a line: `ready` once its worker listens,
// then `started` with the job's id once the handler holds a job, which it never lets go. It neither
// runs the outbox relay nor clears a queue: the parent owns both. It refuses Redis as its parent does
// when the parent sets `REDIS_GUARD_LOG_VARIABLE`.
const [armArgument = "", queue = "", leaseMs = "", checkIntervalMs = ""] = process.argv.slice(2)

installRedisGuardFromEnvironment()

const arm = createArm(toArmName(armArgument), {
  startsRelay: false,
  clearsQueues: false,
  lease: { leaseMs: Number(leaseMs), checkIntervalMs: Number(checkIntervalMs) }
})

function report(event: Record<string, string>): void {
  process.stdout.write(`${JSON.stringify(event)}\n`)
}

await arm.start()
await arm.work(
  queue,
  async (job) => {
    report({ event: "started", jobId: job.id })
    await new Promise<never>(() => {})
  },
  { concurrency: 1 }
)

report({ event: "ready" })
