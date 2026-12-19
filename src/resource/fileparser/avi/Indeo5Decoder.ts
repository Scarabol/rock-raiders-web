/*
 * Based on FFmpeg's Indeo Video Interactive decoder.
 * Copyright (c) 2009-2011 Maxim Poliakovski
 * Modified 2026-12-19.
 *
 * This file is free software; you can redistribute it and/or modify it under
 * the terms of the GNU Lesser General Public License, version 2.1 or later.
 * It is distributed without any warranty; without even the implied warranty
 * of merchantability or fitness for a particular purpose. See
 * public/LICENSE-FFMPEG-LGPL-2.1 for the license text.
 */
import { AVIVideoDecoder } from './AVIVideoStream'
import { AVIVideoFormat } from './AVI'
import { ByteStreamReader } from '../../../core/ByteStreamReader'
import { ff_ivi_direct_scan_4x4, ff_ivi_horizontal_scan_8x8, ff_ivi_rvmap_tabs, ff_ivi_vertical_scan_8x8, ivi5_base_quant_4x4_inter, ivi5_base_quant_4x4_intra, ivi5_base_quant_8x8_inter, ivi5_base_quant_8x8_intra, ivi5_common_pic_sizes, ivi5_scale_quant_4x4_inter, ivi5_scale_quant_4x4_intra, ivi5_scale_quant_8x8_inter, ivi5_scale_quant_8x8_intra, ivi_blk_huff_desc, ivi_mb_huff_desc, IVIHuffDesc, RVMapDesc } from './Indeo5'

class BitStreamReader {
    private bitBuffer: number = 0
    private bitCount: number = 0

    constructor(private reader: ByteStreamReader) {
    }

    get bitPosition(): number {
        return this.reader.offset * 8 - this.bitCount
    }

    getBits(n: number): number {
        let val = 0
        let bitsRead = 0
        while (n > 0) {
            if (this.bitCount === 0) {
                this.bitBuffer = this.reader.read8()
                this.bitCount = 8
            }
            const bitsToRead = Math.min(n, this.bitCount)
            const chunk = this.bitBuffer & ((1 << bitsToRead) - 1)
            val |= chunk << bitsRead
            this.bitBuffer >>= bitsToRead
            this.bitCount -= bitsToRead
            bitsRead += bitsToRead
            n -= bitsToRead
        }
        return val >>> 0
    }

    getBits1(): number {
        return this.getBits(1)
    }

    skipBits(n: number): void {
        this.getBits(n)
    }

    alignGetBits(): void {
        this.bitCount = 0
    }
}

class VLC {
    table: { [key: string]: number } = {}
    bits: number = 0

    constructor(bits: number) {
        this.bits = bits
    }

    init(codes: number[], bits: number[], symbols: number[]) {
        for (let i = 0; i < codes.length; i++) {
            this.table[codes[i] + ':' + bits[i]] = symbols[i]
        }
    }
}

function ivi_create_huff_from_desc(cb: IVIHuffDesc): VLC {
    const vlc = new VLC(13) // IVI_VLC_BITS
    let pos = 0
    const codewords: number[] = []
    const bits: number[] = []
    const symbols: number[] = []
    for (let i = 0; i < cb.num_rows; i++) {
        const codes_per_row = 1 << cb.xbits[i]
        const not_last_row = (i !== cb.num_rows - 1) ? 1 : 0
        const prefix = ((1 << i) - 1) << (cb.xbits[i] + not_last_row)
        for (let j = 0; j < codes_per_row; j++) {
            if (pos >= 256) break
            const bitLen = i + cb.xbits[i] + not_last_row
            if (bitLen > 13) throw new Error('Invalid descriptor')
            const codeword = prefix | j
            codewords.push(codeword)
            bits.push(Math.max(bitLen, 1))
            symbols.push(pos)
            pos++
        }
    }
    vlc.init(codewords, bits, symbols)
    return vlc
}

function get_vlc2(gb: BitStreamReader, vlc: VLC): number {
    let code = 0
    let bits = 0
    for (let i = 0; i < vlc.bits; i++) {
        code = (code << 1) | gb.getBits1()
        bits++
        const key = code + ':' + bits
        if (vlc.table[key] !== undefined) {
            return vlc.table[key]
        }
    }
    throw new Error('VLC decode error')
}

function IVI_TOSIGNED(val: number): number {
    return (-(((val) >> 1) ^ -((val) & 1)))
}

function ivi_scale_mv(mv: number, mv_scale: number): number {
    return (mv + (mv > 0 ? 1 : 0) + (mv_scale - 1)) >> mv_scale
}

const ff_zigzag_direct = [
    0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
]

function inverseSlant8(src: Int32Array, srcOff: number, srcStride: number, dst: Int32Array | Int16Array, dstOff: number, dstStride: number, shift: number) {
    const s1 = src[srcOff], s4 = src[srcOff + srcStride], s8 = src[srcOff + 2 * srcStride], s5 = src[srcOff + 3 * srcStride]
    const s2 = src[srcOff + 4 * srcStride], s6 = src[srcOff + 5 * srcStride], s3 = src[srcOff + 6 * srcStride], s7 = src[srcOff + 7 * srcStride]
    let t4 = s5 + (((s4 * 4) - s5 + 4) >> 3)
    let t5 = s4 + ((-s4 - (s5 * 4) + 4) >> 3)
    let t1 = s1 + t5
    t5 = s1 - t5
    let t2 = s2 + s6
    let t6 = s2 - s6
    let t7 = s7 + s3
    let t3 = s7 - s3
    t4 += s8
    let t8 = t4 - 2 * s8
    let t0 = t1 - t2
    t1 += t2
    t2 = t0
    t0 = ((t4 + 2 * t3 + 2) >> 2) + t4
    t3 = ((2 * t4 - t3 + 2) >> 2) - t3
    t4 = t0
    t0 = t5 - t6
    t5 += t6
    t6 = t0
    t0 = ((t8 + 2 * t7 + 2) >> 2) + t8
    t7 = ((2 * t8 - t7 + 2) >> 2) - t7
    t8 = t0
    t0 = t1 - t4
    t1 += t4
    t4 = t0
    t0 = t2 - t3
    t2 += t3
    t3 = t0
    t0 = t5 - t8
    t5 += t8
    t8 = t0
    t0 = t6 - t7
    t6 += t7
    t7 = t0
    dst[dstOff] = shift ? (t1 + 1) >> 1 : t1
    dst[dstOff + dstStride] = shift ? (t2 + 1) >> 1 : t2
    dst[dstOff + 2 * dstStride] = shift ? (t3 + 1) >> 1 : t3
    dst[dstOff + 3 * dstStride] = shift ? (t4 + 1) >> 1 : t4
    dst[dstOff + 4 * dstStride] = shift ? (t5 + 1) >> 1 : t5
    dst[dstOff + 5 * dstStride] = shift ? (t6 + 1) >> 1 : t6
    dst[dstOff + 6 * dstStride] = shift ? (t7 + 1) >> 1 : t7
    dst[dstOff + 7 * dstStride] = shift ? (t8 + 1) >> 1 : t8
}

function ff_ivi_row_slant8(input: Int32Array, output: Int16Array, pitch: number) {
    for (let i = 0; i < 8; i++) inverseSlant8(input, i * 8, 1, output, i * pitch, 1, 1)
}

function ff_ivi_col_slant8(input: Int32Array, output: Int16Array, pitch: number) {
    for (let i = 0; i < 8; i++) inverseSlant8(input, i, 8, output, i, pitch, 1)
}

