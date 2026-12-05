import { type ChildProcess, spawn } from "node:child_process"
import { createInterface } from "node:readline"
import { fileURLToPath } from "node:url"

import { vi } from "vitest"

const WEB_ROOT = fileURLToPath(new URL("../../../", import.meta.url))
const WAIT_TIMEOUT_MS = 90_000
const WAIT_INTERVAL_MS = 50

export type SupportEvent = Record<string, unknown> & { event: string }

export type SupportExit = {
  code: number | null
  signal: NodeJS.Signals | null
}

// One support script run as a process of its own. It reports on stdout, one JSON object with an
// `event` a line, and takes commands on stdin, one a line; anything else it prints is kept for the
// error a failed wait throws.
export type SupportProcess = {
  child: ChildProcess
  waitForEvent(event: string, after?: number): Promise<SupportEvent>
  eventCount(): number
  send(command: string): void
  exited: Promise<SupportExit>
  output(): string
}

// Node runs the script with tsx's loader, as `proofs/workerLifecycle.ts` runs the crash worker: tsx
// resolves the `@/` alias from `apps/web/tsconfig.json`. The child inherits this process's
// environment, `DATABASE_URL` and `REDIS_GUARD_LOG_VARIABLE` included, plus `environment`.
export function spawnSupportProcess(
  script: string,
  args: string[],
  environment: Record<string, string> = {}
): SupportProcess {
  const child = spawn(process.execPath, ["--import", "tsx", script, ...args], {
    cwd: WEB_ROOT,
    env: { ...process.env, ...environment },
    stdio: ["pipe", "pipe", "pipe"]
  })
  const events: SupportEvent[] = []
  const output: string[] = []
  const exited = new Promise<SupportExit>((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }))
  })

  if (!child.stdout || !child.stderr) throw new Error(`${script} has no output to read`)

  createInterface({ input: child.stdout }).on("line", (line) => {
    const event = toSupportEvent(line)

    if (event) events.push(event)
    else output.push(line)
  })
  child.stderr.on("data", (chunk: Buffer) => output.push(chunk.toString()))

  return {
    child,
    exited,
    output: () => output.join("\n"),
    eventCount: () => events.length,
    send(command) {
      child.stdin?.write(`${command}\n`)
    },
    async waitForEvent(event, after = 0) {
      return await vi.waitFor(
        () => {
          const found = events.slice(after).find((candidate) => candidate.event === event)

          if (found) return found

          const state = child.exitCode === null ? "Timed out waiting" : "The process exited"

          throw new Error(`${state} for "${event}" from ${script}:\n${output.join("\n")}`)
        },
        { timeout: WAIT_TIMEOUT_MS, interval: WAIT_INTERVAL_MS }
      )
    }
  }
}

function toSupportEvent(line: string): SupportEvent | null {
  let parsed: unknown

  try {
    parsed = JSON.parse(line)
  } catch {
    return null
  }

  if (typeof parsed !== "object" || parsed === null || !("event" in parsed)) return null

  const { event } = parsed

  return typeof event === "string" ? { ...parsed, event } : null
}
