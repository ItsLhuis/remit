import { beforeEach, expect, test, vi } from "vitest"

import { timeEntries } from "@/database/schema"

import { makeTimeEntry, makeUser } from "@/tests/factories"
import { database } from "@/tests/integration/database"

const mocks = vi.hoisted(() => ({
  auditInsertFailure: vi.fn(),
  emit: vi.fn(),
  getCurrentRole: vi.fn(),
  getSession: vi.fn(),
  headers: vi.fn(),
  loggerError: vi.fn(),
  revalidatePath: vi.fn()
}))

vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath
}))

vi.mock("next/headers", () => ({
  headers: mocks.headers
}))

vi.mock("@/lib/auth", () => ({
  auth: {
    api: {
      getSession: mocks.getSession
    }
  }
}))

vi.mock("@/lib/auth/session", () => ({
  getCurrentRole: mocks.getCurrentRole,
  getSession: mocks.getSession
}))

vi.mock("@/lib/audit", async () => {
  const actual = await vi.importActual<typeof import("@/lib/audit")>("@/lib/audit")

  return {
    ...actual,
    writeAuditEntry: async (...args: Parameters<typeof actual.writeAuditEntry>) => {
      mocks.auditInsertFailure()

      await actual.writeAuditEntry(...args)
    }
  }
})

vi.mock("@/lib/events", () => ({
  emit: mocks.emit
}))

vi.mock("@/lib/logger", () => ({
  logger: {
    error: mocks.loggerError,
    fatal: vi.fn(),
    warn: vi.fn()
  }
}))

const ownerId = "00000000-0000-4000-8000-000000000b71"
const ownerSessionId = "session-time-audit-owner"
const ownerEmail = "owner-time-audit@example.com"

function timerInput(projectId: string) {
  return { projectId, taskId: "", description: "Kickoff", billable: true, hourlyRate: "" }
}

function manualInput(projectId: string) {
  return {
    ...timerInput(projectId),
    startedAt: "2026-08-05T09:00:00.000Z",
    endedAt: "2026-08-05T10:30:00.000Z"
  }
}

beforeEach(async () => {
  vi.clearAllMocks()

  await makeUser({ id: ownerId, email: ownerEmail })

  mocks.headers.mockResolvedValue(new Headers({ "user-agent": "Vitest" }))
  mocks.getSession.mockResolvedValue({
    session: { id: ownerSessionId },
    user: { id: ownerId, email: ownerEmail }
  })
  mocks.getCurrentRole.mockResolvedValue("owner")
})

test("changes no time when its audit entry cannot be written", async () => {
  const { createManualTimeEntry, softDeleteTimeEntry, startTimer, updateTimeEntry } =
    await import("../mutations")

  const entry = await makeTimeEntry()

  mocks.auditInsertFailure.mockImplementation(() => {
    throw new Error("audit insert refused")
  })

  const results = [
    await createManualTimeEntry(manualInput(entry.projectId)),
    await updateTimeEntry({ ...manualInput(entry.projectId), id: entry.id }),
    await startTimer(timerInput(entry.projectId)),
    await softDeleteTimeEntry({ id: entry.id })
  ]

  expect(results).toEqual([
    { error: "Failed to save the time entry" },
    { error: "Failed to save the time entry" },
    { error: "Failed to save the time entry" },
    { error: "Failed to delete the time entry" }
  ])
  expect(await database.select().from(timeEntries)).toEqual([entry])
  expect(mocks.emit).not.toHaveBeenCalled()
})
