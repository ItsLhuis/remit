import { beforeEach, expect, test, vi } from "vitest"

import { auditLogs } from "@/database/schema"

import {
  makeClient,
  makeInvoice,
  makeLineItem,
  makeProject,
  makeSettings,
  makeTaxRate,
  makeUser
} from "@/tests/factories"
import { database } from "@/tests/integration/database"

const mocks = vi.hoisted(() => ({
  getCurrentRole: vi.fn(),
  getSession: vi.fn(),
  headers: vi.fn()
}))

vi.mock("next/headers", () => ({
  headers: mocks.headers
}))

vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: mocks.getSession } }
}))

vi.mock("@/lib/auth/session", () => ({
  getCurrentRole: mocks.getCurrentRole
}))

vi.mock("@/lib/logger", () => ({
  logger: {
    error: vi.fn(),
    fatal: vi.fn(),
    info: vi.fn(),
    warn: vi.fn()
  }
}))

const accountantId = "00000000-0000-4000-8000-0000000006d1"
const accountantSessionId = "session-reports-accountant"

beforeEach(async () => {
  vi.clearAllMocks()

  await makeUser({ id: accountantId, email: "accountant-report@example.com", name: "Ada Books" })

  mocks.headers.mockResolvedValue(new Headers({ "user-agent": "Vitest" }))
  mocks.getSession.mockResolvedValue({
    session: { id: accountantSessionId },
    user: { id: accountantId, name: "Ada Books" }
  })
  mocks.getCurrentRole.mockResolvedValue("accountant")
})

test("records a CSV export as the signed-in user with the filters that actually ran", async () => {
  const client = await makeClient({ name: "Aurora" })
  const project = await makeProject({ clientId: client.id })
  const { exportReportCsv } = await import("../mutations")

  const result = await exportReportCsv({
    report: "revenueByClient",
    from: new Date("2026-01-01T00:00:00.000Z"),
    to: new Date("2026-03-31T00:00:00.000Z"),
    clientId: client.id,
    projectId: project.id,
    taxRateId: null
  })

  if ("error" in result) throw new Error(result.error)

  const [entry] = await database.select().from(auditLogs)

  expect(entry).toMatchObject({
    event: "report.exported",
    actorType: "user",
    actorId: accountantId,
    sessionId: accountantSessionId,
    actorRoles: ["accountant"],
    targetEntityType: "report",
    targetEntityId: null,
    metadata: {
      report: "revenueByClient",
      rowCount: result.data.rowCount,
      filters: {
        from: "2026-01-01T00:00:00.000Z",
        to: "2026-03-31T00:00:00.000Z",
        clientId: client.id,
        projectId: null,
        taxRateId: null
      }
    }
  })
})

// The rate is a label to read, and the amounts are values a spreadsheet sums.
test("writes a tax rate in the instance's number format and amounts with a point", async () => {
  await makeSettings({ defaultLocale: "de-DE" })

  const taxRate = await makeTaxRate({ name: "QST", percentage: "9.975" })
  const invoice = await makeInvoice({
    status: "sent",
    currency: "EUR",
    issueDate: new Date("2026-03-15T00:00:00.000Z")
  })
  const { exportReportCsv } = await import("../mutations")

  await makeLineItem({
    invoiceId: invoice.id,
    taxRateId: taxRate.id,
    taxPercentageSnapshot: "9.975",
    taxAmountCents: 998,
    totalCents: 10_998
  })

  const result = await exportReportCsv({
    report: "taxSummary",
    from: null,
    to: null,
    clientId: null,
    projectId: null,
    taxRateId: null
  })

  if ("error" in result) throw new Error(result.error)

  expect(result.data.csv).toContain('QST,"9,975%",EUR,100.00,9.98,0.00,0.00,9.98')
})
