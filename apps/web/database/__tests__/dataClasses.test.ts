import { getTableColumns, getTableName, is } from "drizzle-orm"
import {
  getTableConfig,
  PgEnumColumn,
  PgEnumObjectColumn,
  PgTable,
  pgTable,
  uuid
} from "drizzle-orm/pg-core"

import { describe, expect, test, vi } from "vitest"

import { env } from "@/lib/config/env"

import {
  type ColumnDeclaration,
  type DataClass,
  dataClassRegistry,
  type DataClassRegistry,
  type SubjectLink,
  subjectRoots,
  type TableDeclaration
} from "@/database/dataClasses"
import * as schema from "@/database/schema"
import { type EncryptedColumn, getEncryptedColumns } from "@/database/schema/helpers"

import { type ExportTableManifest, getExportTables } from "@/features/dataExport/services"

// `database/schema/helpers.ts` reads the encryption key from `lib/config/env` at load, and that
// module exits the process when the environment is unset. The key is the only value the schema
// reads, so this stub is what lets the test run in the unit project, at every schema change, rather
// than only beside the integration database. Reading any other key throws, so a schema module that
// starts reading one at load fails this test instead of getting `undefined`.
const stubbedEnvironment = vi.hoisted(() => ({
  REMIT_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64")
}))

vi.mock("@/lib/config/env", () => ({
  env: new Proxy(stubbedEnvironment, {
    get(target, key, receiver) {
      if (key === "REMIT_ENCRYPTION_KEY") {
        return Reflect.get(target, key, receiver)
      }

      throw new Error(
        `lib/config/env is stubbed with REMIT_ENCRYPTION_KEY only, not ${String(key)}`
      )
    }
  })
}))

const schemaTables = Object.values(schema).filter((value) => is(value, PgTable))

type DeclaredSubject = {
  at: string
  table: string
  link: SubjectLink<string>
}

function checkColumnsMatchSchema(
  registry: DataClassRegistry,
  tables: readonly PgTable[]
): string[] {
  return Object.entries(registry).flatMap(([name, declaration]) => {
    const table = findTable(tables, name)

    if (!table) return [`${name}: no schema table`]

    const declared = Object.keys(declaration.columns)
    const actual = Object.keys(getTableColumns(table))

    return [
      ...actual
        .filter((column) => !declared.includes(column))
        .map((column) => `${name}.${column}: not declared`),
      ...declared
        .filter((column) => !actual.includes(column))
        .map((column) => `${name}.${column}: no schema column`)
    ]
  })
}

function checkParentForeignKeys(registry: DataClassRegistry, tables: readonly PgTable[]): string[] {
  return Object.entries(registry).flatMap(([name, declaration]) => {
    const table = findTable(tables, name)

    if (!table) return []

    const targets = listForeignKeyTargets(table)

    return (["class", "subject"] as const).flatMap((field) => {
      const link = declaration[field]

      if (typeof link === "string" || !("fromParent" in link)) return []

      return link.fromParent.flatMap((property) => {
        const target = targets.get(property)

        if (!target) return [`${name}.${field}: ${property} is not a foreign key`]

        return isDeclared(registry, target)
          ? []
          : [`${name}.${field}: ${property} points at undeclared ${target}`]
      })
    })
  })
}

function checkSubjectPaths(registry: DataClassRegistry, tables: readonly PgTable[]): string[] {
  return listDeclaredSubjects(registry).flatMap(({ at, table, link }) => {
    if (!("path" in link)) return []

    let current = table

    for (const property of link.path) {
      const currentTable = findTable(tables, current)
      const target = currentTable ? listForeignKeyTargets(currentTable).get(property) : undefined

      if (!target || !isDeclared(registry, target)) {
        return [`${at}: ${current}.${property} is not a foreign key into a declared table`]
      }

      current = target
    }

    return subjectRoots[link.kind].includes(current)
      ? []
      : [`${at}: path ends at ${current}, not a ${link.kind} root`]
  })
}

