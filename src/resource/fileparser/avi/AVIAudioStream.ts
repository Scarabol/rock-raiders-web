import { ByteStreamReader } from '../../../core/ByteStreamReader'
import { AVIAudioFormat, AVIStreamHeader, WAVE_FORMAT_MSADPCM, WAVE_FORMAT_PCM } from './AVI'
import { ADPCMAudioDecoder } from './ADPCMAudioDecoder'

export interface AVIAudioDecoder {
    decode(buf: ByteStreamReader, channels: number, wSamplesPerBlock: number): number[][]
}

export class AVIAudioStream {
    readonly frameChunks: ByteStreamReader[] = []
    readonly decoder: AVIAudioDecoder | undefined

    constructor(
        readonly streamIndex: number,
        readonly streamHeader: AVIStreamHeader,
        readonly audioFormat: AVIAudioFormat,
    ) {
        switch (audioFormat.wFormatTag) {
            case WAVE_FORMAT_MSADPCM:
                this.decoder = new ADPCMAudioDecoder(audioFormat)
                break
            case WAVE_FORMAT_PCM:
                this.decoder = undefined
                break
            default:
                throw new Error(`Unhandled audio codec ${audioFormat.wFormatTag}`)
        }
    }

    setFrameChunks(chunks: ByteStreamReader[]) {
        this.frameChunks.push(...chunks)
    }

    async toWave(signal: AbortSignal): Promise<{ blob: Blob, duration: number }> {
        const {wFormatTag, nChannels, nSamplesPerSec, nBlockAlign, wBitsPerSample, extra} = this.audioFormat
        if (nChannels < 1 || nChannels > 2 || nSamplesPerSec <= 0 || nBlockAlign <= 0) {
            throw new Error('Unsupported AVI audio format')
        }
        if (wFormatTag === WAVE_FORMAT_PCM && wBitsPerSample !== 8 && wBitsPerSample !== 16) {
            throw new Error(`Unsupported PCM sample size ${wBitsPerSample}`)
        }
        if (wFormatTag === WAVE_FORMAT_PCM && nBlockAlign !== nChannels * wBitsPerSample / 8) {
            throw new Error('Invalid PCM block alignment')
        }
        if (wFormatTag === WAVE_FORMAT_MSADPCM && (!extra || extra.wSamplesPerBlock < 2)) {
            throw new Error('Missing MS ADPCM block information')
        }

        const parts: Uint8Array<ArrayBuffer>[] = []
        let totalBytes = 0
        for (const chunk of this.frameChunks) {
            if (signal.aborted) throw new DOMException('Video playback cancelled', 'AbortError')
            const data = chunk.dataView
            if (wFormatTag === WAVE_FORMAT_PCM) {
                if (data.byteLength % nBlockAlign) throw new Error('Incomplete PCM audio frame')
                const bytes = new Uint8Array(data.byteLength)
                bytes.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
                parts.push(bytes)
                totalBytes += bytes.byteLength
            } else {
                const samplesPerBlock = extra!.wSamplesPerBlock
                const maxBlocks = Math.ceil(data.byteLength / nBlockAlign)
                const output = new Uint8Array(maxBlocks * samplesPerBlock * nChannels * 2)
                const pcm = new DataView(output.buffer)
                let outputOffset = 0
                for (let offset = 0; offset < data.byteLength; offset += nBlockAlign) {
                    const length = Math.min(nBlockAlign, data.byteLength - offset)
                    if (length < 7 * nChannels) throw new Error('Incomplete MS ADPCM block')
                    const block = new ByteStreamReader(new DataView(data.buffer, data.byteOffset + offset, length))
                    const count = Math.min(samplesPerBlock, 2 + Math.floor((length - 7 * nChannels) * 2 / nChannels))
                    const samples = this.decoder!.decode(block, nChannels, count)
                    if (samples.length !== nChannels || samples.some(channel => channel.length !== count)) {
                        throw new Error('Incomplete MS ADPCM samples')
                    }
                    for (let i = 0; i < count; i++) {
                        for (let channel = 0; channel < nChannels; channel++) {
                            pcm.setInt16(outputOffset, samples[channel][i] * 32768, true)
                            outputOffset += 2
                        }
                    }
                }
                parts.push(output.subarray(0, outputOffset))
                totalBytes += outputOffset
            }
            await new Promise<void>(resolve => setTimeout(resolve, 0))
        }
        if (signal.aborted) throw new DOMException('Video playback cancelled', 'AbortError')
        if (totalBytes > 0xffffffff - 36) throw new Error('AVI audio is too large for a WAV file')

        const bits = wFormatTag === WAVE_FORMAT_PCM ? wBitsPerSample : 16
        const blockAlign = nChannels * bits / 8
        const header = new ArrayBuffer(44)
        const view = new DataView(header)
        const writeString = (offset: number, value: string) => {
            for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i))
        }
        writeString(0, 'RIFF')
        view.setUint32(4, totalBytes + 36, true)
        writeString(8, 'WAVE')
        writeString(12, 'fmt ')
        view.setUint32(16, 16, true)
        view.setUint16(20, WAVE_FORMAT_PCM, true)
        view.setUint16(22, nChannels, true)
        view.setUint32(24, nSamplesPerSec, true)
        view.setUint32(28, nSamplesPerSec * blockAlign, true)
        view.setUint16(32, blockAlign, true)
        view.setUint16(34, bits, true)
        writeString(36, 'data')
        view.setUint32(40, totalBytes, true)
        return {
            blob: new Blob([header, ...parts], {type: 'audio/wav'}),
            duration: totalBytes / blockAlign / nSamplesPerSec,
        }
    }
}
