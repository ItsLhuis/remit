import { formatCentsForInput } from "@remit/core"

import { type TimeEntryFormData, type TimeEntryListItem } from "../types"

// Null for a timer that is still running: it has no end to put in the form, and `updateTimeEntry`
// refuses it.
export function toTimeEntryFormData(entry: TimeEntryListItem): TimeEntryFormData | null {
  if (!entry.endedAt) return null

  return {
    id: entry.id,
    projectId: entry.projectId,
    taskId: entry.taskId ?? "",
    description: entry.description,
    startedAt: entry.startedAt.toISOString(),
    endedAt: entry.endedAt.toISOString(),
    billable: entry.billable,
    hourlyRate: formatCentsForInput(entry.hourlyRateOverrideCents, entry.currency)
  }
}
