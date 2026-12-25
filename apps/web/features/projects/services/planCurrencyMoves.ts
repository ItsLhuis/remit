import { rescaleAmount, UnsafeAmountError } from "@remit/core"

type MovedProject = {
  name: string
  currency: string
  deletedAt: Date | null
}

export type RatedTask = {
  id: string
  title: string
  hourlyRateCents: number | null
  deletedAt: Date | null
}

export type MovableProject = MovedProject & {
  id: string
  budgetCents: number | null
  hourlyRateCents: number | null
  // Any time entry, billed or not and in the trash or not.
  hasTime: boolean
  tasks: RatedTask[]
}

// Names the record that holds the amount, and what has to be restored before a person can reach it.
export type InconvertibleAmount = {
  restore: "project" | "task" | null
  project: string
} & ({ kind: "budget" } | { kind: "projectRate" } | { kind: "taskRate"; task: string })

export type TaskRateMove = { id: string; hourlyRateCents: number }

export type TaskRatePlan =
  | { outcome: "convertible"; taskRates: TaskRateMove[] }
  | { outcome: "inconvertible"; amount: InconvertibleAmount }

export type ProjectCurrencyMove = {
  id: string
  budgetCents: number | null
  hourlyRateCents: number | null
  changedFields: string[]
  taskRates: TaskRateMove[]
}

export type CurrencyMovePlan =
  | { outcome: "convertible"; moves: ProjectCurrencyMove[] }
  | { outcome: "inconvertible"; amount: InconvertibleAmount }

const MOVED_FIELDS = ["currency", "budgetCents", "hourlyRateCents"] as const

// Which projects of a client take its new currency, and what their amounts become. Logged time is
// worth what it was logged at, so a project with any keeps its currency. The others keep every
// number that was typed, read in their own currency and not in the client's old one, which can
// differ. One number that cannot be kept refuses them all.
export function planCurrencyMoves(projects: MovableProject[], currency: string): CurrencyMovePlan {
  const moves: ProjectCurrencyMove[] = []

  for (const project of projects) {
    if (project.hasTime || project.currency === currency) continue

    const conversion = { from: project.currency, to: currency }
    const named = {
      project: project.name,
      restore: project.deletedAt ? ("project" as const) : null
    }

    const budgetCents = rescale(project.budgetCents, conversion)

    if (budgetCents === undefined) {
      return { outcome: "inconvertible", amount: { ...named, kind: "budget" } }
    }

    const hourlyRateCents = rescale(project.hourlyRateCents, conversion)

    if (hourlyRateCents === undefined) {
      return { outcome: "inconvertible", amount: { ...named, kind: "projectRate" } }
    }

    const rates = planTaskRates(project, project.tasks, currency)

    if (rates.outcome === "inconvertible") return rates

    const moved = { currency, budgetCents, hourlyRateCents }

    moves.push({
      id: project.id,
      budgetCents,
      hourlyRateCents,
      changedFields: MOVED_FIELDS.filter((field) => moved[field] !== project[field]),
      taskRates: rates.taskRates
    })
  }

  return { outcome: "convertible", moves }
}

// Holds only the tasks whose stored rate changes. Between currencies with the same scale none does.
export function planTaskRates(
  project: MovedProject,
  tasks: RatedTask[],
  currency: string
): TaskRatePlan {
  const taskRates: TaskRateMove[] = []

  for (const task of tasks) {
    const hourlyRateCents = rescale(task.hourlyRateCents, { from: project.currency, to: currency })

    if (hourlyRateCents === undefined) {
      return {
        outcome: "inconvertible",
        amount: {
          kind: "taskRate",
          task: task.title,
          project: project.name,
          restore: getTrashedRecord(project, task)
        }
      }
    }

    if (hourlyRateCents !== null && hourlyRateCents !== task.hourlyRateCents) {
      taskRates.push({ id: task.id, hourlyRateCents })
    }
  }

  return { outcome: "convertible", taskRates }
}

// The project first, because a task cannot be restored while its project is in the trash.
function getTrashedRecord(project: MovedProject, task: RatedTask): "project" | "task" | null {
  if (project.deletedAt) return "project"

  return task.deletedAt ? "task" : null
}

// Null is an amount that is not set, and `undefined` one whose number the other currency cannot
// hold, because it has too many decimals or would be outside the safe integer range.
function rescale(
  amount: number | null,
  conversion: { from: string; to: string }
): number | null | undefined {
  if (amount === null) return null

  try {
    return rescaleAmount(amount, conversion) ?? undefined
  } catch (error) {
    if (error instanceof UnsafeAmountError) return undefined

    throw error
  }
}
