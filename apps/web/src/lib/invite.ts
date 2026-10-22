/* SPEC §8.1 の招待のリンク。このオリジンの /new?to=<pub66> */

export function inviteLink(origin: string, pubHex: string): string {
    if (!/^0[23][0-9a-f]{64}$/.test(pubHex))
        throw new Error("inviteLink: expected a compressed public key (66 lower-case hex)")
    return `${origin.replace(/\/+$/, "")}/new?to=${pubHex}`
}

/* /new の ?to= を読む。鍵としての解釈（§1.3）は相手の入力欄で行う */
export function inviteTarget(search: string): string | null {
    const to = new URLSearchParams(search).get("to")
    if (to === null) return null
    const v = to.trim()
    return v === "" || v.length > 200 ? null : v
}
