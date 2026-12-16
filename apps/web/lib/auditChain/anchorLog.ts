import { mkdir, open, readFile, stat } from "node:fs/promises"
import path from "node:path"

const TAIL_CHUNK_BYTES = 4_096

const NEWLINE = 0x0a

type FileHandle = Awaited<ReturnType<typeof open>>

export class AnchorLogError extends Error {
  override name = "AnchorLogError"
}

// The append-only anchor log, `<REMIT_DATA_DIR>/audit/anchors.jsonl`. It lives outside the
// database, so a database-only compromise or a database restored from an older copy cannot rewrite
// what was anchored in it.
export function anchorLogPath(dataDirectory: string): string {
  return path.join(dataDirectory, "audit", "anchors.jsonl")
}

// Appends the line `buildLine` makes from the log's last line (null for an empty log), and returns
// it. The file is only ever opened to append, never to rewrite, and the line is on disk when this
// returns. The caller serializes appends across processes (`takeDueAuditCheckpoint` in
// `features/auditChain/checkpointWrites.ts` holds an advisory lock): two appends that read the same
// last line would both link to it.
//
// A log whose last line is incomplete, which only a crash mid-write leaves, is refused rather than
// appended to: the next line would either merge with it or link to text that is not a line, and
// which of the two the torn text was is the operator's call.
export async function appendAnchorLine(
  logPath: string,
  buildLine: (previousLine: string | null) => string
): Promise<string> {
  const directory = path.dirname(logPath)
  const isNewLog = !(await exists(logPath))

  await mkdir(directory, { recursive: true, mode: 0o700 })

  const handle = await open(logPath, "a+", 0o600)
  let line: string

  try {
    const { size } = await handle.stat()

    line = buildLine(await readLastLine(handle, size, logPath))

    if (line.includes("\n")) throw new AnchorLogError("An anchor line cannot hold a line break")

    await handle.write(`${line}\n`, null, "utf8")
    await handle.sync()
  } finally {
    await handle.close()
  }

  if (isNewLog) await syncDirectory(directory)

  return line
}

// The whole log as written, or null when there is none. Verification reads it, never this module's
// appends, so a torn last line is reported there rather than refused here.
export async function readAnchorLogText(logPath: string): Promise<string | null> {
  try {
    return await readFile(logPath, "utf8")
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null

    throw error
  }
}

async function readLastLine(
  handle: FileHandle,
  size: number,
  logPath: string
): Promise<string | null> {
  if (size === 0) return null

  const [lastByte] = await readBytes(handle, size - 1, 1)

  if (lastByte !== NEWLINE) {
    throw new AnchorLogError(
      `The anchor log ${logPath} ends in an incomplete line; nothing is appended until it is repaired`
    )
  }

  const chunks: Buffer[] = []
  let end = size - 1

  while (end > 0) {
    const start = Math.max(0, end - TAIL_CHUNK_BYTES)
    const chunk = await readBytes(handle, start, end - start)
    const newlineIndex = chunk.lastIndexOf(NEWLINE)

    if (newlineIndex !== -1) {
      chunks.unshift(chunk.subarray(newlineIndex + 1))
      break
    }

    chunks.unshift(chunk)
    end = start
  }

  const line = Buffer.concat(chunks).toString("utf8")

  if (line.length === 0) {
    throw new AnchorLogError(
      `The anchor log ${logPath} ends in an empty line; nothing is appended until it is repaired`
    )
  }

  return line
}

async function readBytes(handle: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length)
  const { bytesRead } = await handle.read(buffer, 0, length, position)

  return buffer.subarray(0, bytesRead)
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath)

    return true
  } catch {
    return false
  }
}

// A new or renamed file's directory entry is durable only once the directory is synced too. Windows
// cannot open a directory to sync it, and NTFS journals the entry, so it is skipped there.
export async function syncDirectory(directory: string): Promise<void> {
  if (process.platform === "win32") return

  const handle = await open(directory, "r")

  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}
