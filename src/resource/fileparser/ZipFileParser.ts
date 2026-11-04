import { VirtualFileSystem } from './VirtualFileSystem'
import { Entry, FileEntry, BlobReader, ZipReader } from '@zip.js/zip.js'
import { VirtualFile } from './VirtualFile'
import { cachePutData } from '../AssetCacheHelper'
import { SelectFilesProgress } from '../selectfiles/SelectFilesProgress'

export class ZipFileParser {
    constructor(readonly progress: SelectFilesProgress) {
    }

    async readZipFile(vfs: VirtualFileSystem, zipFile: Blob): Promise<VirtualFileSystem> {
        console.log('Reading ZIP file...')
        const zipReader = new ZipReader(new BlobReader(zipFile))
        try {
            const zipEntries = await zipReader.getEntries({
                onprogress: (progress: number, total: number): undefined => {
                    this.progress.setProgress(`Reading ZIP file entries...`, progress, total)
                }
            })
            const entries = [...zipEntries.filter(ZipFileParser.isWadFileEntry), ...zipEntries.filter(ZipFileParser.isDataFileEntry)]
            for (let c = 0; c < entries.length; c++) {
                const e = entries[c]
                const lFileName = e.filename.replace('Rock Raiders/', '').toLowerCase()
                const buffer = await e.arrayBuffer({
                    onprogress: (progress: number, total: number): undefined => {
                        this.progress.setProgress(`Extracting "${e.filename}"...`, progress, total)
                    }
                })
                if (!buffer) throw new Error(`Could not read file buffer for ${lFileName}`)
                vfs.registerFile(VirtualFile.fromBuffer(lFileName, buffer))
                await cachePutData(lFileName, buffer)
                this.progress.setProgress('Extracting files...', c + 1, entries.length)
                await new Promise((resolve) => setTimeout(resolve, 0)) // let the GC and UI breathe
            }
            console.log('ZIP file content processed')
            return vfs
        } finally {
            await zipReader.close()
        }
    }

    private static isWadFileEntry(entry: Entry): entry is FileEntry {
        return !entry.directory && !!entry.filename.match(/.+\.wad/i)
    }

    private static isDataFileEntry(entry: Entry): entry is FileEntry {
        return !entry.directory && !!entry.filename.match(/Rock Raiders\/Data/i)
    }
}
