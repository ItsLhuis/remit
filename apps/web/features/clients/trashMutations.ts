"use server"

import { revalidatePath } from "next/cache"

import { and, eq, isNotNull, isNull } from "drizzle-orm"

import { t } from "@/lib/i18n/server"

import { writeAuditEntryBestEffort } from "@/lib/audit"

import { database } from "@/database"
import { clientContacts, clients } from "@/database/schema"

import { resolveRestoreBlocker } from "@/features/trash"

import { emitClientDeleted } from "./events"
import {
  clientsPath,
  ExpectedClientError,
  handleClientActionError,
  handleClientContactActionError,
  requireClientDelete,
  toClientAuditEntry,
  toClientContactAuditEntry
} from "./mutationContext"
import { type ClientContactMutationResult } from "./mutations"
import { clientContactIdSchema, clientIdSchema } from "./schemas"

export type DeleteClientResult = { data: { id: string } } | { error: string }

export async function softDeleteClient(input: unknown): Promise<DeleteClientResult> {
  const gate = await requireClientDelete()

  if ("error" in gate) return gate

  const parsed = clientIdSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    // Clearing `portalToken` is part of the delete, not a separate decision: the portal is a standing
    // bearer door into everything Remit holds about this client, and leaving it open on a record the
    // owner believes is gone is the exposure a delete must end. A restore
    // therefore comes back without a portal, and re-enabling one is an explicit act.
    const [deletedClient] = await database
      .update(clients)
      .set({ deletedAt: new Date(), portalToken: null })
      .where(and(eq(clients.id, parsed.data.id), isNull(clients.deletedAt)))
      .returning({ id: clients.id })

    if (!deletedClient) throw new ExpectedClientError(t("clients.errors.notFound"))

    await writeAuditEntryBestEffort("client.deleted", {
      ...toClientAuditEntry(context, deletedClient.id),
      metadata: { softDeleted: true }
    })
    await emitClientDeleted({ clientId: deletedClient.id, userId: context.userId })

    revalidatePath(clientsPath)
    revalidatePath(`${clientsPath}/${deletedClient.id}`)

    return { data: { id: deletedClient.id } }
  } catch (error) {
    return handleClientActionError(error, {
      action: "softDeleteClient",
      userId: context.userId,
      clientId: parsed.data.id,
      fallbackMessage: t("clients.errors.deleteFailed")
    })
  }
}

export async function restoreClient(input: unknown): Promise<DeleteClientResult> {
  const gate = await requireClientDelete()

  if ("error" in gate) return gate

  const parsed = clientIdSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    // The portal token stays null. `softDeleteClient` revoked it deliberately, and a restore that
    // silently re-opened a standing bearer door into everything Remit holds about this client would
    // undo that decision without anybody asking for it. Minting a fresh link here was
    // rejected for the same reason: the owner restores a record, not its exposure. What they are
    // told instead is the audit entry below and the trash's restore message, and the client page
    // shows the portal as off with the one action that issues a new link.
    const [restored] = await database
      .update(clients)
      .set({ deletedAt: null })
      .where(and(eq(clients.id, parsed.data.id), isNotNull(clients.deletedAt)))
      .returning({ id: clients.id })

    if (!restored) throw new ExpectedClientError(t("clients.errors.notFound"))

    await writeAuditEntryBestEffort("client.restored", {
      ...toClientAuditEntry(context, restored.id),
      metadata: { portalLink: "none" }
    })

    revalidatePath(clientsPath)
    revalidatePath(`${clientsPath}/${restored.id}`)

    return { data: { id: restored.id } }
  } catch (error) {
    return handleClientActionError(error, {
      action: "restoreClient",
      userId: context.userId,
      clientId: parsed.data.id,
      fallbackMessage: t("trash.errors.restoreFailed")
    })
  }
}

export async function softDeleteClientContact(
  input: unknown
): Promise<ClientContactMutationResult> {
  const gate = await requireClientDelete()

  if ("error" in gate) return gate

  const parsed = clientContactIdSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    // Deleting the primary frees the slot rather than handing it to another contact:
    // `uq_client_contacts_primary` ignores soft-deleted rows, and the client falls back to
    // `clients.email` until someone chooses the replacement. Promoting a survivor automatically
    // would silently redirect every future document to an address nobody picked.
    const [deleted] = await database
      .update(clientContacts)
      .set({ deletedAt: new Date() })
      .where(and(eq(clientContacts.id, parsed.data.id), isNull(clientContacts.deletedAt)))
      .returning({ id: clientContacts.id, clientId: clientContacts.clientId })

    if (!deleted) throw new ExpectedClientError(t("clients.errors.contactNotFound"))

    await writeAuditEntryBestEffort("client_contact.deleted", {
      ...toClientContactAuditEntry(context, deleted.id),
      metadata: { clientId: deleted.clientId, softDeleted: true }
    })

    revalidatePath(`${clientsPath}/${deleted.clientId}`)

    return { data: { id: deleted.id } }
  } catch (error) {
    return handleClientContactActionError(error, {
      action: "softDeleteClientContact",
      userId: context.userId,
      fallbackMessage: t("clients.errors.contactDeleteFailed")
    })
  }
}

export async function restoreClientContact(input: unknown): Promise<ClientContactMutationResult> {
  const gate = await requireClientDelete()

  if ("error" in gate) return gate

  const parsed = clientContactIdSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const [existing] = await database
      .select({
        id: clientContacts.id,
        clientId: clientContacts.clientId,
        isPrimary: clientContacts.isPrimary,
        clientDeletedAt: clients.deletedAt
      })
      .from(clientContacts)
      .leftJoin(clients, eq(clients.id, clientContacts.clientId))
      .where(and(eq(clientContacts.id, parsed.data.id), isNotNull(clientContacts.deletedAt)))

    if (!existing) throw new ExpectedClientError(t("clients.errors.contactNotFound"))

    const blocker = resolveRestoreBlocker([
      { label: t("trash.entities.client"), deletedAt: existing.clientDeletedAt }
    ])

    if (blocker) {
      throw new ExpectedClientError(t("trash.errors.restoreBlocked", { parent: blocker }))
    }

    // The deleted row may still carry `is_primary`, and `uq_client_contacts_primary` ignores
    // soft-deleted rows — so if somebody promoted a replacement in the meantime, restoring the flag
    // as it stood would violate the index. The contact comes back as an ordinary one and the
    // current primary keeps the slot.
    const primaryTaken =
      existing.isPrimary &&
      Boolean(
        await database.query.clientContacts.findFirst({
          columns: { id: true },
          where: and(
            eq(clientContacts.clientId, existing.clientId),
            eq(clientContacts.isPrimary, true),
            isNull(clientContacts.deletedAt)
          )
        })
      )

    const [restored] = await database
      .update(clientContacts)
      .set({ deletedAt: null, isPrimary: existing.isPrimary && !primaryTaken })
      .where(and(eq(clientContacts.id, existing.id), isNotNull(clientContacts.deletedAt)))
      .returning({ id: clientContacts.id, clientId: clientContacts.clientId })

    if (!restored) throw new ExpectedClientError(t("clients.errors.contactNotFound"))

    await writeAuditEntryBestEffort("client_contact.restored", {
      ...toClientContactAuditEntry(context, restored.id),
      metadata: { clientId: restored.clientId }
    })

    revalidatePath(`${clientsPath}/${restored.clientId}`)

    return { data: { id: restored.id } }
  } catch (error) {
    return handleClientContactActionError(error, {
      action: "restoreClientContact",
      userId: context.userId,
      fallbackMessage: t("trash.errors.restoreFailed")
    })
  }
}