function ff_ivi_dc_row_slant(input: Int32Array, output: Int16Array, pitch: number, size: number) {
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) output[y * pitch + x] = y ? 0 : (input[0] + 1) >> 1
}

function ff_ivi_dc_col_slant(input: Int32Array, output: Int16Array, pitch: number, size: number) {
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) output[y * pitch + x] = x ? 0 : (input[0] + 1) >> 1
}

function ff_ivi_put_pixels_8x8(input: Int32Array, output: Int16Array, pitch: number) {
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) output[y * pitch + x] = input[y * 8 + x]
}

function ff_ivi_put_dc_pixel_8x8(input: Int32Array, output: Int16Array, pitch: number, size: number) {
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) output[y * pitch + x] = x || y ? 0 : input[0]
}

function ff_ivi_inverse_slant_8x8(inData: Int32Array, outData: Int16Array, pitch: number, flags: Uint8Array) {
    const intermediate = new Int32Array(64)
    for (let i = 0; i < 8; i++) {
        if (flags[i]) {
            inverseSlant8(inData, i, 8, intermediate, i, 8, 0)
        }
    }
    for (let i = 0; i < 8; i++) {
        inverseSlant8(intermediate, i * 8, 1, outData, i * pitch, 1, 1)
    }
}

function ff_ivi_inverse_slant_4x4(inData: Int32Array, outData: Int16Array, pitch: number, flags: Uint8Array) {
    const src = inData
    const dst = new Int32Array(16)
    let i, t0, t1, t2, t3, t4
    for (i = 0; i < 4; i++) {
        if (flags[i]) {
            const s1 = src[i], s4 = src[i + 4], s2 = src[i + 8], s3 = src[i + 12]
            t1 = s1 + s2
            t2 = s1 - s2
            t4 = (((s4 + s3 * 2 + 2) >> 2) + s4)
            t3 = ((((s4 * 2 - s3 + 2) >> 2) - s3))
            t0 = t1 - t4
            t1 = t1 + t4
            t4 = t0
            t0 = t2 - t3
            t2 = t2 + t3
            t3 = t0
            dst[i] = t1
            dst[i + 4] = t2
            dst[i + 8] = t3
            dst[i + 12] = t4
        } else {
            dst[i] = dst[i + 4] = dst[i + 8] = dst[i + 12] = 0
        }
    }
    let outOff = 0
    for (i = 0; i < 4; i++) {
        const rowOff = i * 4
        if (!dst[rowOff] && !dst[rowOff + 1] && !dst[rowOff + 2] && !dst[rowOff + 3]) {
            outData[outOff] = outData[outOff + 1] = outData[outOff + 2] = outData[outOff + 3] = 0
        } else {
            const s1 = dst[rowOff], s4 = dst[rowOff + 1], s2 = dst[rowOff + 2], s3 = dst[rowOff + 3]
            t1 = s1 + s2
            t2 = s1 - s2
            t4 = (((s4 + s3 * 2 + 2) >> 2) + s4)
            t3 = ((((s4 * 2 - s3 + 2) >> 2) - s3))
            t0 = t1 - t4
            t1 = t1 + t4
            t4 = t0
            t0 = t2 - t3
            t2 = t2 + t3
            t3 = t0
            outData[outOff] = (t1 + 1) >> 1
            outData[outOff + 1] = (t2 + 1) >> 1
            outData[outOff + 2] = (t3 + 1) >> 1
            outData[outOff + 3] = (t4 + 1) >> 1
        }
        outOff += pitch
    }
}

function ff_ivi_dc_slant_2d(inData: Int32Array, outData: Int16Array, pitch: number, blk_size: number) {
    const dc_coeff = (inData[0] + 1) >> 1
    let outOff = 0
    for (let y = 0; y < blk_size; y++) {
        for (let x = 0; x < blk_size; x++) {
            outData[outOff + x] = dc_coeff
        }
        outOff += pitch
    }
}

function ff_ivi_mc_8x8(buf: Int16Array, bufOff: number, ref_buf: Int16Array, refOff: number, pitch: number, mc_type: number, isDelta: boolean) {
    let i, j, wptr
    switch (mc_type) {
        case 0: // fullpel
            for (i = 0; i < 8; i++) {
                for (j = 0; j < 8; j++) buf[bufOff + j] = isDelta ? buf[bufOff + j] + ref_buf[refOff + j] : ref_buf[refOff + j]
                bufOff += pitch
                refOff += pitch
            }
            break
        case 1: // horizontal halfpel
            for (i = 0; i < 8; i++) {
                for (j = 0; j < 8; j++) buf[bufOff + j] = isDelta ? buf[bufOff + j] + ((ref_buf[refOff + j] + ref_buf[refOff + j + 1]) >> 1) : ((ref_buf[refOff + j] + ref_buf[refOff + j + 1]) >> 1)
                bufOff += pitch
                refOff += pitch
            }
            break
        case 2: // vertical halfpel
            wptr = refOff + pitch
            for (i = 0; i < 8; i++) {
                for (j = 0; j < 8; j++) buf[bufOff + j] = isDelta ? buf[bufOff + j] + ((ref_buf[refOff + j] + ref_buf[wptr + j]) >> 1) : ((ref_buf[refOff + j] + ref_buf[wptr + j]) >> 1)
                bufOff += pitch
                refOff += pitch
                wptr += pitch
            }
            break
        case 3: // vertical and horizontal halfpel
            wptr = refOff + pitch
            for (i = 0; i < 8; i++) {
                for (j = 0; j < 8; j++) buf[bufOff + j] = isDelta ? buf[bufOff + j] + ((ref_buf[refOff + j] + ref_buf[refOff + j + 1] + ref_buf[wptr + j] + ref_buf[wptr + j + 1]) >> 2) : ((ref_buf[refOff + j] + ref_buf[refOff + j + 1] + ref_buf[wptr + j] + ref_buf[wptr + j + 1]) >> 2)
                bufOff += pitch
                refOff += pitch
                wptr += pitch
            }
            break
    }
}

function ff_ivi_mc_4x4(buf: Int16Array, bufOff: number, ref_buf: Int16Array, refOff: number, pitch: number, mc_type: number, isDelta: boolean) {
    let i, j, wptr
    switch (mc_type) {
        case 0: // fullpel
            for (i = 0; i < 4; i++) {
                for (j = 0; j < 4; j++) buf[bufOff + j] = isDelta ? buf[bufOff + j] + ref_buf[refOff + j] : ref_buf[refOff + j]
                bufOff += pitch
                refOff += pitch
            }
            break
        case 1: // horizontal halfpel
            for (i = 0; i < 4; i++) {
                for (j = 0; j < 4; j++) buf[bufOff + j] = isDelta ? buf[bufOff + j] + ((ref_buf[refOff + j] + ref_buf[refOff + j + 1]) >> 1) : ((ref_buf[refOff + j] + ref_buf[refOff + j + 1]) >> 1)
                bufOff += pitch
                refOff += pitch
            }
            break
        case 2: // vertical halfpel
            wptr = refOff + pitch
            for (i = 0; i < 4; i++) {
                for (j = 0; j < 4; j++) buf[bufOff + j] = isDelta ? buf[bufOff + j] + ((ref_buf[refOff + j] + ref_buf[wptr + j]) >> 1) : ((ref_buf[refOff + j] + ref_buf[wptr + j]) >> 1)
                bufOff += pitch
                refOff += pitch
                wptr += pitch
            }
            break
        case 3: // vertical and horizontal halfpel
            wptr = refOff + pitch
            for (i = 0; i < 4; i++) {
                for (j = 0; j < 4; j++) buf[bufOff + j] = isDelta ? buf[bufOff + j] + ((ref_buf[refOff + j] + ref_buf[refOff + j + 1] + ref_buf[wptr + j] + ref_buf[wptr + j + 1]) >> 2) : ((ref_buf[refOff + j] + ref_buf[refOff + j + 1] + ref_buf[wptr + j] + ref_buf[wptr + j + 1]) >> 2)
                bufOff += pitch
                refOff += pitch
                wptr += pitch
            }
            break
    }
}

