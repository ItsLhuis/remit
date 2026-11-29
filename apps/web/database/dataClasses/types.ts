import { type Table } from "drizzle-orm"

export type DataClass =
  | "fiscalDocument"
  | "ledger"
  | "supportingVoucher"
  | "correspondence"
  | "contractEvidence"
  | "partyMaster"
  | "contactPoint"
  | "prospect"
  | "candidate"
  | "hr"
  | "consentEvidence"
  | "suppression"
  | "operationalLog"
  | "securityLog"
  | "audit"
  | "credential"
  | "configuration"
  | "principal"
  | "workRecord"
  | "quote"

export type Sensitivity = "normal" | "personal" | "sensitive" | "secret"

export type SubjectKind = "party" | "principal"

export type ColumnKey<TTable extends Table> = keyof TTable["_"]["columns"] & string

// The row takes its class or subject from another row: the parent one of the named foreign keys
// points at, or, for `uploads`, the row whose column references the upload.
export type InheritedLink<TKey extends string> =
  { fromParent: readonly TKey[] } | { fromReferencingColumn: true }

// A path names foreign-key properties hop by hop: the first is a column of the declaring table, each
// next one a column of the table the previous hop points at. An empty path marks the row itself as a
// subject root.
export type SubjectLink<TKey extends string> =
  | { kind: SubjectKind; path: readonly [] | readonly [TKey, ...string[]] }
  | { kinds: readonly SubjectKind[]; byValue: readonly TKey[] }
  | {
      polymorphic: {
        typeColumn: TKey
        idColumn: TKey
        targets: Readonly<Record<string, string | null>>
      }
    }
  | { kind: "none" }
  | { kind: "indirect" }

export type UploadReference = "storageKey" | "blockUploadIds"

export type ColumnDeclaration<TKey extends string> = {
  sensitivity: Sensitivity
  freeText: boolean
  class?: DataClass
  subject?: SubjectLink<TKey>
  storage?: "file"
  uploadReference?: UploadReference
}

export type StatesRule<TKey extends string> = {
  column: TKey
  classes: Readonly<Record<string, DataClass>>
}

export type TableDeclaration<TKey extends string> = {
  class: DataClass | InheritedLink<TKey>
  subject: SubjectLink<TKey> | InheritedLink<TKey>
  states?: StatesRule<TKey>
  columns: Readonly<Record<TKey, ColumnDeclaration<TKey>>>
}

export type DataClassRegistry = Readonly<Record<string, TableDeclaration<string>>>

// The tables whose rows are themselves a subject: a subject path of a kind ends at one of them.
export const subjectRoots: Readonly<Record<SubjectKind, readonly string[]>> = {
  party: ["clients", "client_contacts", "leads"],
  principal: ["users"]
}
