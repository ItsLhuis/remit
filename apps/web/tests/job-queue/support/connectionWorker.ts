import { setTimeout as delay } from "node:timers/promises"

import { client, database } from "@/tests/integration/database"

import { createArm, toArmName } from "./arms"
import { type JobHandler, requireEnvironmentVariable } from "./queueArm"
import { installRedisGuardFromEnvironment } from "./redisGuard"
import { readCommands, reportEvent } from "./supportChannel"

// A worker process of its own, spawned by `proofs/redisFree.ts` so the parent can count the
// Postgres connections it holds by `application_name`. Arguments: the arm and the application name
// for the queue library's connections. It reports `idle` once it works one queue with nothing to do,
// and on the command `busy` works two more and fills every slot of all three with jobs that hold
// until stdin closes, then reports `busy`.
const [armArgument = "", queueApplicationName = ""] = process.argv.slice(2)

const QUEUES = {
  interactive: { name: "connections-interactive", concurrency: 1 },
  bulk: { name: "connections-bulk", concurrency: 4 },
  scheduled: { name: "connections-scheduled", concurrency: 1 }
}

const BUSY_TIMEOUT_MS = 30_000

installRedisGuardFromEnvironment()

// postgres.js read `PGAPPNAME` when `tests/integration/database` built the business client during
// import, under the name the parent spawned this process with. The queue library's connections are
// named through the connection string the arm reads next: pg-boss sets its own `application_name`
// (`pgboss`) over `PGAPPNAME`, and node-postgres lets a connection string's parameter win over both.
const queueDatabaseUrl = new URL(requireEnvironmentVariable("DATABASE_URL"))

queueDatabaseUrl.searchParams.set("application_name", queueApplicationName)
process.env.DATABASE_URL = queueDatabaseUrl.toString()

const arm = createArm(toArmName(armArgument))
let running = 0
let release = (): void => {}
const released = new Promise<void>((resolve) => {
  release = resolve
})

const holdUntilReleased: JobHandler = async () => {
  running += 1
  await released
  running -= 1
}

async function fillEverySlot(): Promise<void> {
  const slots = Object.values(QUEUES).reduce((sum, queue) => sum + queue.concurrency, 0)

  await arm.work(QUEUES.bulk.name, holdUntilReleased, { concurrency: QUEUES.bulk.concurrency })
  await arm.work(QUEUES.scheduled.name, holdUntilReleased, {
    concurrency: QUEUES.scheduled.concurrency
  })
  await database.transaction(async (transaction) => {
    for (const queue of Object.values(QUEUES)) {
      for (let job = 0; job < queue.concurrency * 2; job += 1) {
        await arm.enqueue(transaction, queue.name, { job })
      }
    }
  })

  const deadline = Date.now() + BUSY_TIMEOUT_MS

  while (running < slots) {
    if (Date.now() > deadline) throw new Error(`Only ${running} of ${slots} slots filled`)

    await delay(50)
  }

  reportEvent("busy", { running })
}

await arm.start()
await arm.work(QUEUES.interactive.name, holdUntilReleased, {
  concurrency: QUEUES.interactive.concurrency
})

readCommands(
  async (command) => {
    if (command === "busy") await fillEverySlot()
  },
  async () => {
    release()
    await arm.stop()
    await client.end()
  }
)

reportEvent("idle")