function checkReferencedColumns(registry: DataClassRegistry, tables: readonly PgTable[]): string[] {
  const subjectViolations = listDeclaredSubjects(registry).flatMap(({ at, table, link }) => {
    if ("byValue" in link) {
      return [
        ...(link.kinds.length === 0 ? [`${at}: byValue names no kind`] : []),
        ...findMissingColumns(tables, table, at, link.byValue)
      ]
    }

    if (!("polymorphic" in link)) return []

    const { typeColumn, idColumn } = link.polymorphic

    return findMissingColumns(tables, table, at, [typeColumn, idColumn])
  })

  const stateViolations = Object.entries(registry).flatMap(([name, declaration]) =>
    declaration.states ? findMissingColumns(tables, name, name, [declaration.states.column]) : []
  )

  return [...subjectViolations, ...stateViolations]
}

function checkEnumsMapped(registry: DataClassRegistry, tables: readonly PgTable[]): string[] {
  const polymorphicViolations = listDeclaredSubjects(registry).flatMap(({ at, table, link }) =>
    "polymorphic" in link
      ? findUnmappedEnumValues(
          tables,
          table,
          at,
          link.polymorphic.typeColumn,
          link.polymorphic.targets
        )
      : []
  )

  const stateViolations = Object.entries(registry).flatMap(([name, declaration]) =>
    declaration.states
      ? findUnmappedEnumValues(
          tables,
          name,
          name,
          declaration.states.column,
          declaration.states.classes
        )
      : []
  )

  return [...polymorphicViolations, ...stateViolations]
}

function checkPolymorphicTargets(
  registry: DataClassRegistry,
  tables: readonly PgTable[]
): string[] {
  const tableNames = new Set(tables.map((table) => getTableName(table)))

  return listDeclaredSubjects(registry).flatMap(({ at, link }) => {
    if (!("polymorphic" in link)) return []

    return Object.entries(link.polymorphic.targets).flatMap(([value, target]) =>
      target === null || tableNames.has(target)
        ? []
        : [`${at}: ${value} targets no table ${target}`]
    )
  })
}

function checkUploadReferences(registry: DataClassRegistry, tables: readonly PgTable[]): string[] {
  return listDeclaredColumns(registry).flatMap(({ table, property, column }) => {
    const schemaColumn = findColumn(tables, table, property)
    const at = `${table}.${property}`

    if (!column.uploadReference || !schemaColumn) return []

    if (column.uploadReference === "blockUploadIds") {
      return schemaColumn.getSQLType() === "jsonb" ? [] : [`${at}: blockUploadIds is not jsonb`]
    }

    return [
      ...(schemaColumn.getSQLType() === "text" ? [] : [`${at}: storageKey is not text`]),
      ...(column.storage === "file" ? [] : [`${at}: storageKey without storage "file"`])
    ]
  })
}

function checkSecretsAreCredentials(registry: DataClassRegistry): string[] {
  return listDeclaredColumns(registry).flatMap(({ table, property, column, declaration }) => {
    if (column.sensitivity !== "secret") return []

    const classes = resolveColumnClasses(declaration, column)

    return classes?.every((dataClass) => dataClass === "credential")
      ? []
      : [`${table}.${property}: secret but not a credential`]
  })
}

function checkEncryptedColumns(
  registry: DataClassRegistry,
  tables: readonly PgTable[],
  encrypted: readonly EncryptedColumn[]
): string[] {
  return encrypted.flatMap((encryptedColumn) => {
    if (!isDeclared(registry, encryptedColumn.table)) return []

    const at = `${encryptedColumn.table}.${encryptedColumn.column}`
    const property = findProperty(tables, encryptedColumn.table, encryptedColumn.column)
    const declared = property
      ? listDeclaredColumns(registry).find(
          (entry) => entry.table === encryptedColumn.table && entry.property === property
        )
      : undefined

    if (!declared) return [`${at}: encrypted but not declared`]

    const { sensitivity } = declared.column

    return sensitivity === "sensitive" || sensitivity === "secret"
      ? []
      : [`${at}: encrypted but ${sensitivity}`]
  })
}

function checkExportedColumns(
  registry: DataClassRegistry,
  exportTables: readonly ExportTableManifest[]
): string[] {
  return exportTables.flatMap((manifest) =>
    listDeclaredColumns(registry).flatMap(({ table, property, column, declaration }) => {
      if (table !== manifest.table || !manifest.columns.includes(property)) return []

      const isCredential = resolveColumnClasses(declaration, column)?.includes("credential")

      return isCredential || column.sensitivity === "secret"
        ? [`${table}.${property}: exported but ${isCredential ? "a credential" : "secret"}`]
        : []
    })
  )
}

