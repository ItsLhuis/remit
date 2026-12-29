import { z } from "zod"

import {
  blockConstraintsSchema,
  blockIdSchema,
  blockStyleSchema,
  rotationSchema,
  shapeContentSchema,
  tableColumnSchema,
  tableRowSchema,
  textContentSchema
} from "./schemas"

// The read side of schemas.ts's blocksSchema, which is the only write shape. It has the same
// block types and required fields, and leaves two things to services/normalizeBlocks.ts: a layout
// takes any number, because it is quantized and clamped there, and a container's children stay
// unknown, because each is parsed on its own so an unreadable one drops without its parent.
const storedLayoutSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number()
})

const storedImageContentSchema = z.object({
  source: z.enum(["upload", "businessLogo"]),
  uploadId: z.uuid().nullable(),
  alt: z.string()
})

const storedTableContentSchema = z.object({
  source: z.enum(["manual", "lineItems"]),
  columns: z.array(tableColumnSchema),
  rows: z.array(tableRowSchema)
})

const storedFrameContentSchema = z.object({
  clip: z.boolean(),
  children: z.array(z.unknown())
})

const storedGroupContentSchema = z.object({
  children: z.array(z.unknown())
})

const storedGroupBaseShape = {
  id: blockIdSchema,
  name: z.string().optional(),
  layout: storedLayoutSchema,
  hidden: z.boolean(),
  locked: z.boolean(),
  constraints: blockConstraintsSchema.optional()
}

const storedBlockBaseShape = {
  ...storedGroupBaseShape,
  rotation: rotationSchema.optional(),
  style: blockStyleSchema.optional()
}

export const storedBlockSchema = z.discriminatedUnion("type", [
  z.object({ ...storedBlockBaseShape, type: z.literal("text"), content: textContentSchema }),
  z.object({
    ...storedBlockBaseShape,
    type: z.literal("image"),
    content: storedImageContentSchema
  }),
  z.object({ ...storedBlockBaseShape, type: z.literal("shape"), content: shapeContentSchema }),
  z.object({
    ...storedBlockBaseShape,
    type: z.literal("table"),
    content: storedTableContentSchema
  }),
  z.object({
    ...storedBlockBaseShape,
    type: z.literal("frame"),
    content: storedFrameContentSchema
  }),
  z.object({
    ...storedGroupBaseShape,
    type: z.literal("group"),
    content: storedGroupContentSchema
  })
])

export type StoredBlock = z.infer<typeof storedBlockSchema>

export const storedBlocksSchema = z.array(storedBlockSchema)
