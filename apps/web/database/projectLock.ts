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

// `currency` is the one the client is in: its own, or the default one when it has none.
export type LockedClient = { id: string; currency: string; deletedAt: Date | null }

export type ProjectEditLock =
  | { status: "locked"; project: typeof projects.$inferSelect; client: LockedClient | null }
  | { status: "notFound" }
  | { status: "moved" }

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
// Several rows of one table are locked by id, for the same reason. An UPDATE of several rows locks
// them in whatever order it reads them, so a SELECT ordered by id has to lock them before it.
//
// It is here and not in the projects feature because tasks and time tracking both need it, and
// time tracking reaching the `server.ts` of projects would close an import cycle through billing.
export async function lockProject(
  transaction: Transaction,
  projectId: string
): Promise<ProjectLock> {
  const defaults = await lockSettings(transaction)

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

// For a write that gives a project the currency of its client, or that changes this currency.
// "share" keeps the currency as it is read here until the project is written. "no key update" is
// for the change: it waits for every write that read the currency, and still lets through the
// documents that only refer to the client.
export async function lockClients(
  transaction: Transaction,
  clientIds: string[],
  strength: "share" | "no key update"
): Promise<LockedClient[]> {
  const defaults = await lockSettings(transaction)

  const locked = await transaction
    .select({ id: clients.id, currency: clients.currency, deletedAt: clients.deletedAt })
    .from(clients)
    .where(inArray(clients.id, clientIds))
    .orderBy(clients.id)
    .for(strength)

  return locked.map((client) => ({ ...client, currency: client.currency ?? defaults.currency }))
}

// For an edit of a project, which may move it to the client named here. The project is locked
// against `lockProject`, so all the time logged on it is there to be found, and none is added until
// the edit commits. Both clients are held, because the project can only be locked after them.
export async function lockProjectToEdit(
  transaction: Transaction,
  { projectId, clientId }: { projectId: string; clientId: string }
): Promise<ProjectEditLock> {
  const [named] = await transaction
    .select({ clientId: projects.clientId })
    .from(projects)
    .where(eq(projects.id, projectId))

  if (!named) return { status: "notFound" }

  const lockedClients = await lockClients(transaction, [named.clientId, clientId], "share")

  const [project] = await transaction
    .select()
    .from(projects)
    .where(eq(projects.id, projectId))
    .for("update")

  if (!project) return { status: "notFound" }

  if (project.clientId !== named.clientId) return { status: "moved" }

  return {
    status: "locked",
    project,
    client: lockedClients.find((client) => client.id === clientId) ?? null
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

async function lockSettings(transaction: Transaction): Promise<LockedProject["settings"]> {
  const [settingsRow] = await transaction
    .select({
      currency: settings.defaultCurrency,
      defaultHourlyRateCents: settings.defaultHourlyRateCents
    })
    .from(settings)
    .limit(1)
    .for("share")

  return settingsRow ?? { currency: "EUR", defaultHourlyRateCents: null }
}