function checkEveryTableDeclared(
  registry: DataClassRegistry,
  tables: readonly PgTable[]
): string[] {
  return tables
    .map((table) => getTableName(table))
    .filter((name) => !isDeclared(registry, name))
    .map((name) => `${name}: not declared`)
}

function checkUploadsInheritFromReferencingColumn(registry: DataClassRegistry): string[] {
  if (!isDeclared(registry, "uploads")) return ["uploads: not declared"]

  return (["class", "subject"] as const).flatMap((field) => {
    const link = registry.uploads[field]

    return typeof link !== "string" && "fromReferencingColumn" in link
      ? []
      : [`uploads.${field}: not fromReferencingColumn`]
  })
}

function checkUploadForeignKeys(registry: DataClassRegistry, tables: readonly PgTable[]): string[] {
  return tables.flatMap((table) => {
    const name = getTableName(table)

    return listUploadForeignKeys(table).flatMap((property) => {
      const at = `${name}.${property}`

      if (!isDeclared(registry, name) || !Object.hasOwn(registry[name].columns, property)) {
        return [`${at}: references uploads.id but is not declared`]
      }

      const tableClass = registry[name].class

      return typeof tableClass !== "string" && "fromReferencingColumn" in tableClass
        ? [`${at}: references uploads.id from a table classed by its referencing column`]
        : []
    })
  })
}

function listUploadForeignKeys(table: PgTable): string[] {
  const properties = new Map(
    Object.entries(getTableColumns(table)).map(([property, column]) => [column.name, property])
  )

  return getTableConfig(table).foreignKeys.flatMap((foreignKey) => {
    const reference = foreignKey.reference()
    const [column] = reference.columns
    const [foreignColumn] = reference.foreignColumns
    const property = column ? properties.get(column.name) : undefined
    const intoUploadsId =
      getTableName(reference.foreignTable) === "uploads" && foreignColumn?.name === "id"

    return reference.columns.length === 1 && property && intoUploadsId ? [property] : []
  })
}

function findTable(tables: readonly PgTable[], name: string): PgTable | undefined {
  return tables.find((table) => getTableName(table) === name)
}

function findColumn(tables: readonly PgTable[], name: string, property: string) {
  const table = findTable(tables, name)

  return table ? getTableColumns(table)[property] : undefined
}

function findProperty(
  tables: readonly PgTable[],
  name: string,
  sqlColumn: string
): string | undefined {
  const table = findTable(tables, name)

  if (!table) return undefined

  const property = Object.entries(getTableColumns(table)).find(
    ([, column]) => column.name === sqlColumn
  )

  return property?.[0]
}

function findMissingColumns(
  tables: readonly PgTable[],
  table: string,
  at: string,
  properties: readonly string[]
): string[] {
  return properties
    .filter((property) => !findColumn(tables, table, property))
    .map((property) => `${at}: names no column ${property}`)
}

function findUnmappedEnumValues(
  tables: readonly PgTable[],
  table: string,
  at: string,
  property: string,
  mapping: Readonly<Record<string, unknown>>
): string[] {
  const column = findColumn(tables, table, property)

  if (!is(column, PgEnumColumn) && !is(column, PgEnumObjectColumn)) return []

  return column.enumValues
    .filter((value) => !(value in mapping))
    .map((value) => `${at}: ${property} value ${value} is not mapped`)
}

// Single-column foreign keys only, by property name, to the SQL name of the table they point at.
function listForeignKeyTargets(table: PgTable): Map<string, string> {
  const properties = new Map(
    Object.entries(getTableColumns(table)).map(([property, column]) => [column.name, property])
  )

  return new Map(
    getTableConfig(table).foreignKeys.flatMap((foreignKey) => {
      const reference = foreignKey.reference()
      const [column] = reference.columns
      const property = column ? properties.get(column.name) : undefined

      if (reference.columns.length !== 1 || !property) return []

      return [[property, getTableName(reference.foreignTable)] as const]
    })
  )
}

