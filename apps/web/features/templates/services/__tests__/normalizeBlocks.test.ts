import { describe, expect, test } from "vitest"

import { blocksSchema, type Block } from "../../schemas"
import { storedBlocksSchema } from "../../storedBlockSchemas"
import { DEFAULT_PAGE_SETTINGS, getContentBounds } from "../canvasLayout"
import { normalizeBlocks } from "../normalizeBlocks"

const bounds = getContentBounds("invoice", DEFAULT_PAGE_SETTINGS)

const flags = { hidden: false, locked: false }

const textBlock = {
  id: "text",
  type: "text",
  layout: { x: 0, y: 0, width: 96, height: 32 },
  ...flags,
  content: { html: "plain" }
}

const imageBlock = {
  id: "image",
  type: "image",
  layout: { x: 0, y: 0, width: 96, height: 96 },
  ...flags,
  content: { source: "upload", uploadId: null, alt: "logo" }
}

const shapeBlock = {
  id: "shape",
  type: "shape",
  layout: { x: 0, y: 0, width: 96, height: 96 },
  ...flags,
  content: { variant: "rectangle" }
}

function frameBlock(children: unknown[], overrides: Record<string, unknown> = {}) {
  return {
    id: "frame",
    type: "frame",
    layout: { x: 0, y: 0, width: 480, height: 240 },
    ...flags,
    content: { clip: false, children },
    ...overrides
  }
}

function groupBlock(children: unknown[], overrides: Record<string, unknown> = {}) {
  return {
    id: "group",
    type: "group",
    layout: { x: 0, y: 0, width: 96, height: 96 },
    ...flags,
    content: { children },
    ...overrides
  }
}

function openStored(stored: unknown): Block[] {
  return normalizeBlocks(storedBlocksSchema.parse(stored), "invoice", DEFAULT_PAGE_SETTINGS)
}

function childrenOf(block: Block | undefined): Block[] {
  if (block?.type !== "frame" && block?.type !== "group") throw new Error("expected a container")

  return block.content.children
}

