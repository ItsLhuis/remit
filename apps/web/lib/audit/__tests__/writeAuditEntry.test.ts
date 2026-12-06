import { beforeEach, describe, expect, test, vi } from "vitest"

import { type AuditExecutor } from "../writeAuditEntry"

const mocks = vi.hoisted(() => {
  const store = new Map<string, string>()

  return {
    store,
    insert: vi.fn(),
    loggerError: vi.fn(),
    loggerWarn: vi.fn(),
    redis: {
      incr: vi.fn(async (key: string) => {
        const next = Number(store.get(key) ?? 0) + 1

        store.set(key, String(next))

        return next
      }),
      get: vi.fn(async (key: string) => store.get(key) ?? null)
    }
  }
})

vi.mock("@/database", () => ({
  database: { insert: mocks.insert }
}))

vi.mock("@/database/schema", () => ({
  auditLogs: "auditLogsTable"
}))

vi.mock("@/lib/logger", () => ({
  logger: { error: mocks.loggerError, warn: mocks.loggerWarn }
}))

vi.mock("@/lib/rateLimit", () => ({
  getRateLimitConnection: async () => mocks.redis
}))

const { writeAuditEntry, writeAuditEntryBestEffort } = await import("../writeAuditEntry")
const { readAuditWriteFailureCount } = await import("../writeFailures")

function makeExecutor(values: (row: unknown) => Promise<void>) {
  const insert = vi.fn().mockReturnValue({ values })

  return { insert, executor: { insert } as unknown as AuditExecutor }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.store.clear()
})

describe("writeAuditEntry", () => {
  test("inserts the built row through the executor it is given", async () => {
    const inserted: unknown[] = []
    const transaction = makeExecutor(async (row) => {
      inserted.push(row)
    })

    await writeAuditEntry(transaction.executor, "auth.login.failed", {
      actor: { type: "anonymous" },
      target: { type: "user", id: "00000000-0000-4000-8000-000000000001" },
      metadata: { stage: "password" }
    })

    expect(transaction.insert).toHaveBeenCalledWith("auditLogsTable")
    expect(inserted).toEqual([
      expect.objectContaining({
        event: "auth.login.failed",
        actorType: "anonymous",
        actorId: null,
        targetEntityType: "user",
        metadata: { stage: "password" }
      })
    ])
  })

  test("throws when the insert fails", async () => {
    const transaction = makeExecutor(async () => {
      throw new Error("DB down")
    })

    await expect(
      writeAuditEntry(transaction.executor, "auth.password.changed", {
        actor: { type: "anonymous" }
      })
    ).rejects.toThrow("DB down")
  })

  test("throws before inserting when the metadata is refused", async () => {
    const transaction = makeExecutor(async () => undefined)

    await expect(
      writeAuditEntry(transaction.executor, "invoice.overdue", {
        actor: {
          type: "system",
          name: "invoice.overdue.sweep",
          onBehalfOfUserId: null,
          authMethod: "none"
        },
        metadata: { clientId: null, daysOverdue: 1.5 }
      })
    ).rejects.toThrow("is not a safe integer")
    expect(transaction.insert).not.toHaveBeenCalled()
  })
})

describe("writeAuditEntryBestEffort", () => {
  test("resolves, logs and counts the failure when the insert fails", async () => {
    mocks.insert.mockReturnValue({ values: vi.fn().mockRejectedValue(new Error("DB down")) })

    await expect(
      writeAuditEntryBestEffort("auth.password.changed", { actor: { type: "anonymous" } })
    ).resolves.toBeUndefined()
    await writeAuditEntryBestEffort("auth.password.changed", { actor: { type: "anonymous" } })

    expect(mocks.loggerError).toHaveBeenCalledTimes(2)
    expect(await readAuditWriteFailureCount()).toBe(2)
  })

  test("counts nothing when the insert succeeds", async () => {
    mocks.insert.mockReturnValue({ values: vi.fn().mockResolvedValue(undefined) })

    await writeAuditEntryBestEffort("auth.password.changed", { actor: { type: "anonymous" } })

    expect(await readAuditWriteFailureCount()).toBe(0)
  })

  test("still resolves when the failure cannot be counted either", async () => {
    mocks.insert.mockReturnValue({ values: vi.fn().mockRejectedValue(new Error("DB down")) })
    mocks.redis.incr.mockRejectedValueOnce(new Error("Redis down"))

    await expect(
      writeAuditEntryBestEffort("auth.password.changed", { actor: { type: "anonymous" } })
    ).resolves.toBeUndefined()
    expect(mocks.loggerWarn).toHaveBeenCalledOnce()
  })
})
