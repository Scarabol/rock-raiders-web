import { AbstractLayer } from './AbstractLayer'
import { cacheGetData } from '../../resource/AssetCacheHelper'
import { SpriteImage } from '../../core/Sprite'
import { createContext } from '../../core/ImageHelper'
import { SaveGameManager } from '../../resource/SaveGameManager'
import { AVIParser } from '../../resource/fileparser/avi/AVIParser'
import { AVIStreamHeader } from '../../resource/fileparser/avi/AVI'

export class VideoLayer extends AbstractLayer {
    private readonly container: HTMLDivElement
    private readonly canvas: HTMLCanvasElement
    private readonly audio: HTMLAudioElement
    private currentVideo: (() => void) | undefined
    private abortController: AbortController | undefined
    private animationFrame: number | undefined
    private audioUrl: string | undefined

    constructor() {
        super()
        this.container = document.createElement('div')
        this.container.setAttribute('data-layer-class', this.constructor.name)
        this.container.style.visibility = 'hidden'
        this.container.style.backgroundColor = '#000000'
        this.canvas = document.createElement('canvas')
        this.canvas.style.display = 'block'
        this.audio = document.createElement('audio')
        this.container.append(this.canvas, this.audio)
        this.addEventListener('pointerup', (): boolean => {
            this.hide()
            return true
        })
    }

    get element(): HTMLElement {
        return this.container
    }

    set muted(muted: boolean) {
        this.audio.muted = muted
    }

    playVideo(videoFilePath: string): Promise<void> {
        if (this.currentVideo) {
            console.log('Already playing video')
            return Promise.resolve()
        }
        if (!videoFilePath) {
            console.warn('No video file path given')
            return Promise.resolve()
        }
        videoFilePath = videoFilePath.toLowerCase()
        if (!videoFilePath.endsWith('.avi')) {
            console.error(`Unsupported video file format "${videoFilePath}"`)
            return Promise.resolve()
        }
        const controller = new AbortController()
        this.abortController = controller
        this.show()
        this.muted = SaveGameManager.preferences.muteAll
        const done = new Promise<void>(resolve => { this.currentVideo = resolve })
        void this.startVideo(videoFilePath, controller.signal).catch(error => {
            if (!controller.signal.aborted) {
                console.error(`Could not play video ${videoFilePath}`, error)
                this.hide()
            }
        })
        return done
    }

    private async startVideo(path: string, signal: AbortSignal): Promise<void> {
        const videoData = await cacheGetData<ArrayBuffer>(path)
        if (signal.aborted) return
        if (!videoData) throw new Error(`Video data for ${path} not found in cache`)
        const avi = new AVIParser(new DataView(videoData)).parse()
        const video = avi.videoStreams[0]
        if (!video || !video.frameChunks.length) throw new Error('AVI has no video frames')
        const startTime = (header: AVIStreamHeader) => {
            if (!header.scale || !header.rate) throw new Error('Invalid AVI stream timing')
            return header.start * header.scale / header.rate
        }
        const videoStart = startTime(video.streamHeader)
        const frameDuration = video.streamHeader.scale / video.streamHeader.rate
        const videoEnd = videoStart + video.frameChunks.length * frameDuration
        const audio = avi.audioStreams[0]
        const audioStart = audio ? startTime(audio.streamHeader) : 0
        let audioEnd = 0
        if (audio) {
            const wave = await audio.toWave(signal)
            if (signal.aborted) return
            audioEnd = audioStart + wave.duration
            this.audioUrl = URL.createObjectURL(wave.blob)
            this.audio.src = this.audioUrl
        }

        let frameIndex = -1
        let wallStart = 0
        let audioStarted = false
        let audioFinishedAt: number | undefined
        let attemptingAudio = false
        const context = this.canvas.getContext('2d')
        if (!context) throw new Error('Failed to get video canvas context')
        const drawFrame = () => {
            context.drawImage(video.canvas, 0, 0, this.canvas.width, this.canvas.height)
        }
        const fail = (error: unknown) => {
            if (!signal.aborted) {
                console.error(`Could not play video ${path}`, error)
                this.hide()
            }
        }
        this.audio.onerror = () => fail(new Error('Could not decode AVI audio'))
        this.audio.onended = () => { audioFinishedAt = performance.now() }

        const startAudio = async () => {
            if (attemptingAudio || audioStarted || signal.aborted) return
            attemptingAudio = true
            try {
                await this.audio.play()
                if (signal.aborted) return
                audioStarted = true
                if (!wallStart) wallStart = performance.now() - audioStart * 1000
                this.animationFrame = requestAnimationFrame(tick)
            } catch (error) {
                if (signal.aborted) return
                if (error instanceof DOMException && error.name === 'NotAllowedError') {
                    console.warn(`Autoplay blocked for video ${path}`, error)
                    this.hide()
                } else {
                    fail(error)
                }
            } finally {
                attemptingAudio = false
            }
        }
        const tick = (now: number) => {
            if (signal.aborted) return
            try {
                let time = (now - wallStart) / 1000
                if (audio && !audioStarted && time >= audioStart) {
                    void startAudio()
                    return
                }
                if (audioStarted) {
                    time = audioFinishedAt === undefined
                        ? audioStart + this.audio.currentTime
                        : audioEnd + (now - audioFinishedAt) / 1000
                }
                const targetFrame = Math.min(video.frameChunks.length - 1, Math.floor((time - videoStart) / frameDuration))
                const deadline = performance.now() + 12
                while (frameIndex < targetFrame && performance.now() < deadline) {
                    video.getNextSequentialFrame()
                    frameIndex++
                }
                if (frameIndex >= 0) drawFrame()
                if (time >= Math.max(videoEnd, audioEnd) && frameIndex === video.frameChunks.length - 1) {
                    this.hide()
                } else {
                    this.animationFrame = requestAnimationFrame(tick)
                }
            } catch (error) {
                fail(error)
            }
        }

        if (audio && audioStart === 0) {
            await startAudio()
        } else {
            wallStart = performance.now()
            this.animationFrame = requestAnimationFrame(tick)
        }
    }

    resize(width: number, height: number) {
        this.canvas.width = width
        this.canvas.height = height
    }

    override hide() {
        super.hide()
        this.abortController?.abort()
        this.abortController = undefined
        if (this.animationFrame !== undefined) cancelAnimationFrame(this.animationFrame)
        this.animationFrame = undefined
        this.audio.pause()
        this.audio.onerror = null
        this.audio.onended = null
        this.audio.removeAttribute('src')
        this.audio.load()
        if (this.audioUrl) URL.revokeObjectURL(this.audioUrl)
        this.audioUrl = undefined
        this.canvas.getContext('2d')?.clearRect(0, 0, this.canvas.width, this.canvas.height)
        const resolve = this.currentVideo
        this.currentVideo = undefined
        resolve?.()
    }

    async takeScreenshotFromLayer(): Promise<SpriteImage> {
        const context = createContext(this.canvas.width, this.canvas.height)
        context.drawImage(this.canvas, 0, 0)
        return context.canvas
    }
}
