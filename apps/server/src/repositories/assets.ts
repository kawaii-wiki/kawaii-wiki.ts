export interface AssetRecord {
  readonly id: string
  readonly filename: string
  readonly storageName: string
  readonly folder: string
  readonly mime: string
  readonly size: number
  readonly authorId: string | null
  readonly createdAt: number
  readonly deletedAt: number | null
}

export interface AssetPageRecord {
  readonly id: string
  readonly path: string
  readonly title: string
  readonly content: string
  readonly status: string
  readonly publishAt: number | null
}

export interface PageAssetReferenceRecord {
  readonly pageId: string
  readonly assetId: string
}

/** A page that uses an asset, with what decides who may see the page. */
export interface AssetUse {
  readonly assetId: string
  readonly page: Pick<AssetPageRecord, 'id' | 'path' | 'status' | 'publishAt'>
}

/**
 * What the cells of file properties of a Base use, and the files a property starts with: a row uses
 * them as much as a page uses what its text shows. `pageId` is the row's page, or the Base's.
 */
export const fileReferences = (
  cells: readonly { readonly pageId: string; readonly value: string }[],
  properties: readonly { readonly pageId: string; readonly config: string }[],
): PageAssetReferenceRecord[] => [
  ...cells.flatMap(({ pageId, value }) => (JSON.parse(value) as string[]).map((assetId) => ({ pageId, assetId }))),
  ...properties.flatMap(({ pageId, config }) => ((JSON.parse(config) as { default?: string[] }).default ?? []).map((assetId) => ({ pageId, assetId }))),
]

export interface AssetRepository {
  listActive(folder?: string): Promise<AssetRecord[]>
  listDeleted(): Promise<AssetRecord[]>
  findActive(id: string): Promise<AssetRecord | undefined>
  findDeleted(id: string): Promise<AssetRecord | undefined>
  /** Also a file in the trash. */
  findByStorageName(storageName: string): Promise<AssetRecord | undefined>
  listActivePages(): Promise<AssetPageRecord[]>
  /** The text of the older versions of pages that show a diagram, so that their diagrams are kept. */
  listDiagramRevisions(): Promise<string[]>
  /** What these pages use: in their text, or as a row or the page of a Base. */
  listReferences(pageIds: readonly string[]): Promise<PageAssetReferenceRecord[]>
  /** The published or draft pages that use these assets, leaving out deleted and archived ones. */
  listPagesOfAssets(assetIds: readonly string[]): Promise<AssetUse[]>
  insertReferences(pageIds: readonly string[], assetId: string): Promise<void>
  listAffectedPageIds(assetId: string): Promise<string[]>
  /** The published or draft pages that use this file, and so decide who may open it. */
  listAccessPaths(storageName: string): Promise<string[]>
  /** The pages that use this asset, also those in the trash and the archived ones. */
  listUsePaths(assetId: string): Promise<string[]>
  /**
   * Everything else that would miss this file: pages that name it in their cover, their comments, a cell or
   * an older version. The empty path stands for what belongs to the whole site, such as a template.
   */
  listMentions(storageName: string): Promise<string[]>
  /** The pages of a space, whether they are in use, archived or in the trash. */
  listPageIdsIn(spaceKey: string): Promise<string[]>
  insert(record: AssetRecord): Promise<void>
  update(id: string, changes: Partial<Pick<AssetRecord, 'filename' | 'folder' | 'deletedAt'>>): Promise<void>
  delete(id: string): Promise<void>
}
