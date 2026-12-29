import {
  FRAME_MAX_DEPTH,
  MIN_BLOCK_HEIGHT,
  MIN_BLOCK_WIDTH,
  type Block,
  type BlockLayout,
  type TemplatePageSettings,
  type TemplateType
} from "../schemas"
import { storedBlockSchema, type StoredBlock } from "../storedBlockSchemas"

import { clampRectToBounds, getContentBounds, quantizeToGrid } from "./canvasLayout"
import { normalizeGroups } from "./groupBounds"
import { foldRotation } from "./rotateMath"

// Only a top-level block is clamped to the content box: a child is positioned relative to its
// container and may legally sit partly outside it.
export function normalizeBlocks(
  stored: StoredBlock[],
  type: TemplateType,
  pageSettings: TemplatePageSettings
): Block[] {
  const bounds = getContentBounds(type, pageSettings)

  const blocks = stored.flatMap<Block>((candidate) => {
    const block = normalizeBlock(candidate, 0)

    return block ? [{ ...block, layout: clampRectToBounds(block.layout, bounds) }] : []
  })

  return normalizeGroups(blocks)
}

// `depth` counts the containers around the block, so a container is admitted only while there is
// room for it beneath FRAME_MAX_DEPTH.
function normalizeBlock(stored: StoredBlock, depth: number): Block | null {
  const groupBase = {
    id: stored.id,
    layout: normalizeLayout(stored.layout),
    hidden: stored.hidden,
    locked: stored.locked,
    ...(stored.name ? { name: stored.name } : {}),
    ...(stored.constraints ? { constraints: stored.constraints } : {})
  }

  if (stored.type === "group") {
    if (depth >= FRAME_MAX_DEPTH) return null

    const children = normalizeChildren(stored.content.children, depth + 1)

    return children.length > 0 ? { ...groupBase, type: "group", content: { children } } : null
  }

  const base = {
    ...groupBase,
    ...(stored.style ? { style: stored.style } : {}),
    ...(stored.rotation !== undefined ? { rotation: foldRotation(stored.rotation) } : {})
  }

  switch (stored.type) {
    case "text":
      return { ...base, type: "text", content: stored.content }
    case "image":
      return { ...base, type: "image", content: stored.content }
    case "shape":
      return { ...base, type: "shape", content: stored.content }
    case "table":
      return { ...base, type: "table", content: stored.content }
    case "frame": {
      if (depth >= FRAME_MAX_DEPTH) return null

      const children = normalizeChildren(stored.content.children, depth + 1)

      return { ...base, type: "frame", content: { clip: stored.content.clip, children } }
    }
  }
}

function normalizeChildren(children: readonly unknown[], depth: number): Block[] {
  return children.flatMap<Block>((candidate) => {
    const parsed = storedBlockSchema.safeParse(candidate)
    const child = parsed.success ? normalizeBlock(parsed.data, depth) : null

    return child ? [child] : []
  })
}

function normalizeLayout(layout: BlockLayout): BlockLayout {
  return {
    x: quantizeToGrid(layout.x),
    y: quantizeToGrid(layout.y),
    width: Math.max(quantizeToGrid(layout.width), MIN_BLOCK_WIDTH),
    height: Math.max(quantizeToGrid(layout.height), MIN_BLOCK_HEIGHT)
  }
}
