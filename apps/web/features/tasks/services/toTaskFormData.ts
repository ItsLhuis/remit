import { formatCentsForInput } from "@remit/core"

import { type TaskFormData, type TaskItem } from "../types"

export function toTaskFormData(task: TaskItem): TaskFormData {
  return {
    id: task.id,
    title: task.title,
    description: task.description,
    status: task.status,
    priority: task.priority,
    dueDate: task.dueAt ? task.dueAt.toISOString().slice(0, 10) : "",
    hourlyRate: formatCentsForInput(task.hourlyRateCents, task.currency)
  }
}
