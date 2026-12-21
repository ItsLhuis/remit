import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, test } from "vitest"

import {
  type AnchorEntry,
  buildAnchorLine,
  checkAnchorLog,
  hashAnchorLine
} from "@/features/auditChain/services/checkpoint"

import { anchorLogPath, AnchorLogError, appendAnchorLine } from "../anchorLog"

const PUBLIC_KEY = Buffer.alloc(32, 1).toString("base64")

const SIGNATURE = Buffer.alloc(64, 2).toString("base64")

let root: string

let auditDirectory: string

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "remit-anchor-log-"))
  auditDirectory = path.join(root, "audit")
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe("anchor log", () => {
  test("it should create the audit directory and the log on the first append", async () => {
    const logPath = anchorLogPath(auditDirectory)

    const line = await appendAnchorLine(logPath, (previous) =>
      buildAnchorLine(keyResetEntry(0), previous)
    )

    expect(logPath).toBe(path.join(auditDirectory, "anchors.jsonl"))
    expect(await readFile(logPath, "utf8")).toBe(`${line}\n`)
  })

  // POSIX permission bits do not exist on NTFS, so this holds only where the worker runs.
  test.skipIf(process.platform === "win32")(
    "it should create the log readable by its owner only, in a directory only its owner enters",
    async () => {
      const logPath = anchorLogPath(auditDirectory)

      await appendAnchorLine(logPath, (previous) => buildAnchorLine(keyResetEntry(0), previous))

      expect((await stat(path.dirname(logPath))).mode & 0o777).toBe(0o700)
      expect((await stat(logPath)).mode & 0o777).toBe(0o600)
    }
  )

  test("it should only grow, each line naming the SHA-256 of the line before it", async () => {
    const logPath = anchorLogPath(auditDirectory)
    const snapshots: string[] = []

    for (let index = 0; index < 3; index += 1) {
      await appendAnchorLine(logPath, (previous) => buildAnchorLine(keyResetEntry(index), previous))
      snapshots.push(await readFile(logPath, "utf8"))
    }

    const lines = (snapshots.at(-1) ?? "").split("\n").slice(0, -1)

    expect(snapshots[1]?.startsWith(snapshots[0] ?? "-")).toBe(true)
    expect(snapshots[2]?.startsWith(snapshots[1] ?? "-")).toBe(true)
    expect(lines.map((line) => (JSON.parse(line) as { prev: string | null }).prev)).toEqual([
      null,
      hashAnchorLine(lines[0] ?? ""),
      hashAnchorLine(lines[1] ?? "")
    ])
    expect(checkAnchorLog(lines).intact).toBe(true)
  })

  test("it should hand the builder the whole last line when it is longer than one read", async () => {
    const logPath = anchorLogPath(auditDirectory)
    const longLine = JSON.stringify({ padding: "x".repeat(10_000) })
    let seen: string | null = null

    await appendAnchorLine(logPath, () => "first")
    await appendAnchorLine(logPath, () => longLine)
    await appendAnchorLine(logPath, (previous) => {
      seen = previous

      return "third"
    })

    expect(seen).toBe(longLine)
  })

  test("it should refuse to append after an incomplete last line and leave the log as it was", async () => {
    const logPath = anchorLogPath(auditDirectory)

    await appendAnchorLine(logPath, (previous) => buildAnchorLine(keyResetEntry(0), previous))
    await writeFile(logPath, '{"torn', { flag: "a" })
    const before = await readFile(logPath, "utf8")

    await expect(appendAnchorLine(logPath, () => "next")).rejects.toThrow(AnchorLogError)
    expect(await readFile(logPath, "utf8")).toBe(before)
  })

  test("it should refuse a line that would split into two", async () => {
    const logPath = anchorLogPath(auditDirectory)

    await expect(appendAnchorLine(logPath, () => "one\ntwo")).rejects.toThrow(AnchorLogError)
    expect(await readFile(logPath, "utf8")).toBe("")
  })
})

function keyResetEntry(index: number): AnchorEntry {
  return {
    kind: "key_reset",
    body: { created_at: String(index) },
    public_key: PUBLIC_KEY,
    signature: SIGNATURE
  }
}
