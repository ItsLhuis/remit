// @vitest-environment node

import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { describe, expect, test } from "vitest"

const repoRoot = fileURLToPath(new URL("../../", import.meta.url))

const COMMITLINT_CLI = join(repoRoot, "node_modules/@commitlint/cli/cli.js")

// Runs the CLI the commit-msg hook runs, so the exit code is the one that decides the commit.
function lintMessage(...lines: string[]) {
  const { status, stdout } = spawnSync(process.execPath, [COMMITLINT_CLI], {
    cwd: repoRoot,
    input: `${lines.join("\n")}\n`,
    encoding: "utf8"
  })

  return { status, stdout }
}

// Commitlint reads any body line that starts with "word: " or "word #12" as the start of the footer,
// which is why an ordinary wrapped sentence can be refused.
describe("commit message blank lines", () => {
  test("a Change: footer is refused when no blank line is above it", () => {
    const result = lintMessage("docs(x): y", "", "Body text.", "Change: z")

    expect(result.stdout).toContain("footer-leading-blank")
    expect(result.status).toBe(1)
  })

  test("a Change: footer passes when a blank line is above it", () => {
    const result = lintMessage("docs(x): y", "", "Body text.", "", "Change: z")

    expect(result.stdout).toBe("")
    expect(result.status).toBe(0)
  })

  test('a wrapped sentence is refused when a line of it starts with "word: "', () => {
    const result = lintMessage(
      "docs(x): y",
      "",
      "first half of a sentence",
      "row: second half",
      "",
      "Change: z"
    )

    expect(result.stdout).toContain("footer-leading-blank")
    expect(result.status).toBe(1)
  })

  test("a wrapped sentence is refused when a line of it starts with a word and an issue number", () => {
    const result = lintMessage(
      "docs(x): y",
      "",
      "This was reported in",
      "issue #12 last week.",
      "",
      "Change: z"
    )

    expect(result.stdout).toContain("footer-leading-blank")
    expect(result.status).toBe(1)
  })

  test("a wrapped sentence passes when no line of it starts like a footer", () => {
    const result = lintMessage(
      "docs(x): y",
      "",
      "first half of a sentence row:",
      "second half",
      "",
      "Change: z"
    )

    expect(result.stdout).toBe("")
    expect(result.status).toBe(0)
  })

  test("a body is refused when no blank line follows the subject", () => {
    const result = lintMessage("docs(x): y", "Body text.")

    expect(result.stdout).toContain("body-leading-blank")
    expect(result.status).toBe(1)
  })
})
