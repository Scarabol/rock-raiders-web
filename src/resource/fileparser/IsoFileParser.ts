import { VirtualFile } from './VirtualFile'
import { ByteStreamReader } from '../../core/ByteStreamReader'
import { CabFile } from './CabFile'
import { VERBOSE } from '../../params'
import { SelectFilesProgress } from '../selectfiles/SelectFilesProgress'

export class IsoFileParser {
    readonly files: VirtualFile[] = []
    readonly reader: ByteStreamReader
    logicalBlockSize: number = 2048

    constructor(readonly buffer: ArrayBuffer) {
        this.reader = new ByteStreamReader(new DataView(buffer))
    }

    async loadAllFiles(progress: SelectFilesProgress | undefined): Promise<VirtualFile[]> {
        progress?.setProgress('Parsing ISO file system...', 0, 1)
        await new Promise((resolve) => setTimeout(resolve, 0)) // let the progress bar render before blocking work
        console.time('Parsing ISO file directory entries')
        for (let offset = 32 * 1024; offset < this.buffer.byteLength; offset += 2048) { // skip first 32 kB for system area
            this.reader.seek(offset)
            const volumeDescriptorTypeCode = this.reader.read8()
            if (volumeDescriptorTypeCode === VOLUME_DESCRIPTOR_TYPE_CODE.PRIMARY_VOLUME_DESCRIPTOR) {
                this.reader.seek(offset + 128)
                this.logicalBlockSize = this.reader.read16()
                if (this.logicalBlockSize !== 2048) console.warn(`Unexpected logical block size (${this.logicalBlockSize})`)
                this.reader.seek(offset + 132)
                this.readDirectoryEntry(offset + 156, '') // start reading root directory entry
            } else if (volumeDescriptorTypeCode === VOLUME_DESCRIPTOR_TYPE_CODE.SUPPLEMENTARY_VOLUME_DESCRIPTOR) {
                if (VERBOSE) console.warn('Parsing supplementary volume descriptor not yet implemented')
            } else if (volumeDescriptorTypeCode === VOLUME_DESCRIPTOR_TYPE_CODE.VOLUME_DESCRIPTOR_SET_TERMINATOR) {
                break
            } else {
                console.warn(`Unexpected ISO volume descriptor type code ${volumeDescriptorTypeCode}`)
            }
        }
        console.timeEnd('Parsing ISO file directory entries')
        console.time('Extracting CAB files from ISO file listing')
        const fileNames = this.files.map((f) => f.lFileName)
        const cabHeaderFile = this.files.find((f) => f.lFileName === 'data1.hdr')
        if (!cabHeaderFile) throw new Error(`Invalid ISO file without data1.hdr file given in ${fileNames.join(', ')}`)
        const cabVolumeFile = this.files.find((f) => f.lFileName === 'data1.cab')
        if (!cabVolumeFile) throw new Error(`Invalid ISO file without data1.cab file given in ${fileNames.join(', ')}`)
        console.timeEnd('Extracting CAB files from ISO file listing')
        progress?.setProgress('Parsing ISO file system...', 1, 1)
        progress?.setProgress('Parsing CAB header...', 0, 1)
        await new Promise((resolve) => setTimeout(resolve, 0))
        console.time('Parsing CAB header and volume files')
        const cabFile = new CabFile(cabHeaderFile.toBuffer(), cabVolumeFile.toArray()).parse()
        console.timeEnd('Parsing CAB header and volume files')
        progress?.setProgress('Parsing CAB header...', 1, 1)
        console.time('Loading all files from CAB file listing')
        const cabFiles = await cabFile.loadAllFiles(progress)
        console.timeEnd('Loading all files from CAB file listing')
        return [...this.files, ...cabFiles]
    }

    private readDirectoryEntry(offset: number, parentName: string) {
        this.reader.seek(offset)
        const lenDirRecord = this.reader.read8()
        if (lenDirRecord < 1) return
        this.reader.read8() // Extended Attribute Record Length
        const locExt = this.reader.read32()
        this.reader.seek(offset + 10)
        const dataLen = this.reader.read32()
        this.reader.seek(offset + 25)
        const flags = this.reader.read8()
        const isDirectory = !!(flags & 0x2)
        this.reader.seek(offset + 32)
        const lenFileIdentifier = this.reader.read8()
        const fileIdentifierRaw = this.reader.readString(lenFileIdentifier).toLowerCase()
        const firstCharCode = fileIdentifierRaw.charCodeAt(0)
        const indexDelimiter = fileIdentifierRaw.indexOf(';')
        const fileIdentifier = firstCharCode === 0 ? '.' : (firstCharCode === 1 ? '..' : (indexDelimiter >= 0 ? fileIdentifierRaw.slice(0, indexDelimiter) : fileIdentifierRaw))
        const filePathIdentifier = [parentName, fileIdentifier].filter((n) => !!n).join('/')
        const startOffset = locExt * this.logicalBlockSize
        const filename = filePathIdentifier.startsWith('./') ? filePathIdentifier.slice(2) : filePathIdentifier
        if (!isDirectory) {
            this.files.push(VirtualFile.fromView(filename, new DataView(this.buffer, startOffset, dataLen))) // view instead of copy, avoids duplicating the image in memory
        }
        if (lenFileIdentifier % 2 === 0) this.reader.skip(1) // padding
        if (isDirectory && (parentName === '' || fileIdentifier !== '.') && fileIdentifier !== '..') {
            this.readDirectoryEntry(startOffset, filePathIdentifier)
        }
        if (parentName) this.readDirectoryEntry(offset + lenDirRecord, parentName)
    }
}

const VOLUME_DESCRIPTOR_TYPE_CODE = {
    PRIMARY_VOLUME_DESCRIPTOR: 1,
    SUPPLEMENTARY_VOLUME_DESCRIPTOR: 2,
    VOLUME_DESCRIPTOR_SET_TERMINATOR: 255,
} as const
