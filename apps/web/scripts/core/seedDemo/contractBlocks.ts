import { escapeHtml } from "@remit/core"

import { type Block, type Blocks, type BlockStyle } from "@/features/templates"
import { DEFAULT_PAGE_SETTINGS, getContentBounds } from "@/features/templates/services"

const TITLE_STYLE = { fontSize: 20, fontWeight: "600" } as const
const HEADING_STYLE = { fontSize: 16, fontWeight: "600" } as const

// A seeded contract has no template, so it renders with the default page settings.
const CONTENT_WIDTH = getContentBounds("contract", DEFAULT_PAGE_SETTINGS).width

export function buildDemoContractBlocks(title: string): Blocks {
  return [
    textBlock("contract-title", { y: 0, height: 64 }, escapeHtml(title), TITLE_STYLE),
    textBlock("contract-scope-heading", { y: 80, height: 32 }, "Scope of work", HEADING_STYLE),
    textBlock(
      "contract-scope",
      { y: 112, height: 48 },
      "The consultant will provide the services described in the approved proposal."
    )
  ]
}

function textBlock(
  id: string,
  { y, height }: { y: number; height: number },
  html: string,
  style: BlockStyle = {}
): Block {
  return {
    id,
    type: "text",
    layout: { x: 0, y, width: CONTENT_WIDTH, height },
    hidden: false,
    locked: false,
    content: { html },
    style
  }
}
