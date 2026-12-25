import { expect, test } from "vitest"

import { toStoredAmount } from "@/tests/support/storedAmount"

import { type TimeEntryListItem } from "../../types"
import { toTimeEntryFormData } from "../toTimeEntryFormData"

function makeListItem(overrides: Partial<TimeEntryListItem> = {}): TimeEntryListItem {
  return {
    id: "entry-1",
    clientId: "client-1",
    projectId: "project-1",
    projectName: "Brand refresh",
    clientName: "Acme",
    taskId: "task-1",
    taskTitle: "Wireframes",
    description: "Pairing",
    startedAt: new Date("2026-08-05T09:00:00.000Z"),
    endedAt: new Date("2026-08-05T10:00:00.000Z"),
    durationSeconds: 3600,
    billable: true,
    hourlyRateOverrideCents: toStoredAmount("80", "EUR"),
    hourlyRateSnapshotCents: toStoredAmount("80", "EUR"),
    amountCents: toStoredAmount("80", "EUR"),
    currency: "EUR",
    source: "manual",
    invoicedInId: null,
    deletedAt: null,
    ...overrides
  }
}

test("fills the form with the rate as a decimal input string and the times as instants", () => {
  const formData = toTimeEntryFormData(makeListItem())

  expect(formData).toEqual({
    id: "entry-1",
    projectId: "project-1",
    taskId: "task-1",
    description: "Pairing",
    startedAt: "2026-08-05T09:00:00.000Z",
    endedAt: "2026-08-05T10:00:00.000Z",
    billable: true,
    hourlyRate: "80.00"
  })
})

test.each([
  { currency: "JPY", shown: "500" },
  { currency: "KWD", shown: "1.250" }
])("shows a rate in $currency as $shown", ({ currency, shown }) => {
  const formData = toTimeEntryFormData(
    makeListItem({ currency, hourlyRateOverrideCents: toStoredAmount(shown, currency) })
  )

  expect(formData?.hourlyRate).toBe(shown)
})

test("leaves the rate blank when it was inherited, and the task blank when there is none", () => {
  const formData = toTimeEntryFormData(
    makeListItem({ hourlyRateOverrideCents: null, taskId: null })
  )

  expect(formData).toMatchObject({ hourlyRate: "", taskId: "" })
})

test("gives no form for a timer that is still running", () => {
  const formData = toTimeEntryFormData(makeListItem({ endedAt: null, durationSeconds: null }))

  expect(formData).toBeNull()
})
