import { formatCentsForInput } from "@remit/core"

import { type ProjectDetail, type ProjectFormData } from "../types"

function toDateInput(date: Date | null): string {
  return date ? date.toISOString().slice(0, 10) : ""
}

export function toProjectFormData(project: ProjectDetail): ProjectFormData {
  return {
    id: project.id,
    clientId: project.clientId,
    currency: project.currency,
    name: project.name,
    budget: formatCentsForInput(project.budgetCents, project.currency),
    hourlyRate: formatCentsForInput(project.hourlyRateCents, project.currency),
    startDate: toDateInput(project.startDate),
    endDate: toDateInput(project.endDate),
    description: project.description
  }
}
