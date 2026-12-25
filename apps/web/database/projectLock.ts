import { eq, inArray, or } from "drizzle-orm"

import { type database } from "./index"
import { clients, projects, settings } from "./schema"

type Transaction = Parameters<Parameters<typeof database.transaction>[0]>[0]

export type LockedProject = {
  status: "locked"
  project: {
    id: string
    currency: string
    hourlyRateCents: number | null
    deletedAt: Date | null
  }
  client: { currency: string; defaultHourlyRateCents: number | null }
  settings: { currency: string; defaultHourlyRateCents: number | null }
}

export type ProjectLock = LockedProject | { status: "notFound" } | { status: "moved" }

// For a write that stores an amount in the currency of a project or a rate that the project
// inherits. `FOR SHARE` keeps the currencies and the rates as they are read here until that write
// commits, so a rate read in euros is not stored on a project that became yen in between, and it
// lets two such writes run side by side.
//
// A transaction that locks more than one of these tables has to take them in the order settings,
// client, project, task, and any time entry after them, or two of them could wait for each other.
// The client therefore comes before the project that names it. A project that moved to another
// client in between is reported, because locking the new client now would break the order. A
// transaction whose writes reach them in another order, as deletes do that take children before
// their parents, locks them all first (`lockClientsAndProjects`).
//
// It is here and not in the projects feature because tasks and time tracking both need it, and
// time tracking reaching the `server.ts` of projects would close an import cycle through billing.
export async function lockProject(
  transaction: Transaction,
  projectId: string
): Promise<ProjectLock> {
  const [settingsRow] = await transaction
    .select({
      currency: settings.defaultCurrency,
      defaultHourlyRateCents: settings.defaultHourlyRateCents
    })
    .from(settings)
    .limit(1)
    .for("share")

  const [named] = await transaction
    .select({ clientId: projects.clientId })
    .from(projects)
    .where(eq(projects.id, projectId))

  if (!named) return { status: "notFound" }

  const [client] = await transaction
    .select({
      currency: clients.currency,
      defaultHourlyRateCents: clients.defaultHourlyRateCents
    })
    .from(clients)
    .where(eq(clients.id, named.clientId))
    .for("share")

  const [project] = await transaction
    .select({
      id: projects.id,
      clientId: projects.clientId,
      currency: projects.currency,
      hourlyRateCents: projects.hourlyRateCents,
      deletedAt: projects.deletedAt
    })
    .from(projects)
    .where(eq(projects.id, projectId))
    .for("share")

  if (!client || !project) return { status: "notFound" }

  if (project.clientId !== named.clientId) return { status: "moved" }

  const defaults = settingsRow ?? { currency: "EUR", defaultHourlyRateCents: null }

  return {
    status: "locked",
    project: {
      id: project.id,
      currency: project.currency,
      hourlyRateCents: project.hourlyRateCents,
      deletedAt: project.deletedAt
    },
    client: {
      currency: client.currency ?? defaults.currency,
      defaultHourlyRateCents: client.defaultHourlyRateCents
    },
    settings: defaults
  }
}

type ClientsAndProjects = { clientIds: string[]; projectIds?: string[] }

// Locks the clients, all of their projects and the projects named besides them, in the order that
// `lockProject` states and by id within each table, and returns the ids of the projects. "update"
// is for a transaction that deletes them, and "share" for one that bills their time.
export async function lockClientsAndProjects(
  transaction: Transaction,
  { clientIds, projectIds = [] }: ClientsAndProjects,
  strength: "share" | "update"
): Promise<string[]> {
  await transaction
    .select({ id: clients.id })
    .from(clients)
    .where(inArray(clients.id, clientIds))
    .orderBy(clients.id)
    .for(strength)

  const locked = await transaction
    .select({ id: projects.id })
    .from(projects)
    .where(or(inArray(projects.clientId, clientIds), inArray(projects.id, projectIds)))
    .orderBy(projects.id)
    .for(strength)

  return locked.map((project) => project.id)
}