function listDeclaredSubjects(registry: DataClassRegistry): DeclaredSubject[] {
  return Object.entries(registry).flatMap(([table, declaration]) => {
    const tableSubject =
      "fromParent" in declaration.subject || "fromReferencingColumn" in declaration.subject
        ? []
        : [{ at: `${table}.subject`, table, link: declaration.subject }]

    const columnSubjects = Object.entries(declaration.columns).flatMap(([property, column]) =>
      column.subject ? [{ at: `${table}.${property}`, table, link: column.subject }] : []
    )

    return [...tableSubject, ...columnSubjects]
  })
}

function listDeclaredColumns(registry: DataClassRegistry) {
  return Object.entries(registry).flatMap(([table, declaration]) =>
    Object.entries(declaration.columns).map(([property, column]) => ({
      table,
      property,
      column,
      declaration
    }))
  )
}

// Every class a column can take: its override, or the table's default and each state's class.
// `undefined` when the class comes from another row, which only a consumer reading rows resolves.
function resolveColumnClasses(
  declaration: TableDeclaration<string>,
  column: ColumnDeclaration<string>
): readonly DataClass[] | undefined {
  if (column.class) return [column.class]

  if (typeof declaration.class !== "string") return undefined

  return [declaration.class, ...Object.values(declaration.states?.classes ?? {})]
}

function isDeclared(registry: DataClassRegistry, table: string): boolean {
  return Object.hasOwn(registry, table)
}

function withTable(
  name: string,
  patch: Partial<TableDeclaration<string>>,
  registry: DataClassRegistry = dataClassRegistry
): DataClassRegistry {
  return { ...registry, [name]: { ...registry[name], ...patch } }
}

function withColumn(
  table: string,
  property: string,
  patch: Partial<ColumnDeclaration<string>>,
  registry: DataClassRegistry = dataClassRegistry
): DataClassRegistry {
  const { columns } = registry[table]

  return withTable(
    table,
    { columns: { ...columns, [property]: { ...columns[property], ...patch } } },
    registry
  )
}

function without(table: string): DataClassRegistry {
  return Object.fromEntries(Object.entries(dataClassRegistry).filter(([name]) => name !== table))
}

describe("the data-class registry", () => {
  test("declares exactly the schema's columns for every declared table", () => {
    expect(checkColumnsMatchSchema(dataClassRegistry, schemaTables)).toEqual([])
  })

  test("inherits only through foreign keys into declared tables", () => {
    expect(checkParentForeignKeys(dataClassRegistry, schemaTables)).toEqual([])
  })

  test("walks every subject path to a root of its kind", () => {
    expect(checkSubjectPaths(dataClassRegistry, schemaTables)).toEqual([])
  })

  test("names only existing columns in by-value, polymorphic and state rules", () => {
    expect(checkReferencedColumns(dataClassRegistry, schemaTables)).toEqual([])
  })

  test("maps every value of an enum that picks a target or a class", () => {
    expect(checkEnumsMapped(dataClassRegistry, schemaTables)).toEqual([])
  })

  test("targets only schema tables from a polymorphic subject", () => {
    expect(checkPolymorphicTargets(dataClassRegistry, schemaTables)).toEqual([])
  })

  test("declares upload references on columns of the matching type", () => {
    expect(checkUploadReferences(dataClassRegistry, schemaTables)).toEqual([])
  })

  test("classes every secret column as a credential", () => {
    expect(checkSecretsAreCredentials(dataClassRegistry)).toEqual([])
  })

  test("declares every encrypted column sensitive or secret", () => {
    expect(checkEncryptedColumns(dataClassRegistry, schemaTables, getEncryptedColumns())).toEqual(
      []
    )
  })

  test("declares every schema table", () => {
    expect(checkEveryTableDeclared(dataClassRegistry, schemaTables)).toEqual([])
  })

  test("classes uploads and names their subject from the referencing column", () => {
    expect(checkUploadsInheritFromReferencingColumn(dataClassRegistry)).toEqual([])
  })

  test("references uploads only from declared columns of tables that class themselves", () => {
    expect(checkUploadForeignKeys(dataClassRegistry, schemaTables)).toEqual([])
  })

  test.each(schema.dataExportScope.enumValues)(
    "exports no credential or secret column when the scope is %s",
    (scope) => {
      expect(checkExportedColumns(dataClassRegistry, getExportTables(scope))).toEqual([])
    }
  )
})

