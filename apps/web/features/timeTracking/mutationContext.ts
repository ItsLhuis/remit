import { headers } from "next/headers"

import { DrizzleQueryError } from "drizzle-orm"

import { UnsafeAmountError } from "@remit/core"

import { t } from "@/lib/i18n/server"

import { auth } from "@/lib/auth"
import { toSessionAuditEntry, type SessionAuditEntry } from "@/lib/auth/auditContext"
import { getCurrentRole, type Role } from "@/lib/auth/session"

import { logger } from "@/lib/logger"

import { getIpAddress, RefusedAmountError } from "@/lib/utils"

// The session, audit and error-mapping plumbing of the time entry writes, kept beside mutations.ts
// rather than inside it because a `"use server"` module may export nothing but async functions, so
// the error class and the synchronous helpers below could not be shared from there.
type TimeEntryWriteContext = {
  userId: string
  sessionId: string
  role: Role
  ipAddress: string | null
  userAgent: string | null
}

type TimeEntryWriteGate = { context: TimeEntryWriteContext } | { error: string }

// Thrown for the states a caller can act on, so `handleTimeEntryError` can tell them from the
// unexpected failures it logs and flattens into one message.
export class ExpectedTimeEntryError extends Error {}

export async function requireTimeEntryWrite(): Promise<TimeEntryWriteGate> {
  const gate = await getTimeEntryActionContext()

  if ("error" in gate) return gate

  if (gate.context.role !== "owner" && gate.context.role !== "assistant") {
    return { error: t("errors.forbidden") }
  }

  return gate
}

export async function requireTimeEntryDelete(): Promise<TimeEntryWriteGate> {
  const gate = await getTimeEntryActionContext()

  if ("error" in gate) return gate

  if (gate.context.role !== "owner") return { error: t("errors.forbidden") }

  return gate
}

export function toTimeEntryAuditEntry(
  context: TimeEntryWriteContext,
  timeEntryId: string
): SessionAuditEntry {
  return toSessionAuditEntry(context, { type: "time_entry", id: timeEntryId })
}

type TimeEntryErrorContext = {
  action: string
  userId: string | null
  timeEntryId?: string
  fallbackMessage: string
  tooLargeMessage?: string
}

export function handleTimeEntryError(
  error: unknown,
  {
    action,
    userId,
    timeEntryId,
    fallbackMessage,
    tooLargeMessage = t("timeTracking.errors.amountTooLarge")
  }: TimeEntryErrorContext
): { error: string } {
  if (error instanceof ExpectedTimeEntryError) return { error: error.message }
  if (error instanceof RefusedAmountError) return { error: error.message }

  // Nothing bounds the product of the rate and the duration, which is only known to be too large
  // once it is priced.
  if (error instanceof UnsafeAmountError) return { error: tooLargeMessage }

  // Of two starts that both found no timer running, the index refuses the second. It also refuses a
  // running timer that is restored from the trash while another one runs.
  if (isRunningTimerConflict(error)) return { error: t("timeTracking.errors.timerAlreadyRunning") }

  logger.error({ action, userId, timeEntryId, err: error }, "Time entry action failed")

  return { error: fallbackMessage }
}

async function getTimeEntryActionContext(): Promise<TimeEntryWriteGate> {
  const requestHeaders = await headers()
  const session = await auth.api.getSession({ headers: requestHeaders })

  if (!session) return { error: t("errors.unauthorized") }

  const role = await getCurrentRole({ headers: requestHeaders, userId: session.user.id })

  if (!isRole(role)) return { error: t("errors.forbidden") }

  return {
    context: {
      userId: session.user.id,
      sessionId: session.session.id,
      role,
      ipAddress: getIpAddress(requestHeaders),
      userAgent: requestHeaders.get("user-agent")
    }
  }
}

function isRunningTimerConflict(error: unknown): boolean {
  const cause = error instanceof DrizzleQueryError ? error.cause : null

  return (
    cause instanceof Error &&
    "code" in cause &&
    cause.code === "23505" &&
    "constraint_name" in cause &&
    cause.constraint_name === "time_entries_running_timer_idx"
  )
}

function isRole(value: string | null | undefined): value is Role {
  return value === "owner" || value === "accountant" || value === "assistant"
}
