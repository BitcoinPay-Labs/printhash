/* 表示の書式。時刻は端末のタイムゾーンで書く */

export function shortHash(value: string, head = 8, tail = 6): string {
    if (value.length <= head + tail + 1) return value
    return `${value.slice(0, head)}…${value.slice(-tail)}`
}

/* UNIX ミリ秒を、日付と時刻で書く。tag は i18n.tag */
export function formatDateTimeMs(ms: number, tag: string): string {
    return new Intl.DateTimeFormat(tag, { dateStyle: "medium", timeStyle: "short" }).format(new Date(ms))
}

export function formatDateTimeSec(sec: number, tag: string): string {
    return formatDateTimeMs(sec * 1000, tag)
}

export function formatTimeMs(ms: number, tag: string): string {
    return new Intl.DateTimeFormat(tag, { timeStyle: "medium" }).format(new Date(ms))
}
