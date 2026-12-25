import { expect, test } from "vitest"

import { toStoredAmount } from "@/tests/support/storedAmount"

import { type TaskItem } from "../../types"
import { toTaskFormData } from "../toTaskFormData"

function makeTaskItem(overrides: Partial<TaskItem> = {}): TaskItem {
  return {
    id: "task-1",
    projectId: "project-1",
    title: "Wireframes",
    description: "Home and pricing pages",
    status: "in_progress",
    priority: "high",
    dueAt: new Date(Date.UTC(2026, 2, 9)),
    completedAt: null,
    position: 1000,
    hourlyRateCents: toStoredAmount("95", "EUR"),
    currency: "EUR",
    createdAt: new Date(Date.UTC(2026, 2, 1)),
    updatedAt: new Date(Date.UTC(2026, 2, 1)),
    ...overrides
  }
}

test("fills the form with the rate as a decimal input string and the due date as a calendar day", () => {
  const formData = toTaskFormData(makeTaskItem())

  expect(formData).toEqual({
    id: "task-1",
    title: "Wireframes",
    description: "Home and pricing pages",
    status: "in_progress",
    priority: "high",
    dueDate: "2026-03-09",
    hourlyRate: "95.00"
  })
})

test.each([
  { currency: "JPY", shown: "500" },
  { currency: "KWD", shown: "1.250" }
])("shows a rate in $currency as $shown", ({ currency, shown }) => {
  const formData = toTaskFormData(
    makeTaskItem({ currency, hourlyRateCents: toStoredAmount(shown, currency) })
  )

  expect(formData.hourlyRate).toBe(shown)
})

test("leaves an unset rate and due date blank", () => {
  const formData = toTaskFormData(makeTaskItem({ hourlyRateCents: null, dueAt: null }))

  expect(formData).toMatchObject({ dueDate: "", hourlyRate: "" })
})