// noinspection JSUnusedGlobalSymbols
enum FrameType {
    FRAMETYPE_INTRA = 0,
    FRAMETYPE_INTER = 1,
    FRAMETYPE_INTER_SCAL = 2,
    FRAMETYPE_INTER_NOREF = 3,
    FRAMETYPE_NULL = 4,
}

interface IVIPicConfig {
    pic_width: number
    pic_height: number
    chroma_width: number
    chroma_height: number
    tile_width: number
    tile_height: number
    luma_bands: number
    chroma_bands: number
}

interface IVIMbInfo {
    xpos: number
    ypos: number
    buf_offs: number
    type: number
    cbp: number
    q_delta: number
    mv_x: number
    mv_y: number
}

interface IVITile {
    xpos: number
    ypos: number
    width: number
    height: number
    mb_size: number
    is_empty: number
    data_size: number
    num_MBs: number
    mbs: IVIMbInfo[]
    ref_mbs: IVIMbInfo[] | null
}

interface IVIHuffTab {
    tab_sel: number
    tab: VLC | null
    cust_desc: IVIHuffDesc
    cust_tab: VLC | null
}

interface IVIBandDesc {
    plane: number
    band_num: number
    width: number
    height: number
    pitch: number
    buf: Int16Array | null
    ref_buf: Int16Array | null
    bufs: (Int16Array | null)[]
    is_empty: number
    mb_size: number
    blk_size: number
    is_halfpel: number
    inherit_mv: number
    inherit_qdelta: number
    qdelta_present: number
    glob_quant: number
    scan: number[] | null
    blk_vlc: IVIHuffTab
    num_corr: number
    corr: number[]
    rvmap_sel: number
    rv_map: RVMapDesc | null
    num_tiles: number
    tiles: IVITile[]
    inv_transform: ((inData: Int32Array, outData: Int16Array, pitch: number, flags: Uint8Array) => void) | null
    transform_size: number
    dc_transform: ((inData: Int32Array, outData: Int16Array, pitch: number, blk_size: number) => void) | null
    is_2d_trans: number
    bufsize: number
    intra_base: number[] | null
    inter_base: number[] | null
    intra_scale: number[] | null
    inter_scale: number[] | null
}

interface IVIPlaneDesc {
    width: number
    height: number
    num_bands: number
    bands: IVIBandDesc[]
}

class IVI45DecContext {
    gb: BitStreamReader
    rvmap_tabs: RVMapDesc[] = []
    frame_num: number = 0
    frame_type: number = 0
    prev_frame_type: number = 0
    is_scalable: number = 0
    frame_flags: number = 0
    pic_conf: IVIPicConfig = { pic_width: 0, pic_height: 0, chroma_width: 0, chroma_height: 0, tile_width: 0, tile_height: 0, luma_bands: 0, chroma_bands: 0 }
    planes: IVIPlaneDesc[] = []
    buf_switch: number = 0
    dst_buf: number = 0
    ref_buf: number = 0
    ref2_buf: number = 0
    inter_scal: number = 0
    mb_vlc: IVIHuffTab = { tab_sel: 0, tab: null, cust_desc: { num_rows: 0, xbits: [] }, cust_tab: null }
    gop_invalid: number = 1

    constructor(reader: BitStreamReader) {
        this.gb = reader
    }
}

export class Indeo5Decoder implements AVIVideoDecoder {
    private ctx: IVI45DecContext | null = null
    private readonly ivi_mb_vlc_tabs: VLC[] = []
    private readonly ivi_blk_vlc_tabs: VLC[] = []

    constructor(readonly videoFormat: AVIVideoFormat) {
        for (let i = 0; i < 8; i++) {
            this.ivi_mb_vlc_tabs[i] = ivi_create_huff_from_desc(ivi_mb_huff_desc[i])
            this.ivi_blk_vlc_tabs[i] = ivi_create_huff_from_desc(ivi_blk_huff_desc[i])
        }
    }

    decodeFrame(_previousFrame: ImageData, aviReader: ByteStreamReader): ImageData {
        try {
            return this.decodeFrameInternal(aviReader)
        } catch (error) {
            if (this.ctx) this.ctx.gop_invalid = 1
            throw error
        }
    }

