// BSC1 contract data model — one-to-one with docs/onchain/SPEC.md §3.
// Types only. Units: q = 1/10 pt, qq = 1/4 pt, dd = 0.1°. Coordinates are in the
// display frame of SPEC §3.0 (origin bottom-left, +y up), all integers.

/** 33-byte compressed secp256k1 public key. */
export type PubKey33 = Uint8Array

/** Tx outpoint as stored in META.anchor: txid in internal byte order + vout. */
export interface Outpoint {
    /** 32 bytes, internal (little-endian) byte order. */
    readonly txid: Uint8Array
    readonly vout: number
}

export enum Locale {
    En = 0,
    Ja = 1,
}

export interface Meta {
    readonly title: string
    readonly createdAt: number
    readonly issuerPub: PubKey33
    readonly counterpartyPub: PubKey33
    readonly issuerName: string
    readonly counterpartyName: string
    /** 0 = no expiry, otherwise UNIX seconds. */
    readonly expiresAt: number
    readonly locale: Locale
    /** Always 1 in v1. */
    readonly renderProfile: 1
    readonly anchor: Outpoint
}

export interface Source {
    /** 32 bytes. Issuer's declaration only (SPEC §3.4). */
    readonly pdfSha256: Uint8Array
    readonly pdfSize: number
    readonly fileName: string
}

export interface Page {
    readonly w_q: number
    readonly h_q: number
}

/** Text run orientation (SPEC §3.6 flags). */
export type RunOrientation =
    | { readonly kind: "quarter"; readonly k: 0 | 1 | 2 | 3 }
    | { readonly kind: "angle"; readonly angle_dd: number }
    | { readonly kind: "vertical" }

/** A text run with absolute coordinates (the codec handles delta encoding). */
export interface TextRun {
    /** 1-based page number. */
    readonly page: number
    /** Baseline origin (horizontal) or vertical-writing origin (vertical), q. */
    readonly x_q: number
    readonly y_q: number
    readonly size_qq: number
    readonly width_q: number
    readonly orientation: RunOrientation
    /** flags bit2 — recorded but not rendered in v1. */
    readonly boldGuess: boolean
    readonly text: string
}

export enum GraphicKind {
    Line = 1,
    StrokedRect = 2,
    FilledRect = 3,
}

/** A graphics element with absolute coordinates. */
export type Graphic =
    | {
          readonly page: number
          readonly kind: GraphicKind.Line | GraphicKind.StrokedRect
          readonly x1_q: number
          readonly y1_q: number
          readonly x2_q: number
          readonly y2_q: number
          readonly strokeW_q: number
      }
    | {
          readonly page: number
          readonly kind: GraphicKind.FilledRect
          readonly x1_q: number
          readonly y1_q: number
          readonly x2_q: number
          readonly y2_q: number
          /** 0 = black … 255 = white. */
          readonly gray: number
      }

export enum FieldType {
    Signature = 1,
    Text = 2,
    Date = 3,
    Stamp = 4,
}

export enum Party {
    Issuer = 0,
    Counterparty = 1,
}

export interface Field {
    readonly type: FieldType
    readonly assignee: Party
    readonly page: number
    readonly x_q: number
    readonly y_q: number
    readonly w_q: number
    readonly h_q: number
    /** 0 = auto (text/date) ; always 0 for signature/stamp. */
    readonly fontSize_qq: number
    readonly required: boolean
    readonly label: string
}

/** One stroke: absolute field-local points in q (origin = field bottom-left, +y up). */
export type Stroke = ReadonlyArray<readonly [number, number]>

export type Fill =
    | { readonly fieldIndex: number; readonly kind: "text"; readonly value: string }
    | { readonly fieldIndex: number; readonly kind: "strokes"; readonly strokes: ReadonlyArray<Stroke> }

export interface Doc {
    readonly version: 1
    readonly meta: Meta
    readonly source: Source
    readonly pages: ReadonlyArray<Page>
    readonly text: ReadonlyArray<TextRun>
    /** Omitted section ⇔ empty array. */
    readonly graphics: ReadonlyArray<Graphic>
    readonly fields: ReadonlyArray<Field>
    /** Issuer fills (assignee = Issuer). */
    readonly fills: ReadonlyArray<Fill>
}

/** SPEC §3.10 — decoded form keeps the exact bytes that were hashed/signed. */
export interface ContractPlain {
    readonly doc: Doc
    /** Exact Doc bytes (D = SHA-256(docBytes)). */
    readonly docBytes: Uint8Array
    /** DER issuer signature, raw bytes. */
    readonly sigI: Uint8Array
}

export enum ResponseType {
    Accept = 1,
    Decline = 2,
    Cancel = 3,
}

export interface Response {
    readonly version: 1
    readonly type: ResponseType
    /** 32 bytes, internal byte order. */
    readonly contractTxid: Uint8Array
    /** 32 bytes = H(Doc). */
    readonly d: Uint8Array
    /** Signer-declared UNIX seconds — display only. */
    readonly signedAt: number
    /** Counterparty fills (ACCEPT only). */
    readonly fills: ReadonlyArray<Fill>
    readonly reason: string
    readonly signerPub: PubKey33
    /** DER signature, raw bytes. */
    readonly sigR: Uint8Array
}

/** SPEC §6 status names. */
export type ContractStatus =
    | "BAD_ID"
    | "NOT_FOUND"
    | "UNAVAILABLE"
    | "NOT_A_CONTRACT"
    | "NOT_A_PARTY"
    | "INVALID"
    | "PENDING"
    | "EXPIRED"
    | "SUBMITTED"
    | "EXECUTED"
    | "LATE_ACCEPT"
    | "DECLINED"
    | "CANCELLED"
    | "INVALID_RESPONSE"

export type Finality = "unconfirmed" | "1conf" | "final"

/** SPEC §7.3 inclusion result. */
export type Inclusion = "CONFIRMED_2SRC" | "RELAY_ONLY" | "FAILED" | "MOCK"

/** SPEC §9.2 render modes. */
export type RenderMode =
    | "PREVIEW"
    | "PENDING"
    | "EXPIRED"
    | "SUBMITTED"
    | "EXECUTED_UNCONFIRMED"
    | "EXECUTED"
    | "LATE_ACCEPT"
    | "DECLINED"
    | "CANCELLED"
    | "INVALID"

export interface RenderInput {
    readonly contract: ContractPlain
    readonly response: Response | null
    /** Display-order hex. */
    readonly txid1: string | null
    readonly txid2: string | null
    readonly h2: number | null
    readonly inclusion2: Inclusion | null
    readonly mode: RenderMode
}
