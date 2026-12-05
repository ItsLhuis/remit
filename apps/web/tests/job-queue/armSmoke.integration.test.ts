import { and, eq, isNull } from "drizzle-orm"

import { afterAll, beforeAll, expect, test, vi } from "vitest"

import { database } from "@/tests/integration/database"

import { createArm, selectArms } from "./support/arms"
import { type BusinessTransaction, type QueueArm, type SpikeJob } from "./support/queueArm"
import {
  businessRows,
  createSpikeSchemas,
  dropSpikeSchemas,
  listPublicTables,
  listSpikeSchemas,
  outbox
} from "./support/spikeSchemas"

let publicTablesBefore: string[] = []

beforeAll(async () => {
  publicTablesBefore = await listPublicTables()
  await createSpikeSchemas()
})

afterAll(async () => {
  await dropSpikeSchemas()

  expect(await listSpikeSchemas()).toEqual([])
  expect(await listPublicTables()).toEqual(publicTablesBefore)
})

test.each(selectArms())(
  "a job enqueued in a committed business transaction reaches its handler once on arm %s",
  async (armName) => {
    const arm = createArm(armName)
    const received: SpikeJob[] = []
    let businessRowId = ""

    await arm.start()

    try {
      await arm.work("smoke", async (job) => void received.push(job), { concurrency: 1 })

      businessRowId = await database.transaction((transaction) =>
        writeBusinessRow(transaction, arm)
      )

      await vi.waitFor(() => expect(received).toHaveLength(1), { timeout: 15_000, interval: 50 })
    } finally {
      await arm.stop()
    }

    const unpublished = await database
      .select({ id: outbox.id })
      .from(outbox)
      .where(and(eq(outbox.arm, armName), isNull(outbox.publishedAt)))

    expect(received).toEqual([
      expect.objectContaining({
        id: expect.any(String),
        queue: "smoke",
        name: "smoke",
        data: { businessRowId }
      })
    ])
    expect(unpublished).toEqual([])
  }
)

async function writeBusinessRow(transaction: BusinessTransaction, arm: QueueArm): Promise<string> {
  const [row] = await transaction
    .insert(businessRows)
    .values({ label: `smoke ${arm.name}` })
    .returning({ id: businessRows.id })

  if (!row) throw new Error("The business row was not inserted")

  await arm.enqueue(transaction, "smoke", { businessRowId: row.id })

  return row.id
}
