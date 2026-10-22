// Normative numeric limits (SPEC §3, §3.12).

/** Maximum decompressed ContractPlain / Response size (bytes). */
export const LIMIT = 8_388_608
/** Maximum Payload_C size (bytes). */
export const MAX_PAYLOAD_BYTES = 1_048_576
/** Maximum Payload_R size (bytes). */
export const MAX_RESPONSE_PAYLOAD_BYTES = 262_144

export const TITLE_MAX_CHARS = 200
export const NAME_MAX_CHARS = 100
export const FILE_NAME_MAX_CHARS = 200
export const LABEL_MAX_CHARS = 100
export const FILL_VALUE_MAX_CHARS = 200
export const REASON_MAX_CHARS = 500

export const PAGES_MAX = 500
export const TEXT_SIZES_MAX = 256
export const TEXT_RUNS_MAX = 200_000
export const GRAPHICS_MAX = 20_000
export const FIELDS_MAX = 500

export const SIZE_QQ_MIN = 16
export const SIZE_QQ_MAX = 1600
export const ANGLE_DD_MAX = 3599
export const STROKE_W_MIN = 1
export const STROKE_W_MAX = 50
export const FIELD_MIN_WH_Q = 40

export const STROKES_MAX = 255
export const STROKE_POINTS_MIN = 2
export const STROKE_POINTS_MAX = 2048
export const FIELD_POINTS_MAX = 16_384
export const FILLS_POINTS_MAX = 131_072

export const RENDER_PROFILE_V1 = 1
export const BSC_VERSION = 1
