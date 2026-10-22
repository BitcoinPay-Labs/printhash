// Hand-built raw DEFLATE "zero bomb" generator for the SPEC §3.12 mandatory test.
//
// One dynamic-Huffman block: literal 0x00, then k copies of <length 258,
// distance 1> (2 bits each: lit/len code "0" for symbol 285, distance code "0"),
// then `tail` literal zeros and end-of-block. Output = 1 + 258·k + tail bytes of
// 0x00. For 1 GiB: k = 4161790, tail = 3 → exactly 2^30 bytes in ~1.04 MB.

class BitWriter {
    private readonly buf: Uint8Array
    private pos = 0

    constructor(maxBits: number) {
        this.buf = new Uint8Array(Math.ceil(maxBits / 8) + 1)
    }

    /** Write `n` bits of `value`, LSB first (DEFLATE header fields / extra bits). */
    bits(value: number, n: number): void {
        for (let i = 0; i < n; i++) {
            if ((value >>> i) & 1) this.buf[this.pos >> 3]! |= 1 << (this.pos & 7)
            this.pos++
        }
    }

    /** Write a Huffman code of length `len`, MSB first. */
    code(code: number, len: number): void {
        for (let i = len - 1; i >= 0; i--) this.bits((code >>> i) & 1, 1)
    }

    /** Append `n` zero bits (the buffer is zero-initialised). */
    zeros(n: number): void {
        this.pos += n
    }

    finish(): Uint8Array {
        return this.buf.slice(0, Math.ceil(this.pos / 8))
    }
}

export function zeroBomb(totalBytes: number): Uint8Array {
    if (totalBytes < 1) throw new RangeError("totalBytes must be ≥ 1")
    const k = Math.floor((totalBytes - 1) / 258)
    const tail = totalBytes - 1 - 258 * k
    const w = new BitWriter(2 * k + 2 * tail + 4096)
    w.bits(1, 1) // BFINAL
    w.bits(2, 2) // BTYPE = dynamic
    w.bits(286 - 257, 5) // HLIT
    w.bits(1 - 1, 5) // HDIST
    w.bits(18 - 4, 4) // HCLEN
    // Code-length code lengths in RFC 1951 order 16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1
    const clOrder = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1]
    const clLen: Record<number, number> = { 18: 1, 2: 2, 1: 2 }
    for (const sym of clOrder) w.bits(clLen[sym] ?? 0, 3)
    // Canonical codes: sym18 = "0", sym1 = "10", sym2 = "11".
    const CL1 = () => w.code(0b10, 2)
    const CL2 = () => w.code(0b11, 2)
    const CL18 = (repeat: number) => {
        w.code(0b0, 1)
        w.bits(repeat - 11, 7)
    }
    CL2() // lit 0: length 2
    CL18(138) // lit 1..138
    CL18(117) // lit 139..255
    CL2() // lit 256 (EOB): length 2
    CL18(28) // lit 257..284
    CL1() // lit 285: length 1
    CL1() // dist 0: length 1
    // Lit/len canonical codes: 285 = "0", 0 = "10", 256 = "11"; dist 0 = "0".
    w.code(0b10, 2) // literal 0x00
    w.zeros(2 * k) // k × (len 258 "0", dist 1 "0")
    for (let i = 0; i < tail; i++) w.code(0b10, 2)
    w.code(0b11, 2) // end of block
    return w.finish()
}