const undeclaredTable = pgTable("ghosts", {
  id: uuid("id").primaryKey(),
  uploadId: uuid("upload_id").references(() => schema.uploads.id)
})

describe("the registry checks", () => {
  test("report a schema column a declaration leaves out and a declared column the schema lacks", () => {
    const { columns } = dataClassRegistry.users
    const registry = withTable("users", {
      columns: {
        ...Object.fromEntries(Object.entries(columns).filter(([property]) => property !== "name")),
        nickname: { sensitivity: "personal", freeText: false }
      }
    })

    expect(checkColumnsMatchSchema(registry, schemaTables)).toEqual([
      "users.name: not declared",
      "users.nickname: no schema column"
    ])
  })

  test("report a declared table the schema does not have", () => {
    const registry = withTable("ghosts", dataClassRegistry.tax_rates)

    expect(checkColumnsMatchSchema(registry, schemaTables)).toEqual(["ghosts: no schema table"])
  })

  test("report a subject fromParent property that is not a foreign key", () => {
    const registry = withTable("accounts", { subject: { fromParent: ["providerId"] } })

    expect(checkParentForeignKeys(registry, schemaTables)).toEqual([
      "accounts.subject: providerId is not a foreign key"
    ])
  })

  test("report a class fromParent foreign key into an undeclared table", () => {
    const registry = withTable("accounts", { class: { fromParent: ["userId"] } }, without("users"))

    expect(checkParentForeignKeys(registry, schemaTables)).toEqual([
      "accounts.class: userId points at undeclared users"
    ])
  })

  test("report a path hop that is not a foreign key", () => {
    const registry = withTable("accounts", {
      subject: { kind: "principal", path: ["userId", "id"] }
    })

    expect(checkSubjectPaths(registry, schemaTables)).toEqual([
      "accounts.subject: users.id is not a foreign key into a declared table"
    ])
  })

  test("report a path that ends at a root of another kind, or an empty path off a root", () => {
    const registry = withTable(
      "accounts",
      { subject: { kind: "party", path: ["userId"] } },
      withTable("sessions", { subject: { kind: "principal", path: [] } })
    )

    expect(checkSubjectPaths(registry, schemaTables)).toEqual([
      "accounts.subject: path ends at users, not a party root",
      "sessions.subject: path ends at sessions, not a principal root"
    ])
  })

  test("report missing by-value, polymorphic and state columns and a by-value with no kind", () => {
    const registry = withTable(
      "webhook_deliveries",
      {
        subject: { polymorphic: { typeColumn: "kind", idColumn: "endpointId", targets: {} } },
        states: { column: "phase", classes: {} }
      },
      withTable("invitations", { subject: { kinds: [], byValue: ["address"] } })
    )

    expect(checkReferencedColumns(registry, schemaTables)).toEqual([
      "invitations.subject: byValue names no kind",
      "invitations.subject: names no column address",
      "webhook_deliveries.subject: names no column kind",
      "webhook_deliveries: names no column phase"
    ])
  })

  test("report an enum value a state rule or a polymorphic subject leaves unmapped", () => {
    const registry = withTable("webhook_deliveries", {
      subject: {
        polymorphic: {
          typeColumn: "status",
          idColumn: "endpointId",
          targets: { pending: "webhook_endpoints", succeeded: "webhook_endpoints" }
        }
      },
      states: { column: "status", classes: { pending: "operationalLog", failed: "operationalLog" } }
    })

    expect(checkEnumsMapped(registry, schemaTables)).toEqual([
      "webhook_deliveries.subject: status value failed is not mapped",
      "webhook_deliveries: status value succeeded is not mapped"
    ])
  })

  test("report a polymorphic target that is not a schema table", () => {
    const registry = withTable("webhook_deliveries", {
      subject: {
        polymorphic: {
          typeColumn: "event",
          idColumn: "endpointId",
          targets: { endpoint: "webhook_endpoints", ghost: "ghosts", instance: null }
        }
      }
    })

    expect(checkPolymorphicTargets(registry, schemaTables)).toEqual([
      "webhook_deliveries.subject: ghost targets no table ghosts"
    ])
  })

  test("report a storageKey reference without storage file and upload references of the wrong type", () => {
    const registry = withColumn(
      "users",
      "image",
      { storage: undefined },
      withColumn("templates", "name", { uploadReference: "blockUploadIds" })
    )

    expect(checkUploadReferences(registry, schemaTables)).toEqual([
      'users.image: storageKey without storage "file"',
      "templates.name: blockUploadIds is not jsonb"
    ])
  })

  test("report a storageKey reference on a column that is not text", () => {
    const registry = withColumn("templates", "blocks", {
      storage: "file",
      uploadReference: "storageKey"
    })

    expect(checkUploadReferences(registry, schemaTables)).toEqual([
      "templates.blocks: storageKey is not text"
    ])
  })

  test("report a secret column whose class is not a credential", () => {
    const registry = withColumn("users", "email", { sensitivity: "secret" })

    expect(checkSecretsAreCredentials(registry)).toEqual([
      "users.email: secret but not a credential"
    ])
  })

  test("report a secret column whose class comes from another row", () => {
    const registry = withColumn("line_items", "description", { sensitivity: "secret" })

    expect(checkSecretsAreCredentials(registry)).toEqual([
      "line_items.description: secret but not a credential"
    ])
  })

  test("report an encrypted column declared normal and one the registry does not name", () => {
    const registry = withColumn("settings", "paymentIban", { sensitivity: "normal" })
    const encrypted = [
      { table: "settings", column: "payment_iban" },
      { table: "settings", column: "payment_pin" }
    ]

    expect(checkEncryptedColumns(registry, schemaTables, encrypted)).toEqual([
      "settings.payment_iban: encrypted but normal",
      "settings.payment_pin: encrypted but not declared"
    ])
  })

  test("report an exported column classed as a credential or declared secret", () => {
    const registry = withColumn(
      "settings",
      "businessName",
      { class: "credential" },
      withColumn("tax_rates", "name", { sensitivity: "secret" })
    )

    expect(checkExportedColumns(registry, getExportTables("instance"))).toEqual([
      "settings.businessName: exported but a credential",
      "tax_rates.name: exported but secret"
    ])
  })

  test("report a schema table the registry leaves out", () => {
    const tables = [...schemaTables, undeclaredTable]

    expect(checkEveryTableDeclared(without("projects"), tables)).toEqual([
      "projects: not declared",
      "ghosts: not declared"
    ])
  })

  test("report uploads classed or linked to a subject other than by the referencing column", () => {
    const registry = withTable("uploads", { class: "operationalLog", subject: { kind: "none" } })

    expect(checkUploadsInheritFromReferencingColumn(registry)).toEqual([
      "uploads.class: not fromReferencingColumn",
      "uploads.subject: not fromReferencingColumn"
    ])
    expect(checkUploadsInheritFromReferencingColumn(without("uploads"))).toEqual([
      "uploads: not declared"
    ])
  })

  test("report a foreign key into uploads from an undeclared column or a table classed by its referencing column", () => {
    const { columns } = dataClassRegistry.expenses
    const registry = withTable(
      "attachments",
      { class: { fromReferencingColumn: true } },
      withTable("expenses", {
        columns: Object.fromEntries(
          Object.entries(columns).filter(([property]) => property !== "receiptUploadId")
        )
      })
    )

    expect(checkUploadForeignKeys(registry, [...schemaTables, undeclaredTable])).toEqual([
      "attachments.uploadId: references uploads.id from a table classed by its referencing column",
      "expenses.receiptUploadId: references uploads.id but is not declared",
      "ghosts.uploadId: references uploads.id but is not declared"
    ])
  })
})

describe("the environment stub", () => {
  test("returns the encryption key when a module reads it", () => {
    expect(env.REMIT_ENCRYPTION_KEY).toBe(stubbedEnvironment.REMIT_ENCRYPTION_KEY)
  })

  test("throws when a module reads any other environment key", () => {
    expect(() => env.DATABASE_URL).toThrow("DATABASE_URL")
  })
})
