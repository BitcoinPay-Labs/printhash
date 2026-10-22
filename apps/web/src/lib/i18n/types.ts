import type { messages } from "./messages.js"

export type Locale = "ja" | "en"
export type Messages = (typeof messages)["ja"]
