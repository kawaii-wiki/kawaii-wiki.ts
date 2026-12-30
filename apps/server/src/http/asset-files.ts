import { thumbnailStorageName, type AssetView } from '../services/assets.ts'
import type { AssetStorage } from '../storage/assets.ts'

/** Delete the stored bytes of a file and of its thumbnail. */
export const removeFile = async (storage: AssetStorage, asset: Pick<AssetView, 'storageName' | 'thumbUrl'>): Promise<void> => {
  await storage.delete(asset.storageName)
  if (asset.thumbUrl) await storage.delete(thumbnailStorageName(asset.storageName))
}
