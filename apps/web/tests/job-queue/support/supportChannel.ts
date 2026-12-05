import { createInterface } from "node:readline"

// The child's side of `supportProcess.ts`, kept apart from it because a support process runs outside
// Vitest and must not import it.

// Writes one event line for a parent's `waitForEvent`.
export function reportEvent(event: string, fields: Record<string, unknown> = {}): void {
  process.stdout.write(`${JSON.stringify({ ...fields, event })}\n`)
}

// Calls `onCommand` for each line the parent sends, one at a time, and `onClose` once the parent
// closes stdin.
export function readCommands(
  onCommand: (command: string) => Promise<void>,
  onClose: () => Promise<void>
): void {
  let queue = Promise.resolve()

  createInterface({ input: process.stdin })
    .on("line", (line) => {
      queue = queue.then(() => onCommand(line.trim()))
    })
    .on("close", () => {
      queue = queue.then(onClose)
    })
}