    private decodeFrameInternal(aviReader: ByteStreamReader): ImageData {
        const bitReader = new BitStreamReader(aviReader)
        if (!this.ctx) {
            this.ctx = new IVI45DecContext(bitReader)
            this.decodeInit(this.ctx)
        } else {
            this.ctx.gb = bitReader
        }
        this.decode_pic_hdr(this.ctx)
        if (this.ctx.gop_invalid) throw new Error('Indeo 5 stream requires a key frame')
        this.switch_buffers(this.ctx)
        if (this.is_nonnull_frame(this.ctx)) {
            for (let p = 0; p < 3; p++) {
                for (let b = 0; b < this.ctx.planes[p].num_bands; b++) {
                    this.decode_band(this.ctx, this.ctx.planes[p].bands[b])
                }
            }
        }
        const width = this.ctx.planes[0].width
        const height = this.ctx.planes[0].height
        const output = new ImageData(width, height)
        const yPlane = this.ctx.is_scalable ? this.recomposeLuma(this.ctx.planes[0]) : this.ctx.planes[0].bands[0].buf
        const uPlane = this.ctx.planes[2].bands[0].buf
        const vPlane = this.ctx.planes[1].bands[0].buf
        const yPitch = this.ctx.is_scalable ? width : this.ctx.planes[0].bands[0].pitch
        const uPitch = this.ctx.planes[2].bands[0].pitch
        const vPitch = this.ctx.planes[1].bands[0].pitch
        if (!yPlane || !uPlane || !vPlane) throw new Error('Missing decoded image plane')
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const Y = Math.min(255, Math.max(0, yPlane[y * yPitch + x] + 128))
                const U = Math.min(255, Math.max(0, uPlane[(y >> 2) * uPitch + (x >> 2)] + 128))
                const V = Math.min(255, Math.max(0, vPlane[(y >> 2) * vPitch + (x >> 2)] + 128))
                const C = Y - 16
                const D = U - 128
                const E = V - 128
                const R = Math.min(255, Math.max(0, (298 * C + 409 * E + 128) >> 8))
                const G = Math.min(255, Math.max(0, (298 * C - 100 * D - 208 * E + 128) >> 8))
                const B = Math.min(255, Math.max(0, (298 * C + 516 * D + 128) >> 8))
                const idx = (y * width + x) * 4
                output.data[idx] = R
                output.data[idx + 1] = G
                output.data[idx + 2] = B
                output.data[idx + 3] = 255
            }
        }
        return output
    }

    private recomposeLuma(plane: IVIPlaneDesc): Int16Array {
        const [ll, hl, lh, hh] = plane.bands
        if (!ll.buf || !hl.buf || !lh.buf || !hh.buf) throw new Error('Missing wavelet band')
        const output = new Int16Array(plane.width * plane.height)
        const at = (band: IVIBandDesc, x: number, y: number): number => {
            x = Math.max(0, Math.min(band.width - 1, x))
            y = Math.max(0, Math.min(band.height - 1, y))
            return band.buf![y * band.pitch + x]
        }
        for (let y = 0; y < plane.height; y += 2) {
            for (let x = 0; x < plane.width; x += 2) {
                const bx = x >> 1, by = y >> 1
                const a = at(ll, bx, by), ar = at(ll, bx + 1, by), ad = at(ll, bx, by + 1), adr = at(ll, bx + 1, by + 1)
                const b = at(hl, bx, by), ba = at(hl, bx, by - 1), br = at(hl, bx + 1, by)
                const bar = at(hl, bx + 1, by - 1), bd = at(hl, bx, by + 1), bdr = at(hl, bx + 1, by + 1)
                const c = at(lh, bx, by), cl = at(lh, bx - 1, by), cr = at(lh, bx + 1, by)
                const cb = at(lh, bx, by + 1), cbl = at(lh, bx - 1, by + 1), cbr = at(lh, bx + 1, by + 1)
                const d = at(hh, bx, by), dl = at(hh, bx - 1, by), dr = at(hh, bx + 1, by)
                const da = at(hh, bx, by - 1), dal = at(hh, bx - 1, by - 1), dar = at(hh, bx + 1, by - 1)
                const db = at(hh, bx, by + 1), dbl = at(hh, bx - 1, by + 1), dbr = at(hh, bx + 1, by + 1)
                const bVert = 2 * ba - 12 * b + bd, brVert = bar - 6 * br + bdr
                const cHoriz = cl - 6 * c + cr, cbHoriz = cbl - 6 * cb + cbr
                const dlVert = dal - 6 * dl + dbl, dVert = da - 6 * d + db, drVert = dar - 6 * dr + dbr
                const p0 = 16 * a + 8 * (b + ba + cl + c) + 4 * (dal + dl + da + d)
                const p1 = 8 * (a + ar) + 4 * (b + ba + br + bar + cHoriz) + 2 * (dal + dl - 6 * (da + d) + dar + dr)
                const p2 = 8 * (a + ad) + 4 * (bVert + cl + c + cbl + cb) + 2 * (dlVert + dVert)
                const p3 = 4 * (a + ar + ad + adr) + 2 * (bVert + brVert + cHoriz + cbHoriz) + dlVert - 6 * dVert + drVert
                output[y * plane.width + x] = Math.max(-128, Math.min(127, p0 >> 6))
                if (x + 1 < plane.width) output[y * plane.width + x + 1] = Math.max(-128, Math.min(127, p1 >> 6))
                if (y + 1 < plane.height) {
                    output[(y + 1) * plane.width + x] = Math.max(-128, Math.min(127, p2 >> 6))
                    if (x + 1 < plane.width) output[(y + 1) * plane.width + x + 1] = Math.max(-128, Math.min(127, p3 >> 6))
                }
            }
        }
        return output
    }

    private decodeInit(ctx: IVI45DecContext) {
        ctx.gop_invalid = 1
        ctx.rvmap_tabs = ff_ivi_rvmap_tabs.map(map => ({
            ...map,
            runtab: [...map.runtab],
            valtab: [...map.valtab],
        }))
        ctx.pic_conf.pic_width = this.videoFormat.biWidth
        ctx.pic_conf.pic_height = this.videoFormat.biHeight
        ctx.pic_conf.chroma_width = (this.videoFormat.biWidth + 3) >> 2
        ctx.pic_conf.chroma_height = (this.videoFormat.biHeight + 3) >> 2
        ctx.pic_conf.tile_width = this.videoFormat.biWidth
        ctx.pic_conf.tile_height = this.videoFormat.biHeight
        ctx.pic_conf.luma_bands = ctx.pic_conf.chroma_bands = 1
        this.ff_ivi_init_planes(ctx.planes, ctx.pic_conf)
        ctx.buf_switch = 0
        ctx.inter_scal = 0
    }

    private ff_ivi_init_planes(planes: IVIPlaneDesc[], cfg: IVIPicConfig) {
        planes[0] = { width: cfg.pic_width, height: cfg.pic_height, num_bands: cfg.luma_bands, bands: [] }
        planes[1] = { width: cfg.chroma_width, height: cfg.chroma_height, num_bands: cfg.chroma_bands, bands: [] }
        planes[2] = { width: cfg.chroma_width, height: cfg.chroma_height, num_bands: cfg.chroma_bands, bands: [] }
        for (let p = 0; p < 3; p++) {
            const b_width = planes[p].num_bands === 1 ? planes[p].width : (planes[p].width + 1) >> 1
            const b_height = planes[p].num_bands === 1 ? planes[p].height : (planes[p].height + 1) >> 1
            const align_fac = p ? 8 : 16
            const width_aligned = (b_width + align_fac - 1) & ~(align_fac - 1)
            const height_aligned = (b_height + align_fac - 1) & ~(align_fac - 1)
            const buf_size = width_aligned * height_aligned
            for (let b = 0; b < planes[p].num_bands; b++) {
                planes[p].bands[b] = {
                    plane: p, band_num: b, width: b_width, height: b_height, pitch: width_aligned, bufsize: buf_size,
                    buf: null, ref_buf: null, bufs: [null, null, null, null], is_empty: 0, mb_size: 0, blk_size: 0,
                    is_halfpel: 0, inherit_mv: 0, inherit_qdelta: 0, qdelta_present: 0, glob_quant: 0, scan: null,
                    blk_vlc: { tab_sel: 0, tab: null, cust_desc: { num_rows: 0, xbits: [] }, cust_tab: null },
                    num_corr: 0, corr: new Array(122), rvmap_sel: 0, rv_map: null, num_tiles: 0, tiles: [], inv_transform: null,
                    transform_size: 0, dc_transform: null, is_2d_trans: 0, intra_base: null, inter_base: null,
                    intra_scale: null, inter_scale: null,
                }
            }
        }
    }

    private ff_ivi_init_tiles(planes: IVIPlaneDesc[], tile_width: number, tile_height: number) {
        for (let p = 0; p < 3; p++) {
            let t_width = !p ? tile_width : (tile_width + 3) >> 2
            let t_height = !p ? tile_height : (tile_height + 3) >> 2
            if (!p && planes[0].num_bands === 4) {
                if (t_width % 2 || t_height % 2) throw new Error('Odd scalable tile dimensions are unsupported')
                t_width >>= 1
                t_height >>= 1
            }
            if (t_width <= 0 || t_height <= 0) throw new Error('Invalid tile size')
            for (let b = 0; b < planes[p].num_bands; b++) {
                const band = planes[p].bands[b]
                const x_tiles = Math.floor((band.width + t_width - 1) / t_width)
                const y_tiles = Math.floor((band.height + t_height - 1) / t_height)
                band.num_tiles = x_tiles * y_tiles
                band.tiles = []
                let ref_tile = planes[0].bands[0].tiles
                let ref_tile_idx = 0
                for (let y = 0; y < band.height; y += t_height) {
                    for (let x = 0; x < band.width; x += t_width) {
                        const tile: IVITile = {
                            xpos: x, ypos: y, mb_size: band.mb_size,
                            width: Math.min(band.width - x, t_width), height: Math.min(band.height - y, t_height),
                            is_empty: 0, data_size: 0, num_MBs: 0, mbs: [], ref_mbs: null,
                        }
                        tile.num_MBs = Math.floor((tile.width + band.mb_size - 1) / band.mb_size) * Math.floor((tile.height + band.mb_size - 1) / band.mb_size)
                        tile.mbs = new Array(tile.num_MBs).fill(null).map(() => ({ xpos: 0, ypos: 0, buf_offs: 0, type: 0, cbp: 0, q_delta: 0, mv_x: 0, mv_y: 0 }))
                        if (p || b) {
                            if (!ref_tile[ref_tile_idx] || tile.num_MBs !== ref_tile[ref_tile_idx].num_MBs) throw new Error('Reference tile mismatch')
                            tile.ref_mbs = ref_tile[ref_tile_idx].mbs
                            ref_tile_idx++
                        }
                        band.tiles.push(tile)
                    }
                }
            }
        }
    }

    private ff_ivi_dec_huff_desc(gb: BitStreamReader, desc_coded: number, which_tab: number, huff_tab: IVIHuffTab) {
        if (!desc_coded) {
            huff_tab.tab = which_tab ? this.ivi_blk_vlc_tabs[7] : this.ivi_mb_vlc_tabs[7]
            return
        }
        huff_tab.tab_sel = gb.getBits(3)
        if (huff_tab.tab_sel === 7) {
            const new_huff: IVIHuffDesc = { num_rows: gb.getBits(4), xbits: [] }
            if (!new_huff.num_rows) throw new Error('Invalid huffman descriptor')
            for (let i = 0; i < new_huff.num_rows; i++) new_huff.xbits[i] = gb.getBits(4)
            huff_tab.cust_desc = new_huff
            huff_tab.cust_tab = ivi_create_huff_from_desc(new_huff)
            huff_tab.tab = huff_tab.cust_tab
        } else {
            huff_tab.tab = which_tab ? this.ivi_blk_vlc_tabs[huff_tab.tab_sel] : this.ivi_mb_vlc_tabs[huff_tab.tab_sel]
        }
    }

    private skipHeaderExtension(gb: BitStreamReader) {
        let length: number
        do {
            length = gb.getBits(8)
            gb.skipBits(length * 8)
        } while (length)
    }

    private decode_band_hdr(ctx: IVI45DecContext, band: IVIBandDesc) {
        const band_flags = ctx.gb.getBits(8)
        if (band_flags & 1) {
            band.is_empty = 1
            return
        }
        if (ctx.frame_flags & 0x80) ctx.gb.skipBits(24)
        band.is_empty = 0
        band.inherit_mv = band_flags & 2
        band.inherit_qdelta = band_flags & 8
        band.qdelta_present = band_flags & 4
        if (!band.qdelta_present) band.inherit_qdelta = 1
        band.num_corr = 0
        if (band_flags & 0x10) {
            band.num_corr = ctx.gb.getBits(8)
            if (band.num_corr > 61) throw new Error('Too many corrections')
            for (let i = 0; i < band.num_corr * 2; i++) band.corr[i] = ctx.gb.getBits(8)
        }
        band.rvmap_sel = (band_flags & 0x40) ? ctx.gb.getBits(3) : 8
        this.ff_ivi_dec_huff_desc(ctx.gb, band_flags & 0x80, 1, band.blk_vlc)
        if (ctx.gb.getBits1()) ctx.gb.skipBits(16) // checksum
        band.glob_quant = ctx.gb.getBits(5)
        if (band_flags & 0x20) {
            ctx.gb.alignGetBits()
            this.skipHeaderExtension(ctx.gb)
        }
        ctx.gb.alignGetBits()
    }

    private ivi_dec_tile_data_size(gb: BitStreamReader): number {
        let len = 0
        if (gb.getBits1()) {
            len = gb.getBits(8)
            if (len === 255) len = gb.getBits(24)
        }
        gb.alignGetBits()
        return len
    }

    private decode_mb_info(ctx: IVI45DecContext, band: IVIBandDesc, tile: IVITile) {
        let x, y, mv_x = 0, mv_y = 0, mv_delta, offs, mb_offset, mv_scale, blks_per_mb
        let mb: IVIMbInfo, ref_mb: IVIMbInfo | null
        const row_offset = band.mb_size * band.pitch
        offs = tile.ypos * band.pitch + tile.xpos
        if (!tile.ref_mbs && ((band.qdelta_present && band.inherit_qdelta) || band.inherit_mv)) throw new Error('Invalid MB info')
        mv_scale = (ctx.planes[0].bands[0].mb_size >> 3) - (band.mb_size >> 3)
        let mb_idx = 0, ref_mb_idx = 0
        for (y = tile.ypos; y < (tile.ypos + tile.height); y += band.mb_size) {
            mb_offset = offs
            for (x = tile.xpos; x < (tile.xpos + tile.width); x += band.mb_size) {
                mb = tile.mbs[mb_idx]
                ref_mb = tile.ref_mbs ? tile.ref_mbs[ref_mb_idx] : null
                mb.xpos = x
                mb.ypos = y
                mb.buf_offs = mb_offset
                if (ctx.gb.getBits1()) {
                    if (ctx.frame_type === FrameType.FRAMETYPE_INTRA) throw new Error('Empty macroblock in intra frame')
                    mb.type = 1
                    mb.cbp = 0
                    mb.q_delta = 0
                    if (!band.plane && !band.band_num && (ctx.frame_flags & 8)) {
                        mb.q_delta = get_vlc2(ctx.gb, ctx.mb_vlc.tab!)
                        mb.q_delta = IVI_TOSIGNED(mb.q_delta)
                    }
                    mb.mv_x = mb.mv_y = 0
                    if (band.inherit_mv && ref_mb) {
                        if (mv_scale) {
                            mb.mv_x = ivi_scale_mv(ref_mb.mv_x, mv_scale)
                            mb.mv_y = ivi_scale_mv(ref_mb.mv_y, mv_scale)
                        } else {
                            mb.mv_x = ref_mb.mv_x
                            mb.mv_y = ref_mb.mv_y
                        }
                    }
                } else {
                    if (band.inherit_mv && ref_mb) {
                        mb.type = ref_mb.type
                    } else if (ctx.frame_type === FrameType.FRAMETYPE_INTRA) {
                        mb.type = 0
                    } else {
                        mb.type = ctx.gb.getBits1()
                    }
                    blks_per_mb = band.mb_size !== band.blk_size ? 4 : 1
                    mb.cbp = ctx.gb.getBits(blks_per_mb)
                    mb.q_delta = 0
                    if (band.qdelta_present) {
                        if (band.inherit_qdelta) {
                            if (ref_mb) mb.q_delta = ref_mb.q_delta
                        } else if (mb.cbp || (!band.plane && !band.band_num && (ctx.frame_flags & 8))) {
                            mb.q_delta = get_vlc2(ctx.gb, ctx.mb_vlc.tab!)
                            mb.q_delta = IVI_TOSIGNED(mb.q_delta)
                        }
                    }
                    if (!mb.type) {
                        mb.mv_x = mb.mv_y = 0
                    } else {
                        if (band.inherit_mv && ref_mb) {
                            if (mv_scale) {
                                mb.mv_x = ivi_scale_mv(ref_mb.mv_x, mv_scale)
                                mb.mv_y = ivi_scale_mv(ref_mb.mv_y, mv_scale)
                            } else {
                                mb.mv_x = ref_mb.mv_x
                                mb.mv_y = ref_mb.mv_y
                            }
                        } else {
                            mv_delta = get_vlc2(ctx.gb, ctx.mb_vlc.tab!)
                            mv_y += IVI_TOSIGNED(mv_delta)
                            mv_delta = get_vlc2(ctx.gb, ctx.mb_vlc.tab!)
                            mv_x += IVI_TOSIGNED(mv_delta)
                            mb.mv_x = mv_x
                            mb.mv_y = mv_y
                        }
                    }
                }
                mb_idx++
                if (tile.ref_mbs) ref_mb_idx++
                mb_offset += band.mb_size
            }
            offs += row_offset
        }
        ctx.gb.alignGetBits()
    }

    private ivi_mc(band: IVIBandDesc, offs: number, mv_x: number, mv_y: number, mc_type: number, isDelta: boolean) {
        if (!band.buf || !band.ref_buf) throw new Error('Missing motion compensation buffer')
        if (mc_type === -1) throw new Error('Bidirectional motion compensation is unsupported')
        const mc_func = band.blk_size === 8 ? ff_ivi_mc_8x8 : ff_ivi_mc_4x4
        mc_func(band.buf, offs, band.ref_buf, offs + mv_y * band.pitch + mv_x, band.pitch, mc_type, isDelta)
    }

    private validateMotion(band: IVIBandDesc, mb: IVIMbInfo) {
        const shift = band.is_halfpel
        const dx = mb.mv_x >> shift, dy = mb.mv_y >> shift
        const extraX = mb.mv_x & shift, extraY = mb.mv_y & shift
        if (mb.xpos + dx < 0 || mb.ypos + dy < 0 ||
            mb.xpos + dx + band.mb_size + extraX > band.pitch ||
            mb.ypos + dy + band.mb_size + extraY > band.bufsize / band.pitch) {
            throw new Error('Indeo 5 motion vector is outside the reference frame')
        }
    }

    private ivi_process_empty_tile(ctx: IVI45DecContext, band: IVIBandDesc, tile: IVITile) {
        if (!band.buf || !band.ref_buf) throw new Error('Missing reference buffer for empty tile')
        const mvScale = (ctx.planes[0].bands[0].mb_size >> 3) - (band.mb_size >> 3)
        const clearFirst = !band.qdelta_present && !band.plane && !band.band_num
        let needMotion = false
        let index = 0
        for (let y = tile.ypos; y < tile.ypos + tile.height; y += band.mb_size) {
            for (let x = tile.xpos; x < tile.xpos + tile.width; x += band.mb_size) {
                const mb = tile.mbs[index]
                const ref = tile.ref_mbs?.[index]
                mb.xpos = x
                mb.ypos = y
                mb.buf_offs = y * band.pitch + x
                mb.type = 1
                mb.cbp = 0
                if (clearFirst) {
                    mb.q_delta = band.glob_quant
                    mb.mv_x = mb.mv_y = 0
                }
                if (ref) {
                    if (band.inherit_qdelta) mb.q_delta = ref.q_delta
                    if (band.inherit_mv) {
                        mb.mv_x = mvScale ? ivi_scale_mv(ref.mv_x, mvScale) : ref.mv_x
                        mb.mv_y = mvScale ? ivi_scale_mv(ref.mv_y, mvScale) : ref.mv_y
                        needMotion ||= !!(mb.mv_x || mb.mv_y)
                        this.validateMotion(band, mb)
                    }
                }
                index++
            }
        }
        if (band.inherit_mv && needMotion) {
            const blocks = band.mb_size === band.blk_size ? 1 : 4
            for (const mb of tile.mbs) {
                let mvX = mb.mv_x, mvY = mb.mv_y, mcType = 0
                if (band.is_halfpel) {
                    mcType = ((mvY & 1) << 1) | (mvX & 1)
                    mvX >>= 1
                    mvY >>= 1
                }
                for (let block = 0; block < blocks; block++) {
                    const offset = mb.buf_offs + band.blk_size * ((block & 1) + (block >> 1) * band.pitch)
                    this.ivi_mc(band, offset, mvX, mvY, mcType, false)
                }
            }
        } else {
            for (let y = 0; y < tile.height; y++) {
                const offset = (tile.ypos + y) * band.pitch + tile.xpos
                band.buf.set(band.ref_buf.subarray(offset, offset + tile.width), offset)
            }
        }
    }

    private ivi_decode_coded_blocks(gb: BitStreamReader, band: IVIBandDesc, mv_x: number, mv_y: number, prev_dc: { val: number }, is_intra: number, mc_type: number, quant: number, offs: number) {
        const base_tab = is_intra ? band.intra_base : band.inter_base
        const rvmap = band.rv_map
        const col_flags = new Uint8Array(8)
        const trvec = new Int32Array(64)
        let sym = 0, lo, hi, q, pos, run, val
        const blk_size = band.blk_size
        const num_coeffs = blk_size * blk_size
        const col_mask = blk_size - 1
        let scan_pos = -1
        if (!band.scan || !base_tab || !rvmap || !band.blk_vlc.tab || !band.inv_transform || !band.buf) {
            throw new Error('Incomplete Indeo 5 band configuration')
        }
        while (scan_pos <= num_coeffs) {
            sym = get_vlc2(gb, band.blk_vlc.tab)
            if (sym === rvmap.eob_sym) break
            if (sym === rvmap.esc_sym) {
                run = get_vlc2(gb, band.blk_vlc.tab) + 1
                lo = get_vlc2(gb, band.blk_vlc.tab)
                hi = get_vlc2(gb, band.blk_vlc.tab)
                val = IVI_TOSIGNED((hi << 6) | lo)
            } else {
                if (sym >= 256) throw new Error('Invalid symbol')
                run = rvmap.runtab[sym]
                val = rvmap.valtab[sym]
            }
            scan_pos += run
            if (scan_pos >= num_coeffs || scan_pos < 0) break
            pos = band.scan[scan_pos]
            q = (base_tab[pos] * quant) >> 9
            if (q > 1) val = val * q + (val > 0 ? 1 : (val < 0 ? -1 : 0)) * (((q ^ 1) - 1) >> 1)
            trvec[pos] = val
            col_flags[pos & col_mask] |= (val !== 0 ? 1 : 0)
        }
        if (scan_pos < 0 || (scan_pos >= num_coeffs && sym !== rvmap.eob_sym)) throw new Error('Scan error')
        if (is_intra && band.is_2d_trans) {
            prev_dc.val += trvec[0]
            trvec[0] = prev_dc.val
            col_flags[0] |= (prev_dc.val !== 0 ? 1 : 0)
        }
        band.inv_transform(trvec, band.buf.subarray(offs), band.pitch, col_flags)
        if (!is_intra) this.ivi_mc(band, offs, mv_x, mv_y, mc_type, true)
    }

    private ivi_decode_blocks(gb: BitStreamReader, band: IVIBandDesc, tile: IVITile) {
        let mbn, blk, num_blocks, blk_size, is_intra, mc_type = 0, mv_x = 0, mv_y = 0, cbp, quant, buf_offs
        let prev_dc = { val: 0 }
        let mb: IVIMbInfo, scale_tab: number[] | null
        blk_size = band.blk_size
        num_blocks = (band.mb_size !== blk_size) ? 4 : 1
        for (mbn = 0; mbn < tile.num_MBs; mbn++) {
            mb = tile.mbs[mbn]
            is_intra = !mb.type
            cbp = mb.cbp
            buf_offs = mb.buf_offs
            quant = band.glob_quant + mb.q_delta
            quant = Math.max(0, Math.min(quant, 23))
            scale_tab = is_intra ? band.intra_scale : band.inter_scale
            if (scale_tab) quant = scale_tab[quant]
            if (!is_intra) {
                this.validateMotion(band, mb)
                mv_x = mb.mv_x
                mv_y = mb.mv_y
                if (band.is_halfpel) {
                    mc_type = ((mv_y & 1) << 1) | (mv_x & 1)
                    mv_x >>= 1
                    mv_y >>= 1
                }
                if (mb.type === 2) mc_type = -1
            }
            for (blk = 0; blk < num_blocks; blk++) {
                if (blk & 1) {
                    buf_offs += blk_size
                } else if (blk === 2) {
                    buf_offs -= blk_size
                    buf_offs += blk_size * band.pitch
                }
                if (cbp & 1) {
                    this.ivi_decode_coded_blocks(gb, band, mv_x, mv_y, prev_dc, is_intra ? 1 : 0, mc_type, quant, buf_offs)
                } else {
                    if (is_intra) {
                        if (!band.dc_transform || !band.buf) throw new Error('Incomplete Indeo 5 band configuration')
                        band.dc_transform(new Int32Array([prev_dc.val]), band.buf.subarray(buf_offs), band.pitch, blk_size)
                    } else {
                        this.ivi_mc(band, buf_offs, mv_x, mv_y, mc_type, false)
                    }
                }
                cbp >>= 1
            }
        }
        gb.alignGetBits()
    }

    private decode_band(ctx: IVI45DecContext, band: IVIBandDesc) {
        if (!band.bufs[ctx.dst_buf]) band.bufs[ctx.dst_buf] = new Int16Array(band.bufsize)
        if (!band.bufs[ctx.ref_buf]) band.bufs[ctx.ref_buf] = new Int16Array(band.bufsize)
        band.buf = band.bufs[ctx.dst_buf]
        band.ref_buf = band.bufs[ctx.ref_buf]
        this.decode_band_hdr(ctx, band)
        if (band.is_empty) throw new Error('Empty Indeo 5 band')
        band.rv_map = ctx.rvmap_tabs[band.rvmap_sel]
        for (let i = 0; i < band.num_corr; i++) {
            const idx1 = band.corr[i * 2], idx2 = band.corr[i * 2 + 1]
            const tempRun = band.rv_map.runtab[idx1]
            band.rv_map.runtab[idx1] = band.rv_map.runtab[idx2]
            band.rv_map.runtab[idx2] = tempRun
            const tempVal = band.rv_map.valtab[idx1]
            band.rv_map.valtab[idx1] = band.rv_map.valtab[idx2]
            band.rv_map.valtab[idx2] = tempVal
            if (idx1 === band.rv_map.eob_sym || idx2 === band.rv_map.eob_sym) band.rv_map.eob_sym ^= idx1 ^ idx2
            if (idx1 === band.rv_map.esc_sym || idx2 === band.rv_map.esc_sym) band.rv_map.esc_sym ^= idx1 ^ idx2
        }
        try {
            let tileStart = ctx.gb.bitPosition
            for (let t = 0; t < band.num_tiles; t++) {
                const tile = band.tiles[t]
                tile.is_empty = ctx.gb.getBits1()
                if (tile.is_empty) {
                    this.ivi_process_empty_tile(ctx, band, tile)
                } else {
                    tile.data_size = this.ivi_dec_tile_data_size(ctx.gb)
                    if (!tile.data_size) throw new Error('Invalid tile data size')
                    this.decode_mb_info(ctx, band, tile)
                    this.ivi_decode_blocks(ctx.gb, band, tile)
                    if (((ctx.gb.bitPosition - tileStart) >> 3) !== tile.data_size) throw new Error('Tile data size mismatch')
                    tileStart += tile.data_size * 8
                }
            }
        } finally {
            for (let i = band.num_corr - 1; i >= 0; i--) {
                const idx1 = band.corr[i * 2], idx2 = band.corr[i * 2 + 1]
                const tempRun = band.rv_map.runtab[idx1]
                band.rv_map.runtab[idx1] = band.rv_map.runtab[idx2]
                band.rv_map.runtab[idx2] = tempRun
                const tempVal = band.rv_map.valtab[idx1]
                band.rv_map.valtab[idx1] = band.rv_map.valtab[idx2]
                band.rv_map.valtab[idx2] = tempVal
                if (idx1 === band.rv_map.eob_sym || idx2 === band.rv_map.eob_sym) band.rv_map.eob_sym ^= idx1 ^ idx2
                if (idx1 === band.rv_map.esc_sym || idx2 === band.rv_map.esc_sym) band.rv_map.esc_sym ^= idx1 ^ idx2
            }
        }
        ctx.gb.alignGetBits()
    }

    private switch_buffers(ctx: IVI45DecContext) {
        switch (ctx.prev_frame_type) {
            case FrameType.FRAMETYPE_INTRA:
            case FrameType.FRAMETYPE_INTER:
                ctx.buf_switch ^= 1
                ctx.dst_buf = ctx.buf_switch
                ctx.ref_buf = ctx.buf_switch ^ 1
                break
            case FrameType.FRAMETYPE_INTER_SCAL:
                if (!ctx.inter_scal) {
                    ctx.ref2_buf = 2
                    ctx.inter_scal = 1
                }
                const temp = ctx.dst_buf
                ctx.dst_buf = ctx.ref2_buf
                ctx.ref2_buf = temp
                ctx.ref_buf = ctx.ref2_buf
                break
        }
        switch (ctx.frame_type) {
            case FrameType.FRAMETYPE_INTRA:
                ctx.buf_switch = 0
                ctx.inter_scal = 0
                ctx.dst_buf = ctx.buf_switch
                ctx.ref_buf = ctx.buf_switch ^ 1
                break
            case FrameType.FRAMETYPE_INTER:
                ctx.inter_scal = 0
                ctx.dst_buf = ctx.buf_switch
                ctx.ref_buf = ctx.buf_switch ^ 1
                break
        }
    }

    private is_nonnull_frame(ctx: IVI45DecContext): boolean {
        return ctx.frame_type !== FrameType.FRAMETYPE_NULL
    }

    private decode_gop_header(ctx: IVI45DecContext) {
        const gop_flags = ctx.gb.getBits(8)
        if (gop_flags & 1) ctx.gb.skipBits(16) // gop_hdr_size
        if (gop_flags & 0x20) throw new Error('Password-protected Indeo 5 video is unsupported')
        let tile_size = (gop_flags & 0x40) ? 64 << ctx.gb.getBits(2) : 0
        if (tile_size > 256) throw new Error('Invalid tile size')
        const pic_conf: IVIPicConfig = { ...ctx.pic_conf }
        pic_conf.luma_bands = ctx.gb.getBits(2) * 3 + 1
        pic_conf.chroma_bands = ctx.gb.getBits1() * 3 + 1
        const is_scalable = pic_conf.luma_bands !== 1 || pic_conf.chroma_bands !== 1
        if (is_scalable && (pic_conf.luma_bands !== 4 || pic_conf.chroma_bands !== 1)) throw new Error('Unsupported scalability')
        const pic_size_indx = ctx.gb.getBits(4)
        if (pic_size_indx === 15) {
            pic_conf.pic_height = ctx.gb.getBits(13)
            pic_conf.pic_width = ctx.gb.getBits(13)
        } else {
            pic_conf.pic_height = ivi5_common_pic_sizes[pic_size_indx * 2 + 1] << 2
            pic_conf.pic_width = ivi5_common_pic_sizes[pic_size_indx * 2] << 2
        }
        if (!pic_conf.pic_width || !pic_conf.pic_height) throw new Error('Invalid Indeo 5 picture dimensions')
        if (gop_flags & 2) throw new Error('YV12 not supported')
        pic_conf.chroma_height = (pic_conf.pic_height + 3) >> 2
        pic_conf.chroma_width = (pic_conf.pic_width + 3) >> 2
        if (!tile_size) {
            pic_conf.tile_height = pic_conf.pic_height
            pic_conf.tile_width = pic_conf.pic_width
        } else {
            pic_conf.tile_height = pic_conf.tile_width = tile_size
        }
        let blk_size_changed = false
        if (pic_conf.pic_width !== ctx.pic_conf.pic_width || pic_conf.pic_height !== ctx.pic_conf.pic_height ||
            pic_conf.luma_bands !== ctx.pic_conf.luma_bands || pic_conf.chroma_bands !== ctx.pic_conf.chroma_bands ||
            pic_conf.tile_width !== ctx.pic_conf.tile_width || pic_conf.tile_height !== ctx.pic_conf.tile_height || ctx.gop_invalid) {
            this.ff_ivi_init_planes(ctx.planes, pic_conf)
            ctx.pic_conf = pic_conf
            ctx.is_scalable = is_scalable ? 1 : 0
            blk_size_changed = true
        }
        for (let p = 0; p <= 1; p++) {
            for (let i = 0; i < (!p ? pic_conf.luma_bands : pic_conf.chroma_bands); i++) {
                const band = ctx.planes[p].bands[i]
                band.is_halfpel = ctx.gb.getBits1()
                let mb_size = ctx.gb.getBits1()
                let blk_size = 8 >> ctx.gb.getBits1()
                mb_size = blk_size << (mb_size ? 0 : 1)
                if (p === 0 && blk_size === 4) throw new Error('4x4 luma blocks not supported')
                if (mb_size !== band.mb_size || blk_size !== band.blk_size) {
                    band.mb_size = mb_size
                    band.blk_size = blk_size
                    blk_size_changed = true
                }
                if (ctx.gb.getBits1()) throw new Error('Extended transform info not supported')
                switch ((p << 2) + i) {
                    case 0:
                        band.inv_transform = ff_ivi_inverse_slant_8x8
                        band.dc_transform = ff_ivi_dc_slant_2d
                        band.scan = ff_zigzag_direct
                        band.transform_size = 8
                        break
                    case 1:
                        band.inv_transform = ff_ivi_row_slant8
                        band.dc_transform = ff_ivi_dc_row_slant
                        band.scan = ff_ivi_vertical_scan_8x8
                        band.transform_size = 8
                        break
                    case 2:
                        band.inv_transform = ff_ivi_col_slant8
                        band.dc_transform = ff_ivi_dc_col_slant
                        band.scan = ff_ivi_horizontal_scan_8x8
                        band.transform_size = 8
                        break
                    case 3:
                        band.inv_transform = ff_ivi_put_pixels_8x8
                        band.dc_transform = ff_ivi_put_dc_pixel_8x8
                        band.scan = ff_ivi_horizontal_scan_8x8
                        band.transform_size = 8
                        break
                    case 4:
                        band.inv_transform = ff_ivi_inverse_slant_4x4
                        band.dc_transform = ff_ivi_dc_slant_2d
                        band.scan = ff_ivi_direct_scan_4x4
                        band.transform_size = 4
                        break
                }
                band.is_2d_trans = (band.inv_transform === ff_ivi_inverse_slant_8x8 || band.inv_transform === ff_ivi_inverse_slant_4x4) ? 1 : 0
                if (band.transform_size !== band.blk_size) throw new Error('Transform and block size mismatch')
                let quant_mat = !p ? ((pic_conf.luma_bands > 1) ? i + 1 : 0) : 5
                if (band.blk_size === 8) {
                    if (quant_mat >= 5) throw new Error('quant_mat too large')
                    band.intra_base = ivi5_base_quant_8x8_intra[quant_mat]
                    band.inter_base = ivi5_base_quant_8x8_inter[quant_mat]
                    band.intra_scale = ivi5_scale_quant_8x8_intra[quant_mat]
                    band.inter_scale = ivi5_scale_quant_8x8_inter[quant_mat]
                } else {
                    band.intra_base = ivi5_base_quant_4x4_intra
                    band.inter_base = ivi5_base_quant_4x4_inter
                    band.intra_scale = ivi5_scale_quant_4x4_intra
                    band.inter_scale = ivi5_scale_quant_4x4_inter
                }
                if (ctx.gb.getBits(2)) throw new Error('End marker missing')
            }
        }
        for (let i = 0; i < pic_conf.chroma_bands; i++) {
            const band1 = ctx.planes[1].bands[i], band2 = ctx.planes[2].bands[i]
            band2.width = band1.width
            band2.height = band1.height
            band2.mb_size = band1.mb_size
            band2.blk_size = band1.blk_size
            band2.is_halfpel = band1.is_halfpel
            band2.intra_base = band1.intra_base
            band2.inter_base = band1.inter_base
            band2.intra_scale = band1.intra_scale
            band2.inter_scale = band1.inter_scale
            band2.scan = band1.scan
            band2.inv_transform = band1.inv_transform
            band2.dc_transform = band1.dc_transform
            band2.is_2d_trans = band1.is_2d_trans
            band2.transform_size = band1.transform_size
        }
        if (blk_size_changed) this.ff_ivi_init_tiles(ctx.planes, pic_conf.tile_width, pic_conf.tile_height)
        if (gop_flags & 8) {
            if (ctx.gb.getBits(3)) throw new Error('Alignment bits not zero')
            if (ctx.gb.getBits1()) ctx.gb.skipBits(24)
        }
        ctx.gb.alignGetBits()
        ctx.gb.skipBits(23)
        if (ctx.gb.getBits1()) {
            let i = 0
            do {
                i = ctx.gb.getBits(16)
            } while (i & 0x8000)
        }
        ctx.gb.alignGetBits()
    }

    private decode_pic_hdr(ctx: IVI45DecContext): void {
        if (ctx.gb.getBits(5) !== 0x1F) throw new Error('Invalid picture start code')
        ctx.prev_frame_type = ctx.frame_type
        ctx.frame_type = ctx.gb.getBits(3)
        if (ctx.frame_type >= 5) {
            ctx.frame_type = FrameType.FRAMETYPE_INTRA
            throw new Error('Invalid frame type')
        }
        ctx.frame_num = ctx.gb.getBits(8)
        if (ctx.frame_type === FrameType.FRAMETYPE_INTRA) {
            this.decode_gop_header(ctx)
            ctx.gop_invalid = 0
        }
        if (ctx.frame_type === FrameType.FRAMETYPE_INTER_SCAL && !ctx.is_scalable) {
            ctx.frame_type = FrameType.FRAMETYPE_INTER
            throw new Error('Scalable inter frame in non-scalable stream')
        }
        if (ctx.frame_type !== FrameType.FRAMETYPE_NULL) {
            ctx.frame_flags = ctx.gb.getBits(8)
            if (ctx.frame_flags & 1) ctx.gb.skipBits(24) // pic_hdr_size
            if (ctx.frame_flags & 0x10) ctx.gb.skipBits(16) // checksum
            if (ctx.frame_flags & 0x20) this.skipHeaderExtension(ctx.gb)
            this.ff_ivi_dec_huff_desc(ctx.gb, ctx.frame_flags & 0x40, 0, ctx.mb_vlc)
            ctx.gb.skipBits(3)
        }
        ctx.gb.alignGetBits()
    }
}
