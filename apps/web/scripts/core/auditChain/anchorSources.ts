import { open } from "node:fs/promises"
import path from "node:path"

import { readAnchorLogText } from "@/lib/auditChain/anchorLog"

import { type AnchorSource } from "@/features/auditChain/services"

import { HEADER_MAGIC } from "../archive/header"
import { readAndValidateRestoreHeader } from "../restore/header"
import { readArchiveCheckpoint } from "../restore/manifestSchema"
import { verifyArchivePayload } from "../restore/verifyArchive"

export type LoadAnchorSourcesInput = {
  logPath: string
  anchorPaths: readonly string[]
  encryptionKey: Buffer
  currentAppVersion: string
}

// Raised when an `--anchor` the operator named cannot be read at all, which leaves the run unable
// to verify what was asked of it. `source` is the path, never anything read from it.
export class AnchorSourceError extends Error {
  override name = "AnchorSourceError"

  constructor(
    readonly source: string,
    message: string
  ) {
    super(message)
  }
}

// The instance's own anchor log, which may not exist yet, and each `--anchor`, told apart by its
// first bytes: a `.remitbak` archive starts with the archive magic, anything else is read as anchor
// lines.
export async function loadAnchorSources(input: LoadAnchorSourcesInput): Promise<AnchorSource[]> {
  const log: AnchorSource = {
    kind: "log",
    name: input.logPath,
    text: await readAnchorLogText(input.logPath)
  }
  const extra = await Promise.all(
    input.anchorPaths.map((anchorPath) => loadAnchorPath(path.resolve(anchorPath), input))
  )

  return [log, ...extra]
}

async function loadAnchorPath(
  anchorPath: string,
  input: LoadAnchorSourcesInput
): Promise<AnchorSource> {
  if (await startsWithArchiveMagic(anchorPath)) return readArchiveAnchor(anchorPath, input)

  const text = await readAnchorLogText(anchorPath)

  if (text === null) {
    throw new AnchorSourceError(anchorPath, `The anchor file ${anchorPath} does not exist.`)
  }

  return { kind: "file", name: anchorPath, text }
}

// The manifest is trusted only once the whole archive has decrypted and its checksums have held,
// as restore trusts it. An archive of format 3 anchors the checkpoint its manifest carries; one of
// format 2, or one taken before anything was sealed, carries none and is reported as unanchored.
async function readArchiveAnchor(
  archivePath: string,
  input: LoadAnchorSourcesInput
): Promise<AnchorSource> {
  let verified: Awaited<ReturnType<typeof verifyArchivePayload>>

  try {
    const header = await readAndValidateRestoreHeader(archivePath, input.encryptionKey)

    verified = await verifyArchivePayload({
      archivePath,
      currentAppVersion: input.currentAppVersion,
      encryptionKey: input.encryptionKey,
      header,
      mode: "verify-only"
    })
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)

    throw new AnchorSourceError(archivePath, `The archive ${archivePath} cannot be read: ${reason}`)
  }

  const checkpoint = readArchiveCheckpoint(verified.manifest)

  return checkpoint
    ? { kind: "archive", name: archivePath, checkpoint }
    : { kind: "unanchored_archive", name: archivePath }
}

async function startsWithArchiveMagic(filePath: string): Promise<boolean> {
  let file: Awaited<ReturnType<typeof open>>

  try {
    file = await open(filePath, "r")
  } catch {
    throw new AnchorSourceError(filePath, `The anchor ${filePath} cannot be opened.`)
  }

  try {
    const buffer = Buffer.alloc(HEADER_MAGIC.length)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)

    return bytesRead === buffer.length && buffer.equals(HEADER_MAGIC)
  } finally {
    await file.close()
  }
}