describe("normalizeBlocks", () => {
  test("opens every block type the write schema admits exactly as it was saved", () => {
    const saved = blocksSchema.parse([
      {
        ...textBlock,
        name: "Intro",
        rotation: 45,
        locked: true,
        style: { fontSize: 20, padding: { top: 8, right: 8, bottom: 8, left: 8 } }
      },
      { ...imageBlock, hidden: true, content: { ...imageBlock.content, source: "businessLogo" } },
      { ...shapeBlock, rotation: 0, constraints: { horizontal: "end", vertical: "scale" } },
      {
        id: "table",
        type: "table",
        layout: { x: 0, y: 240, width: 480, height: 160 },
        ...flags,
        content: {
          source: "manual",
          columns: [{ id: "column", header: "Item", width: 96, binding: null }],
          rows: [{ id: "row", cells: ["Design"] }]
        }
      },
      frameBlock([], {
        content: {
          clip: true,
          children: [
            frameBlock([textBlock], {
              id: "inner-frame",
              name: "Totals",
              rotation: 30,
              hidden: true,
              style: { backgroundColor: "#f8fafc" }
            }),
            groupBlock([{ ...shapeBlock, rotation: 90 }], { name: "Logo lockup", locked: true })
          ]
        }
      }),
      groupBlock([imageBlock], { id: "outer-group" })
    ])

    expect(openStored(saved)).toStrictEqual(saved)
  })

  test("quantizes off-grid layouts, at the top level and inside a frame", () => {
    const offGrid = { ...textBlock, layout: { x: 101, y: 53, width: 199, height: 62 } }

    const [text, frame] = openStored([offGrid, frameBlock([offGrid])])

    expect(text?.layout).toEqual({ x: 104, y: 56, width: 200, height: 64 })
    expect(childrenOf(frame)[0]?.layout).toEqual({ x: 104, y: 56, width: 200, height: 64 })
  })

  test("clamps a top-level block into the content box and leaves a frame child outside its frame", () => {
    const outside = { ...textBlock, layout: { x: 800, y: -16, width: 96, height: 32 } }

    const [text, frame] = openStored([outside, frameBlock([outside])])

    expect(text?.layout).toEqual({ x: bounds.width - 96, y: 0, width: 96, height: 32 })
    expect(childrenOf(frame)[0]?.layout).toEqual(outside.layout)
  })

  test("raises an undersized layout to the minimum block size", () => {
    const tiny = { ...textBlock, layout: { x: 0, y: 0, width: 1, height: 1 } }

    const [text, frame] = openStored([tiny, frameBlock([tiny])])

    expect(text?.layout).toEqual({ x: 0, y: 0, width: 48, height: 16 })
    expect(childrenOf(frame)[0]?.layout).toEqual({ x: 0, y: 0, width: 48, height: 16 })
  })

  test("re-quantizes an over-precision stored rotation so it stays renderable", () => {
    const blocks = openStored([
      { ...shapeBlock, rotation: 45.12345 },
      { ...shapeBlock, rotation: 359.99 },
      frameBlock([{ ...shapeBlock, rotation: 30.06 }])
    ])

    expect(blocks[0]).toHaveProperty("rotation", 45.1)
    expect(blocks[1]).toHaveProperty("rotation", 0)
    expect(childrenOf(blocks[2])[0]).toHaveProperty("rotation", 30.1)
  })

  test("leaves rotation absent when the stored block carries none, so readers default it to 0", () => {
    const [text] = openStored([textBlock])

    expect(text).not.toHaveProperty("rotation")
  })

  test("drops a stored group's own rotation while keeping a rotated member's", () => {
    const [group] = openStored([groupBlock([{ ...shapeBlock, rotation: 15 }], { rotation: 45 })])

    expect(group).not.toHaveProperty("rotation")
    expect(childrenOf(group)[0]).toHaveProperty("rotation", 15)
  })

  test("re-derives a group's box from its members", () => {
    const member = { ...shapeBlock, layout: { x: 16, y: 24, width: 96, height: 96 } }

    const [group] = openStored([
      groupBlock([member], { layout: { x: 80, y: 80, width: 400, height: 400 } })
    ])

    expect(group?.layout).toEqual({ x: 96, y: 104, width: 96, height: 96 })
    expect(childrenOf(group)[0]?.layout).toEqual({ x: 0, y: 0, width: 96, height: 96 })
  })

  test("drops an unreadable child without losing its readable siblings", () => {
    const { layout: _layout, ...withoutLayout } = textBlock

    const [frame] = openStored([
      frameBlock([
        { id: "broken", type: "hologram" },
        { ...withoutLayout, id: "unplaced" },
        { ...textBlock, id: "kept" }
      ])
    ])

    expect(childrenOf(frame).map((child) => child.id)).toEqual(["kept"])
  })

  test("drops a group left with no readable members, nested or not", () => {
    const hollow = groupBlock([{ id: "broken", type: "hologram" }])

    const blocks = openStored([hollow, frameBlock([hollow])])

    expect(blocks.map((block) => block.id)).toEqual(["frame"])
    expect(childrenOf(blocks[0])).toEqual([])
  })

  test("drops containers nested deeper than the frame depth limit", () => {
    const [outer] = openStored([
      frameBlock([
        frameBlock(
          [
            frameBlock([], { id: "too-deep-frame" }),
            groupBlock([textBlock], { id: "too-deep-group" }),
            { ...textBlock, id: "leaf" }
          ],
          { id: "middle" }
        )
      ])
    ])

    const [middle] = childrenOf(outer)

    expect(childrenOf(middle).map((child) => child.id)).toEqual(["leaf"])
  })
})

describe("storedBlocksSchema", () => {
  test("refuses a block without a complete absolute layout", () => {
    const { layout: _layout, ...withoutLayout } = textBlock

    expect(storedBlocksSchema.safeParse([withoutLayout]).success).toBe(false)
    expect(storedBlocksSchema.safeParse([{ ...textBlock, layout: { x: 0, y: 0 } }]).success).toBe(
      false
    )
    expect(
      storedBlocksSchema.safeParse([
        { ...textBlock, layout: { row: 0, column: 0, width: 96, height: 32 } }
      ]).success
    ).toBe(false)
  })

  test("reads only the block types the write schema admits", () => {
    for (const type of ["divider", "header", "line_items"]) {
      expect(storedBlocksSchema.safeParse([{ ...textBlock, type, content: {} }]).success).toBe(
        false
      )
    }
  })

  test("refuses a rotation outside [0, 360)", () => {
    expect(storedBlocksSchema.safeParse([{ ...textBlock, rotation: 360 }]).success).toBe(false)
    expect(storedBlocksSchema.safeParse([{ ...textBlock, rotation: -1 }]).success).toBe(false)
    expect(storedBlocksSchema.safeParse([{ ...textBlock, rotation: 359.5 }]).success).toBe(true)
  })
})
