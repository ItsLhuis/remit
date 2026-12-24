import { eq, isNotNull, isNull } from "drizzle-orm"

import { beforeEach, describe, expect, test, vi } from "vitest"

import { auditLogs, clients } from "@/database/schema"

import { makeClient, makeSettings, makeUser } from "@/tests/factories"
import { database } from "@/tests/integration/database"
import { toStoredAmount } from "@/tests/support/storedAmount"

const mocks = vi.hoisted(() => ({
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
  getCurrentRole: mocks.getCurrentRole
}))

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

const ownerId = "00000000-0000-4000-8000-000000000401"
const ownerSessionId = "session-clients-owner"
const ownerEmail = "owner-clients@example.com"

const validClient = {
  name: "Acme Studio",
  email: "billing@example.com",
  phone: "+15550100",
  currency: "EUR",
  locale: "pt-PT",
  taxId: "VAT123",
  addressLine1: "1 Main Street",
  addressLine2: "",
  city: "Portland",
  state: "OR",
  postalCode: "97201",
  country: "US",
  notes: "Confidential renewal terms",
  website: "https://example.com",
  defaultHourlyRate: "85.00"
}

describe("client mutations", () => {
  beforeEach(async () => {
    vi.clearAllMocks()

    await makeUser({ id: ownerId, email: ownerEmail })

    mocks.headers.mockResolvedValue(
      new Headers({
        "user-agent": "Vitest",
        "x-forwarded-for": "203.0.113.50, 198.51.100.2"
      })
    )
    mocks.getSession.mockResolvedValue({
      session: { id: ownerSessionId },
      user: { id: ownerId, email: ownerEmail }
    })
    mocks.getCurrentRole.mockResolvedValue("owner")
  })

  test("creates a client and audits only non-sensitive field metadata", async () => {
    const { createClient } = await import("../mutations")

    const result = await createClient(validClient)
    const [clientRow] = await database.select().from(clients)
    const auditRows = await database.select().from(auditLogs)

    expect(result).toEqual({
      data: {
        client: expect.objectContaining({
          name: "Acme Studio",
          email: "billing@example.com",
          notes: "Confidential renewal terms"
        })
      }
    })
    expect(clientRow).toEqual(
      expect.objectContaining({
        name: "Acme Studio",
        email: "billing@example.com",
        deletedAt: null
      })
    )
    expect(auditRows[0]?.event).toBe("client.created")
    expect(auditRows[0]?.targetEntityType).toBe("client")
    expect(auditRows[0]).toMatchObject({
      actorType: "user",
      actorId: ownerId,
      sessionId: ownerSessionId,
      actorRoles: ["owner"]
    })
    expect(JSON.stringify(auditRows[0]?.metadata)).not.toContain("Confidential renewal terms")
    expect(JSON.stringify(auditRows[0]?.metadata)).not.toContain("notes")
    expect(mocks.emit).toHaveBeenCalledWith("client.created", {
      clientId: clientRow?.id,
      userId: ownerId
    })
  })

  test("updates a client without writing notes to audit metadata", async () => {
    const { updateClient } = await import("../mutations")

    const existingClient = await makeClient({
      name: "Old Name",
      email: "old@example.com",
      currency: "EUR",
      notes: "Old confidential note"
    })

    const result = await updateClient({
      ...validClient,
      id: existingClient.id,
      name: "Updated Name",
      notes: "New confidential note"
    })
    const [clientRow] = await database
      .select()
      .from(clients)
      .where(eq(clients.id, existingClient.id))
    const auditRows = await database.select().from(auditLogs)

    expect(result).toEqual({
      data: {
        client: expect.objectContaining({
          id: existingClient.id,
          name: "Updated Name",
          notes: "New confidential note"
        })
      }
    })
    expect(clientRow?.name).toBe("Updated Name")
    expect(clientRow?.notes).toBe("New confidential note")
    expect(auditRows[0]?.event).toBe("client.updated")
    expect(JSON.stringify(auditRows[0]?.metadata)).not.toContain("New confidential note")
    expect(JSON.stringify(auditRows[0]?.metadata)).not.toContain("notes")
    expect(mocks.emit).toHaveBeenCalledWith(
      "client.updated",
      expect.objectContaining({
        clientId: existingClient.id,
        userId: ownerId
      })
    )
  })

  test("soft deletes a client and hides it from normal list queries", async () => {
    const { softDeleteClient } = await import("../trashMutations")
    const { listClients } = await import("../queries")
    const { parseClientListQuery } = await import("../schemas")

    const existingClient = await makeClient({ name: "Delete Me", email: "delete@example.com" })

    const result = await softDeleteClient({ id: existingClient.id })
    const deletedRows = await database.select().from(clients).where(isNotNull(clients.deletedAt))
    const activeRows = await database.select().from(clients).where(isNull(clients.deletedAt))
    const list = await listClients(parseClientListQuery({}))
    const auditRows = await database.select().from(auditLogs)

    expect(result).toEqual({ data: { id: existingClient.id } })
    expect(deletedRows).toEqual([expect.objectContaining({ id: existingClient.id })])
    expect(activeRows).toHaveLength(0)
    expect(list.rows).toHaveLength(0)
    expect(auditRows[0]?.event).toBe("client.deleted")
    expect(JSON.stringify(auditRows[0]?.metadata)).not.toContain("notes")
    expect(mocks.emit).toHaveBeenCalledWith("client.deleted", {
      clientId: existingClient.id,
      userId: ownerId
    })
  })

  test("stores a chosen formatting locale and clears it back to the instance default", async () => {
    const { createClient, updateClient } = await import("../mutations")

    const created = await createClient(validClient)

    if ("error" in created) throw new Error(created.error)

    const [stored] = await database.select().from(clients)
    const cleared = await updateClient({ ...validClient, id: created.data.client.id, locale: "" })
    const [afterClear] = await database.select().from(clients)

    expect(stored?.locale).toBe("pt-PT")
    expect(cleared).toEqual({ data: { client: expect.objectContaining({ locale: "" }) } })
    expect(afterClear?.locale).toBeNull()
  })

  test("refuses a locale outside the formatting list", async () => {
    const { createClient } = await import("../mutations")

    const result = await createClient({ ...validClient, locale: "pt_PT" })

    expect(result).toEqual({ error: "Choose a formatting locale from the list." })
  })

  test.each([
    ["BGN", "BGN is not available, select another currency"],
    ["CHE", "CHE is not available, select another currency"],
    ["XAU", "Select a valid ISO 4217 currency."],
    ["ZZZ", "Select a valid ISO 4217 currency."]
  ])("refuses a new client in %s", async (currency, message) => {
    const { createClient } = await import("../mutations")

    const result = await createClient({ ...validClient, currency })
    const clientRows = await database.select().from(clients)

    expect(result).toEqual({ error: message })
    expect(clientRows).toEqual([])
  })

  test("saves a new phone number for a client whose currency was withdrawn", async () => {
    const { updateClient } = await import("../mutations")

    const existingClient = await makeClient({ currency: "BGN", phone: "+359888100100" })

    const result = await updateClient({
      ...validClient,
      id: existingClient.id,
      currency: "BGN",
      phone: "+359888200200"
    })
    const [clientRow] = await database.select().from(clients)

    expect("data" in result).toBe(true)
    expect(clientRow).toMatchObject({ currency: "BGN", phone: "+359888200200" })
  })

  test.each([
    ["EUR", "BGN", "BGN is not available, select another currency"],
    ["BGN", "EEK", "EEK is not available, select another currency"],
    ["EUR", "ZZZ", "Select a valid ISO 4217 currency."]
  ])("refuses to move a client from %s to %s", async (held, currency, message) => {
    const { updateClient } = await import("../mutations")

    const existingClient = await makeClient({ currency: held })

    const result = await updateClient({ ...validClient, id: existingClient.id, currency })
    const [clientRow] = await database.select().from(clients)

    expect(result).toEqual({ error: message })
    expect(clientRow).toMatchObject({ currency: held, name: existingClient.name })
  })

  test("stores the currency the form shows for a client that followed the default", async () => {
    const { updateClient } = await import("../mutations")
    const { getClientForEdit } = await import("../queries")

    await makeSettings({ defaultCurrency: "USD" })
    const existingClient = await makeClient({ currency: null })
    const form = await getClientForEdit({ id: existingClient.id })

    const result = await updateClient({ ...form, phone: "+15550199" })
    const [clientRow] = await database.select().from(clients)

    expect("data" in result).toBe(true)
    expect(clientRow).toMatchObject({ currency: "USD", phone: "+15550199" })
  })

  test.each([
    { currency: "JPY", typed: "500" },
    { currency: "KWD", typed: "1.250" }
  ])("stores a rate of $typed in $currency and shows it again", async ({ currency, typed }) => {
    const { createClient } = await import("../mutations")
    const { getClientForEdit } = await import("../queries")

    const created = await createClient({ ...validClient, currency, defaultHourlyRate: typed })
    const [clientRow] = await database.select().from(clients)
    const form = await getClientForEdit({ id: clientRow?.id })

    expect(created).toEqual({
      data: { client: expect.objectContaining({ defaultHourlyRate: typed }) }
    })
    expect(form?.defaultHourlyRate).toBe(typed)
    expect(clientRow?.defaultHourlyRateCents).toBe(toStoredAmount(typed, currency))
  })

  test("shows the rate of a client with no currency in the default one", async () => {
    const { getClientForEdit } = await import("../queries")

    await makeSettings({ defaultCurrency: "JPY" })
    const existingClient = await makeClient({
      currency: null,
      defaultHourlyRateCents: toStoredAmount("500", "JPY")
    })

    const form = await getClientForEdit({ id: existingClient.id })

    expect(form).toMatchObject({ currency: "JPY", defaultHourlyRate: "500" })
  })

  // A rate that cannot be stored would otherwise read as none, and time would be logged at the rate
  // of the instance.
  test.each([
    { rate: "12.345", message: "Amounts in EUR can have at most 2 decimals" },
    { rate: "90071992547409.92", message: "This amount is too large" },
    { rate: "99999999999999999999", message: "This amount is too large" }
  ])("refuses a rate of $rate and changes nothing", async ({ rate, message }) => {
    const { createClient, updateClient } = await import("../mutations")

    const existingClient = await makeClient({ defaultHourlyRateCents: 8500 })
    const input = { ...validClient, defaultHourlyRate: rate }

    const created = await createClient(input)
    const updated = await updateClient({ ...input, id: existingClient.id })

    expect(created).toEqual({ error: message })
    expect(updated).toEqual({ error: message })
    expect(await database.select().from(clients)).toEqual([existingClient])
    expect(await database.select().from(auditLogs)).toEqual([])
    expect(mocks.loggerError).not.toHaveBeenCalled()
  })

  test("asks a client that followed a withdrawn default for another currency", async () => {
    const { updateClient } = await import("../mutations")

    await makeSettings({ defaultCurrency: "BGN" })
    const existingClient = await makeClient({ currency: null, phone: "+359888100100" })
    const input = { ...validClient, id: existingClient.id, phone: "+359888200200" }

    const refused = await updateClient({ ...input, currency: "BGN" })
    const [afterRefusal] = await database.select().from(clients)
    const saved = await updateClient({ ...input, currency: "EUR" })
    const [afterSave] = await database.select().from(clients)

    expect(refused).toEqual({ error: "BGN is not available, select another currency" })
    expect(afterRefusal).toMatchObject({ currency: null, phone: "+359888100100" })
    expect("data" in saved).toBe(true)
    expect(afterSave).toMatchObject({ currency: "EUR", phone: "+359888200200" })
  })

  test("names the operation that failed when a create or a delete breaks", async () => {
    const { createClient } = await import("../mutations")
    const { softDeleteClient } = await import("../trashMutations")

    const existingClient = await makeClient()
    mocks.emit.mockRejectedValueOnce(new Error("bus down"))
    mocks.emit.mockRejectedValueOnce(new Error("bus down"))

    const created = await createClient(validClient)
    const deleted = await softDeleteClient({ id: existingClient.id })

    expect(created).toEqual({ error: "Failed to create client" })
    expect(deleted).toEqual({ error: "Failed to delete client" })
  })

  test("prevents assistants from deleting clients", async () => {
    const { softDeleteClient } = await import("../trashMutations")

    const existingClient = await makeClient({ name: "Keep Me", email: "keep@example.com" })
    mocks.getCurrentRole.mockResolvedValueOnce("assistant")

    const result = await softDeleteClient({ id: existingClient.id })
    const activeRows = await database.select().from(clients).where(isNull(clients.deletedAt))

    expect(result).toEqual({ error: "You do not have permission to do that" })
    expect(activeRows).toHaveLength(1)
  })
})
