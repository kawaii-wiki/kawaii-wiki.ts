import { ref } from 'vue'
import { diagramFilename, diagramKindOfPng, diagramMarkdown, type DiagramKind } from '@kawaii-wiki/core'
import { Api, type AssetUpload } from '@/lib/api'
import { clipboardImageFiles, imageFiles } from '@/lib/imageUpload'

export interface ImageUploadOptions {
  readonly folder?: () => string | undefined
  readonly insert: (asset: AssetUpload, alt: string) => void | Promise<void>
  readonly beforePrepare?: () => void
  readonly afterCancel?: () => void
  /** A picture that carries a diagram is uploaded as it is: cropping or compressing it would lose the diagram. */
  readonly diagram?: (markdown: string) => void | Promise<void>
}

export const useImageUpload = (options: ImageUploadOptions) => {
  const uploading = ref(false)
  const uploadError = ref<string | null>(null)
  const pendingImageFiles = ref<File[]>([])

  const uploadDiagram = async (file: File, kind: DiagramKind, insert: (markdown: string) => void | Promise<void>): Promise<void> => {
    uploading.value = true
    try {
      const title = file.name.replace(/(?:\.(?:drawio|excalidraw))?\.png$/i, '') || kind
      const asset = await Api.uploadAsset(new File([file], diagramFilename(kind, title), { type: 'image/png' }), options.folder?.(), options.folder?.())
      await insert(diagramMarkdown({ kind, url: asset.url, title }))
    } catch (error) {
      uploadError.value = error instanceof Error ? error.message : String(error)
    } finally {
      uploading.value = false
    }
  }

  const prepareImageUpload = (files: readonly File[]): void => {
    if (!files.length || uploading.value) return
    uploadError.value = null
    options.beforePrepare?.()
    const [first] = files
    const insert = options.diagram
    if (!insert || files.length > 1 || first!.type !== 'image/png') {
      pendingImageFiles.value = [...files]
      return
    }
    void first!.arrayBuffer().then((buffer) => {
      const kind = diagramKindOfPng(new Uint8Array(buffer))
      if (kind) return uploadDiagram(first!, kind, insert)
      pendingImageFiles.value = [first!]
    })
  }

  const cancelImageUpload = (): void => {
    pendingImageFiles.value = []
    options.afterCancel?.()
  }

  const uploadPreparedImages = async (files: File[]): Promise<void> => {
    pendingImageFiles.value = []
    if (!files.length) return
    uploadError.value = null
    uploading.value = true
    try {
      for (const file of files) {
        const asset = await Api.uploadAsset(file, options.folder?.(), options.folder?.())
        const alt = asset.filename.replace(/\.[^.]+$/, '') || 'image'
        await options.insert(asset, alt)
      }
    } catch (error) {
      uploadError.value = error instanceof Error ? error.message : String(error)
    } finally {
      uploading.value = false
    }
  }

  const onImageInput = (event: Event): void => {
    const input = event.target as HTMLInputElement
    prepareImageUpload(imageFiles(input.files))
    input.value = ''
  }

  const handleImagePaste = (event: ClipboardEvent): boolean => {
    const files = clipboardImageFiles(event.clipboardData)
    if (!files.length) return false
    event.preventDefault()
    prepareImageUpload(files)
    return true
  }

  const handleImageDrop = (event: DragEvent): boolean => {
    const files = imageFiles(event.dataTransfer?.files)
    if (!files.length) return false
    event.preventDefault()
    prepareImageUpload(files)
    return true
  }

  return {
    uploading,
    uploadError,
    pendingImageFiles,
    prepareImageUpload,
    cancelImageUpload,
    uploadPreparedImages,
    onImageInput,
    handleImagePaste,
    handleImageDrop,
  }
}
