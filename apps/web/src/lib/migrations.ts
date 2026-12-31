/**
 * Texts for import jobs. A new kind of source adds its name, its fields and the
 * codes of its remarks here. Whatever is missing appears as the server wrote it.
 */
import type { MigrationItemView, MigrationJobDetails, MigrationJobView } from '@/lib/api'
import { typeLabel } from '@/lib/bases'
import { t, type MessageKey } from '@/lib/i18n'
import { localizeServerError } from '@/lib/serverErrors'

type Texts = Readonly<Record<string, MessageKey>>

const textFrom = (texts: Texts, name: string, values?: Readonly<Record<string, string>>): string | null => {
  const key = Object.hasOwn(texts, name) ? texts[name] : undefined
  return key ? t(key, values) : null
}

/** What a sentence of the server names, such as a macro or a file, so that ours can name it too. */
const namedIn = (message: string): string => /“(.*?)”/s.exec(message)?.[1] ?? /: (.*)$/s.exec(message)?.[1] ?? ''
/** The parts of what the log says of a Base that was written. */
const BASE_IMPORTED = /^(?<source>\S+) → Base (?<id>\S+) on (?<path>.*): (?<properties>\d+) properties, (?<rows>\d+) rows of (?<total>\S+) in the source\.$/
/** What a database holds: its rows, the column that names them and the kind of each other one. */
const BASE_COLUMNS = /^(?<rows>\d+) rows\. Title: (?<title>.*?)\. Columns: (?<listed>.*)\.$/s
const BASE_ROWS_HELD = /held (?<rows>\d+) rows/
const columnsIn = (listed: string): string => listed.split(/(?<=\)), /).map((entry) => {
  const found = /^(.*) \((\w+)\)$/s.exec(entry)
  return found ? t('migrationColumn', { name: found[1]!, type: typeLabel(found[2]!) }) : entry
}).join(t('listSeparator'))
/** What it lists after the name, such as the ids of rows. */
const listedIn = (message: string): string => /: (.*)$/s.exec(message.slice(message.lastIndexOf('”') + 1))?.[1] ?? ''

/** The kinds of sources, by the id of their adapter. */
const sources: Texts = {
  'markdown-zip': 'migrationSourceMarkdownZip',
  'confluence-cloud': 'migrationSourceConfluenceCloud',
  'confluence-datacenter': 'migrationSourceConfluenceDataCenter',
  'confluence-xml': 'migrationSourceConfluenceXml',
  'confluence-html': 'migrationSourceConfluenceHtml',
  'notion-export': 'migrationSourceNotionExport',
  'notion-api': 'migrationSourceNotionApi',
  documents: 'migrationSourceDocuments',
}
const sourceHints: Texts = {
  'markdown-zip': 'migrationSourceMarkdownZipHint',
  'confluence-cloud': 'migrationSourceConfluenceCloudHint',
  'confluence-datacenter': 'migrationSourceConfluenceDataCenterHint',
  'confluence-xml': 'migrationSourceConfluenceXmlHint',
  'confluence-html': 'migrationSourceConfluenceHtmlHint',
  'notion-export': 'migrationSourceNotionExportHint',
  'notion-api': 'migrationSourceNotionApiHint',
  documents: 'migrationSourceDocumentsHint',
}
/** What an administrator enters or chooses, as `adapter.field` and `adapter.field.choice`. */
const fields: Texts = {
  'confluence-cloud.baseUrl': 'migrationFieldConfluenceAddress',
  'confluence-cloud.spaces': 'migrationFieldSpaceKeys',
  'confluence-cloud.auth': 'migrationFieldSignIn',
  'confluence-cloud.jiraUrl': 'migrationFieldJiraUrl',
  'confluence-cloud.auth.api-token': 'migrationFieldApiToken',
  'confluence-cloud.auth.bearer': 'migrationFieldOauthToken',
  'confluence-cloud.email': 'migrationFieldTokenEmail',
  'confluence-cloud.cloudId': 'migrationFieldCloudId',
  'confluence-cloud.token': 'migrationFieldToken',
  'confluence-cloud.bodyFormat': 'migrationFieldBodyFormat',
  'confluence-cloud.bodyFormat.storage': 'migrationFieldStorageFormat',
  'confluence-cloud.bodyFormat.atlas_doc_format': 'migrationFieldAdf',
  'confluence-cloud.customContentTypes': 'migrationFieldCustomContent',
  'confluence-datacenter.baseUrl': 'migrationFieldConfluenceAddress',
  'confluence-datacenter.spaces': 'migrationFieldSpaceKeys',
  'confluence-datacenter.auth': 'migrationFieldSignIn',
  'confluence-datacenter.allowUntested': 'migrationFieldAllowUntested',
  'confluence-datacenter.jiraUrl': 'migrationFieldJiraUrl',
  'confluence-datacenter.auth.token': 'migrationFieldPat',
  'confluence-datacenter.auth.basic': 'migrationFieldPassword',
  'confluence-datacenter.username': 'migrationFieldUsername',
  'confluence-datacenter.token': 'migrationFieldTokenOrPassword',
  'confluence-xml.spaces': 'migrationFieldSpaceKeysOptional',
  'confluence-xml.jiraUrl': 'migrationFieldJiraUrl',
  'confluence-xml.allowUntested': 'migrationFieldAllowUntested',
  'confluence-html.jiraUrl': 'migrationFieldJiraUrl',
  'confluence-html.allPagesOpen': 'migrationFieldAllPagesOpen',
  'confluence-cloud.history': 'migrationFieldHistory',
  'confluence-datacenter.history': 'migrationFieldHistory',
  'confluence-xml.history': 'migrationFieldHistory',
  'notion-export.allPagesOpen': 'migrationFieldNotionAllPagesOpen',
  'notion-api.token': 'migrationFieldNotionToken',
  'notion-api.pages': 'migrationFieldNotionPages',
  'notion-api.allPagesOpen': 'migrationFieldNotionAllPagesOpen',
}

const features: Texts = {
  text: 'migrationFeatureText',
  hierarchy: 'migrationFeatureHierarchy',
  links: 'migrationFeatureLinks',
  files: 'migrationFeatureFiles',
  labels: 'migrationFeatureLabels',
  reviews: 'migrationFeatureReviews',
  bases: 'migrationFeatureBases',
  authors: 'migrationFeatureAuthors',
  history: 'migrationFeatureHistory',
  comments: 'migrationFeatureComments',
  macros: 'migrationFeatureMacros',
  blogs: 'migrationFeatureBlogs',
  restrictions: 'migrationFeatureRestrictions',
  details: 'migrationFeatureDetails',
  'comment-count': 'migrationFeatureCommentCount',
  whiteboards: 'migrationFeatureWhiteboards',
  icons: 'migrationFeatureIcons',
  databases: 'migrationFeatureDatabases',
  'word-text': 'migrationFeatureWordText',
  'word-structure': 'migrationFeatureWordStructure',
  tables: 'migrationFeatureTables',
  'pdf-layout': 'migrationFeaturePdfLayout',
  styling: 'migrationFeatureStyling',
  drawings: 'migrationFeatureDrawings',
  scans: 'migrationFeatureScans',
}

/** The parts of a view that a remark can name as left out. */
const viewParts: Texts = {
  filter: 'migrationViewFilter',
  period: 'migrationViewPeriod',
  sorts: 'migrationViewSorts',
  columns: 'migrationViewColumns',
  groupBy: 'migrationViewGroups',
  date: 'migrationViewDate',
  endDate: 'migrationViewEndDate',
  cover: 'migrationViewCover',
  chart: 'migrationViewChart',
  groupDates: 'migrationViewGroupDates',
}

const remarks: Texts = {
  // Why an item stays as it is
  unchanged: 'migrationWhyUnchanged',
  'changed-here': 'migrationWhyChangedHere',
  'path-taken': 'migrationWhyPathTaken',
  'path-in-trash': 'migrationWhyPathInTrash',
  'target-deleted': 'migrationWhyTargetDeleted',
  'kept-by-review': 'migrationWhyKeptByReview',
  'replaced-by-review': 'migrationWhyReplacedByReview',
  'space-closed': 'migrationWhySpaceClosed',
  restricted: 'migrationWhyRestricted',
  excluded: 'migrationWhyExcluded',
  duplicate: 'migrationWhyDuplicate',
  'already-here': 'migrationWhyAlreadyHere',
  'restricted-staging': 'migrationWhyRestrictedStaging',
  'restricted-space-open': 'migrationWhyRestrictedSpaceOpen',
  'restricted-target-open': 'migrationWhyRestrictedTargetOpen',
  'restriction-mapped': 'migrationWhyRestrictionMapped',
  // Why it could not be read or written
  'too-large': 'migrationWhyTooLarge',
  'asset-type': 'migrationWhyFileContent',
  'file-type': 'migrationWhyFileType',
  base: 'migrationWhyBase',
  'missing-file': 'migrationWhyMissingFile',
  'write-failed': 'migrationWhyWriteFailed',
  'follow-up-failed': 'migrationWhyFollowUpFailed',
  'item-failed': 'migrationWhyItemFailed',
  'links-pending': 'migrationWhyLinksPending',
  // What a rollback did with it
  'in-use': 'migrationWhyInUse',
  'in-trash': 'migrationWhyInTrash',
  'imported-again': 'migrationWhyImportedAgain',
  forbidden: 'migrationWhyForbidden',
  'not-written': 'migrationWhyNotWritten',
  'already-gone': 'migrationWhyAlreadyGone',
  // What was lost on the way
  'broken-link': 'migrationWhyBrokenLink',
  'link-restricted': 'migrationWhyLinkRestricted',
  'link-failed': 'migrationWhyLinkFailed',
  'link-excluded': 'migrationWhyLinkExcluded',
  'link-removed': 'migrationWhyLinkRemoved',
  'link-anchor': 'migrationWhyLinkAnchor',
  'link-restricted-source': 'migrationWhyLinkRestrictedSource',
  'link-ambiguous': 'migrationWhyLinkAmbiguous',
  'restricted-since-import': 'migrationWhyRestrictedSinceImport',
  'view-restriction-mapped': 'migrationWhyViewRestrictionMapped',
  'edit-restriction-mapped': 'migrationWhyEditRestrictionMapped',
  'edit-restriction-ignored': 'migrationWhyEditRestrictionIgnored',
  'restriction-narrowed': 'migrationWhyRestrictionNarrowed',
  'restriction-unknown': 'migrationWhyRestrictionUnknown',
  'restriction-nobody': 'migrationWhyRestrictionNobody',
  'restriction-too-many': 'migrationWhyRestrictionTooMany',
  'space-readers-unmapped': 'migrationWhySpaceReadersUnmapped',
  // What becomes of spaces whose permissions are carried over
  'space-members': 'migrationWhySpaceMembers',
  'space-members-none': 'migrationWhySpaceMembersNone',
  'space-members-left-out': 'migrationWhySpaceMembersLeftOut',
  'space-members-deactivated': 'migrationWhySpaceMembersDeactivated',
  'space-members-anonymous': 'migrationWhySpaceMembersAnonymous',
  'space-members-signed-in': 'migrationWhySpaceMembersSignedIn',
  'space-members-unnamed': 'migrationWhySpaceMembersUnnamed',
  'space-members-narrowed': 'migrationWhySpaceMembersNarrowed',
  'space-members-unknown': 'migrationWhySpaceMembersUnknown',
  'space-members-existing': 'migrationWhySpaceMembersExisting',
  'space-members-kept-changes': 'migrationWhySpaceMembersKeptChanges',
  'space-not-closable': 'migrationWhySpaceNotClosable',
  'space-in-use': 'migrationWhySpaceInUse',
  'space-other-members': 'migrationWhySpaceOtherMembers',
  'space-opened': 'migrationWhySpaceOpened',
  'space-outside': 'migrationWhySpaceOutside',
  'space-not-prepared': 'migrationWhySpaceNotPrepared',
  // What the log says about restrictions
  'restriction-set': 'migrationLogRestrictionSet',
  'restriction-changed': 'migrationLogRestrictionChanged',
  'restriction-kept': 'migrationLogRestrictionKept',
  'restricted-file-trashed': 'migrationLogRestrictedFileTrashed',
  'duplicate-filename': 'migrationWhyDuplicateFilename',
  'size-mismatch': 'migrationWhySizeMismatch',
  'file-changed': 'migrationWhyFileChanged',
  'attachment-versions': 'migrationWhyAttachmentVersions',
  'diagram-source': 'migrationWhyDiagramSource',
  'date-unknown': 'migrationWhyDateUnknown',
  'history-incomplete': 'migrationWhyHistoryIncomplete',
  'history-cut': 'migrationWhyHistoryCut',
  'title-shortened': 'migrationWhyTitleShortened',
  'frontmatter-dropped': 'migrationWhyFrontmatterDropped',
  'details-missing': 'migrationWhyDetailsMissing',
  'owner-dropped': 'migrationWhyOwnerDropped',
  'origin-dropped': 'migrationWhyOriginDropped',
  'comments-dropped': 'migrationWhyCommentsDropped',
  'comments-capped': 'migrationWhyCommentsCapped',
  'restriction-dropped': 'migrationWhyRestrictionDropped',
  // Findings in a source
  'no-pages': 'migrationWhyNoPages',
  'files-too-large': 'migrationWhyFilesTooLarge',
  'duplicate-files': 'migrationWhyDuplicateFiles',
  'links-ignored': 'migrationWhyLinksIgnored',
  'manifest-too-large': 'migrationWhyManifest',
  'manifest-unreadable': 'migrationWhyManifest',
  // Confluence
  'nothing-to-import': 'migrationWhyNothingToImport',
  'restricted-pages': 'migrationWhyRestrictedPages',
  'space-permissions': 'migrationWhySpacePermissions',
  'space-missing': 'migrationWhySpaceMissing',
  'version-old': 'migrationWhyVersionOld',
  'version-untested': 'migrationWhyVersionUntested',
  'version-unsupported': 'migrationWhyVersionUnsupported',
  'xml-cloud-deprecated': 'migrationWhyXmlCloud',
  'api-deprecated': 'migrationWhyApiDeprecated',
  'api-capability': 'migrationWhyApiCloud',
  'paging-cursor': 'migrationWhyPagingCursor',
  'paging-position': 'migrationWhyPagingPosition',
  'restrictions-unknown': 'migrationWhyRestrictionsUnknown',
  'history-skipped': 'migrationWhyHistorySkipped',
  'history-capped': 'migrationWhyHistoryCapped',
  'history-unavailable': 'migrationWhyHistoryUnavailable',
  'comments-unavailable': 'migrationWhyCommentsUnavailable',
  'restrictions-unavailable': 'migrationWhyRestrictionsUnavailable',
  'restrictions-assumed-open': 'migrationWhyRestrictionsAssumedOpen',
  'templates-skipped': 'migrationWhyTemplatesSkipped',
  'stand-in-pages': 'migrationWhyStandInPages',
  'space-readers': 'migrationWhySpaceReaders',
  'comments-skipped': 'migrationWhyCommentsSkipped',
  'drafts-skipped': 'migrationWhyDraftsSkipped',
  'trashed-skipped': 'migrationWhyTrashedSkipped',
  'app-content': 'migrationWhyAppContent',
  'files-missing': 'migrationWhyFilesMissing',
  'files-orphaned': 'migrationWhyFilesOrphaned',
  'html-export-limits': 'migrationWhyHtmlLimits',
  'csv-backup': 'migrationWhyCsvBackup',
  'not-confluence-export': 'migrationWhyNotConfluence',
  'source-unauthorized': 'migrationWhyUnauthorized',
  'source-forbidden': 'migrationWhyForbiddenSource',
  'source-not-found': 'migrationWhyNotFound',
  'api-removed': 'migrationWhyApiRemoved',
  'api-unknown': 'migrationWhyApiUnknown',
  'too-complex': 'migrationWhyTooComplex',
  'page-content': 'migrationWhyPageContent',
  'adf-unreadable': 'migrationWhyAdfUnreadable',
  'adf-version': 'migrationWhyAdfVersion',
  'wiki-markup': 'migrationWhyWikiMarkup',
  'body-type': 'migrationWhyBodyType',
  'confluence-whiteboard': 'migrationWhyWhiteboard',
  'confluence-database': 'migrationWhyDatabase',
  'confluence-embed': 'migrationWhySmartLink',
  'confluence-custom': 'migrationWhyCustomContent',
  'macro-unknown': 'migrationWhyMacroUnknown',
  'macro-dynamic': 'migrationWhyMacroDynamic',
  'macro-static': 'migrationWhyMacroStatic',
  'macro-source-cut': 'migrationWhyMacroCut',
  'macro-active': 'migrationWhyMacroActive',
  'active-content': 'migrationWhyActiveContent',
  'frame-linked': 'migrationWhyFrameLinked',
  'node-unknown': 'migrationWhyNodeUnknown',
  'element-unknown': 'migrationWhyElementUnknown',
  'format-unknown': 'migrationWhyFormatUnknown',
  'format-dropped': 'migrationWhyFormatDropped',
  'code-options-dropped': 'migrationWhyCodeOptions',
  'status-colour': 'migrationWhyStatusColour',
  'anchor-dropped': 'migrationWhyAnchorDropped',
  'toc-moved': 'migrationWhyTocMoved',
  'expand-open': 'migrationWhyExpandOpen',
  'excerpt-shown': 'migrationWhyExcerptShown',
  'include-linked': 'migrationWhyIncludeLinked',
  'preview-linked': 'migrationWhyPreviewLinked',
  'list-cut': 'migrationWhyListCut',
  'list-restricted': 'migrationWhyListRestricted',
  'recent-all': 'migrationWhyRecentAll',
  'jira-link-missing': 'migrationWhyJiraMissing',
  'link-broken': 'migrationWhyLinkText',
  'link-unsafe': 'migrationWhyLinkUnsafe',
  'file-missing': 'migrationWhyFileUnavailable',
  'image-size': 'migrationWhyImageSize',
  'mention-unnamed': 'migrationWhyMentionUnnamed',
  'placeholder-dropped': 'migrationWhyPlaceholder',
  'decisions-listed': 'migrationWhyDecisions',
  'synced-copied': 'migrationWhySynced',
  'synced-linked': 'migrationWhySyncedLinked',
  'synced-cycle': 'migrationWhySyncedCycle',
  'synced-too-deep': 'migrationWhySyncedTooDeep',
  'table-cells-merged': 'migrationWhyCellsMerged',
  'table-header-cells': 'migrationWhyHeaderCells',
  'table-cell-flattened': 'migrationWhyCellFlattened',
  'layout-flattened': 'migrationWhyLayoutFlattened',
  'too-deep': 'migrationWhyTooDeep',
  // Notion
  'date-time-dropped': 'migrationWhyDateTime',
  'tabs-flattened': 'migrationWhyTabsFlattened',
  'notion-block-link': 'migrationWhyNotionBlockLink',
  'notion-synced-linked': 'migrationWhyNotionSyncedLinked',
  'notion-synced-unavailable': 'migrationWhyNotionSyncedUnavailable',
  'notion-navigation': 'migrationWhyNotionNavigation',
  'notion-template': 'migrationWhyNotionTemplate',
  'notion-meeting': 'migrationWhyNotionMeeting',
  'notion-computed-omitted': 'migrationWhyNotionComputed',
  'notion-property-unknown': 'migrationWhyNotionProperty',
  'notion-icon-dropped': 'migrationWhyNotionIcon',
  'notion-database': 'migrationWhyNotionDatabase',
  'notion-database-values-omitted': 'migrationWhyNotionValues',
  'notion-query-cut': 'migrationWhyNotionQueryCut',
  'notion-source-unreadable': 'migrationWhyNotionSourceUnreadable',
  'notion-table-cut': 'migrationWhyNotionTableCut',
  'notion-columns-cut': 'migrationWhyNotionColumnsCut',
  'notion-csv-cut': 'migrationWhyNotionCsvCut',
  'notion-export-limits': 'migrationWhyNotionExportLimits',
  'notion-api-limits': 'migrationWhyNotionApiLimits',
  'notion-restrictions-assumed-open': 'migrationWhyNotionAssumedOpen',
  'notion-restrictions-unavailable': 'migrationWhyNotionRestrictions',
  'not-notion-export': 'migrationWhyNotNotion',
  'notion-flat-export': 'migrationWhyNotionFlat',
  'notion-ambiguous-folder': 'migrationWhyNotionAmbiguous',
  'notion-pages-unreadable': 'migrationWhyNotionPagesUnreadable',
  'notion-page-unreadable': 'migrationWhyNotionPageUnreadable',
  'notion-pages-not-reached': 'migrationWhyNotionNotReached',
  'notion-comments-not-allowed': 'migrationWhyNotionComments',
  'notion-users-not-allowed': 'migrationWhyNotionUsers',
  'notion-workspace': 'migrationWhyNotionWorkspace',
  'notion-not-found': 'migrationWhyNotionNotFound',
  'notion-file-unavailable': 'migrationWhyNotionFileUnavailable',
  'notion-file-missing': 'migrationWhyNotionFileMissing',
  'notion-files-missing': 'migrationWhyNotionFilesMissing',
  // Databases
  'base-page-missing': 'migrationWhyBasePageMissing',
  'base-already-here': 'migrationWhyBaseAlreadyHere',
  'base-locked': 'migrationWhyBaseLocked',
  'base-options-cut': 'migrationWhyBaseOptions',
  'base-property-left-out': 'migrationWhyBaseProperty',
  'base-additions-kept': 'migrationWhyBaseAdditions',
  'relation-target-missing': 'migrationWhyRelationTarget',
  'relation-one-way': 'migrationWhyRelationOneWay',
  'relation-unresolved': 'migrationWhyRelationUnresolved',
  'relation-cut': 'migrationWhyRelationCut',
  'computed-as-text': 'migrationWhyComputedAsText',
  'computed-omitted': 'migrationWhyComputedOmitted',
  'cell-option-missing': 'migrationWhyCellOption',
  'cell-person-unmapped': 'migrationWhyCellPerson',
  'cell-file-missing': 'migrationWhyCellFile',
  'cell-invalid': 'migrationWhyCellInvalid',
  'cell-changed-here': 'migrationWhyCellChanged',
  'row-base-missing': 'migrationWhyRowBase',
  'row-values-held': 'migrationWhyRowHeld',
  'row-removed-here': 'migrationWhyRowRemoved',
  'row-in-other-base': 'migrationWhyRowElsewhere',
  'row-refused': 'migrationWhyRowRefused',
  'row-kept': 'migrationLogRowKept',
  'row-write-failed': 'migrationWhyRowFailed',
  'row-left': 'migrationWhyRowLeft',
  'base-imported': 'migrationLogBaseImported',
  'base-columns': 'migrationBaseColumns',
  'base-rows-held': 'migrationBaseRowsHeld',
  'base-rows': 'migrationLogBaseRows',
  'view-partial': 'migrationWhyViewPartial',
  'notion-view-unsupported': 'migrationWhyNotionView',
  'notion-views-unreadable': 'migrationWhyNotionViewsUnreadable',
  'notion-templates': 'migrationWhyNotionTemplates',
  'notion-number-format': 'migrationWhyNotionNumber',
  'notion-record-property': 'migrationWhyNotionRecord',
  'notion-property-as-text': 'migrationWhyNotionAsText',
  'notion-properties-cut': 'migrationWhyNotionPropertiesCut',
  'notion-export-types': 'migrationWhyNotionExportTypes',
  'notion-export-views': 'migrationWhyNotionExportViews',
  'notion-rows-without-page': 'migrationWhyNotionRowsWithoutPage',
  'notion-file-external': 'migrationWhyNotionExternalFile',
  'notion-database-view': 'migrationWhyNotionDatabaseView',
  'archive-nested': 'migrationWhyArchiveNested',
  'archive-part-too-large': 'migrationWhyArchivePartLarge',
  // Word and PDF files
  'page-left': 'migrationWhyPageLeft',
  encrypted: 'migrationWhyDocumentEncrypted',
  'legacy-word': 'migrationWhyLegacyWord',
  corrupt: 'migrationWhyDocumentCorrupt',
  'not-a-document': 'migrationWhyNotADocument',
  'document-too-large': 'migrationWhyDocumentTooLarge',
  'same-content': 'migrationWhySameContent',
  'same-name': 'migrationWhySameName',
  'empty-file': 'migrationWhyEmptyFile',
  'title-from-name': 'migrationWhyTitleFromName',
  'external-image': 'migrationWhyExternalImage',
  'text-box': 'migrationWhyTextBox',
  chart: 'migrationWhyChart',
  smartart: 'migrationWhySmartArt',
  watermark: 'migrationWhyWatermark',
  shape: 'migrationWhyShape',
  'local-link': 'migrationWhyLocalLink',
  'internal-link': 'migrationWhyInternalLink',
  'dde-field': 'migrationWhyDdeField',
  'external-content': 'migrationWhyExternalContent',
  'toc-dropped': 'migrationWhyTocDropped',
  'hidden-text': 'migrationWhyHiddenText',
  'symbol-lost': 'migrationWhySymbolLost',
  ruby: 'migrationWhyRuby',
  'equation-flattened': 'migrationWhyEquation',
  'alt-chunk': 'migrationWhyAltChunk',
  'header-footer': 'migrationWhyHeaderFooter',
  'tracked-changes': 'migrationWhyTrackedChanges',
  'macros-dropped': 'migrationWhyMacrosDropped',
  'colour-dropped': 'migrationWhyColourDropped',
  'highlighting-dropped': 'migrationWhyHighlightDropped',
  'underlining-dropped': 'migrationWhyUnderlineDropped',
  'superscript-dropped': 'migrationWhySuperscriptDropped',
  'subscript-dropped': 'migrationWhySubscriptDropped',
  'picture-missing': 'migrationWhyPictureMissing',
  'file-too-large': 'migrationWhyFileInDocumentTooLarge',
  'files-capped': 'migrationWhyFilesCapped',
  'image-format': 'migrationWhyImageFormat',
  'embedded-object': 'migrationWhyEmbeddedObject',
  'repeated-lines-dropped': 'migrationWhyRepeatedLines',
  'small-pictures-dropped': 'migrationWhySmallPictures',
  'picture-unreadable': 'migrationWhyPictureUnreadable',
  'off-page-text': 'migrationWhyOffPageText',
  'rotated-text': 'migrationWhyRotatedText',
  'scanned-page': 'migrationWhyScannedPage',
  'drawing-page-dropped': 'migrationWhyDrawingPage',
  'page-unreadable': 'migrationWhyPdfPageUnreadable',
  'repeated-pictures-dropped': 'migrationWhyRepeatedPictures',
  'pictures-scaled': 'migrationWhyPicturesScaled',
  'scripts-dropped': 'migrationWhyScriptsDropped',
  'embedded-files': 'migrationWhyEmbeddedFiles',
  'pdf-layout': 'migrationWhyPdfLayout',
  'original-withheld': 'migrationWhyOriginalWithheld',
  'original-too-large': 'migrationWhyOriginalTooLarge',
  'split-into-chapters': 'migrationWhySplitIntoChapters',
  'no-documents': 'migrationWhyNoDocuments',
  'documents-unreadable': 'migrationWhyDocumentsUnreadable',
  'documents-scanned': 'migrationWhyDocumentsScanned',
  // Why a job stopped
  'archive-damaged': 'migrationWhyDamaged',
  'not-an-archive': 'migrationWhyNotAnArchive',
  'archive-encrypted': 'migrationWhyEncrypted',
  'unsafe-path': 'migrationWhyUnsafeArchive',
  'expansion-ratio': 'migrationWhyUnsafeArchive',
  'overlapping-files': 'migrationWhyUnsafeArchive',
  compression: 'migrationWhyCompression',
  'too-many-files': 'migrationWhyTooMuch',
  'too-many-items': 'migrationWhyTooMuch',
  'expanded-size': 'migrationWhyTooMuch',
  'source-changed': 'migrationWhySourceChanged',
  'source-address': 'migrationWhySourceAddress',
  'source-private': 'migrationWhySourcePrivate',
  'source-answer': 'migrationWhySourceAnswer',
  'source-redirects': 'migrationWhySourceAnswer',
  'source-busy': 'migrationWhySourceBusy',
  'parser-timeout': 'migrationWhyParser',
  'parser-memory': 'migrationWhyParser',
  'parser-crash': 'migrationWhyParser',
  'credentials-unreadable': 'migrationWhyCredentials',
  actor: 'migrationWhyActor',
  'adapter-missing': 'migrationWhyAdapterMissing',
  'adapter-changed': 'migrationWhyAdapterChanged',
  interrupted: 'migrationWhyInterrupted',
  unexpected: 'migrationWhyUnexpected',
}

/** What the checks before a cut-over found, by their code. */
const found: Texts = {
  'page-failed': 'migrationFoundPageFailed',
  'database-failed': 'migrationFoundDatabaseFailed',
  'file-missing': 'migrationFoundFileMissing',
  'not-written': 'migrationFoundNotWritten',
  'broken-link': 'migrationFoundBrokenLink',
  'readable-by-more': 'migrationFoundReadableByMore',
  'restriction-pending': 'migrationFoundRestrictionPending',
  'space-readers-wider': 'migrationFoundSpaceReadersWider',
  'needs-review': 'migrationFoundNeedsReview',
  'reading-incomplete': 'migrationFoundReadingIncomplete',
  drafts: 'migrationFoundDrafts',
  'overwrites-changed': 'migrationFoundOverwritesChanged',
  conflict: 'migrationFoundConflict',
  'deleted-here': 'migrationFoundDeletedHere',
  'deleted-after-import': 'migrationFoundDeletedAfterImport',
  'gone-from-source': 'migrationFoundGoneFromSource',
  'left-out': 'migrationFoundLeftOut',
  'restricted-left-out': 'migrationFoundRestrictedLeftOut',
  'space-left-out': 'migrationFoundSpaceLeftOut',
  'space-members-missing': 'migrationFoundSpaceMembersMissing',
  'space-members-extra': 'migrationFoundSpaceMembersExtra',
  'synced-places': 'migrationFoundSyncedPlaces',
  'link-anchor': 'migrationFoundLinkAnchor',
  simplified: 'migrationFoundSimplified',
  unsupported: 'migrationFoundUnsupported',
  'space-readers-check': 'migrationFoundSpaceReadersCheck',
  'restriction-unverified': 'migrationFoundRestrictionUnverified',
  'details-removed': 'migrationFoundDetailsRemoved',
  'kept-by-decision': 'migrationFoundKeptByDecision',
  'same-title': 'migrationFoundSameTitle',
  'original-not-attached': 'migrationFoundOriginalNotAttached',
  'changed-after-import': 'migrationFoundChangedAfterImport',
  'people-unconnected': 'migrationFoundPeopleUnconnected',
  'groups-unconnected': 'migrationFoundGroupsUnconnected',
}

/** What the log says when a step ends, as `phase-status`. */
const steps: Texts = {
  'preflight-waiting': 'migrationChecked',
  'preflight-failed': 'migrationCheckFailed',
  'preflight-cancelled': 'migrationCheckStopped',
  'stage-waiting': 'migrationPreviewReady',
  'stage-failed': 'migrationPreviewFailed',
  'stage-cancelled': 'migrationPreviewStopped',
  'apply-done': 'migrationApplied',
  'apply-failed': 'migrationApplyFailed',
  'apply-cancelled': 'migrationApplyStopped',
  'rollback-done': 'migrationRolledBack',
  'rollback-failed': 'migrationRollbackFailed',
  'rollback-cancelled': 'migrationRollbackStopped',
}

const states: Texts = {
  ...steps,
  'source-waiting': 'migrationNotChecked',
  'preflight-active': 'migrationChecking',
  'stage-active': 'migrationReading',
  'apply-active': 'migrationApplying',
  'apply-done-complete': 'migrationAppliedComplete',
  'apply-done-lossy': 'migrationAppliedLossy',
  'apply-done-partial': 'migrationAppliedPartial',
  'rollback-active': 'migrationRollingBack',
  'rollback-done-complete': 'migrationRolledBackComplete',
  'rollback-done-partial': 'migrationRolledBackPartial',
}

const results = {
  created: 'migrationCreated',
  updated: 'migrationUpdated',
  unchanged: 'migrationUnchanged',
  conflicts: 'migrationConflict',
  leftOut: 'migrationLeftOut',
  failed: 'migrationFailed',
  open: 'migrationOpen',
  withdrawn: 'migrationWithdrawn',
  kept: 'migrationKept',
  unsupported: 'migrationUnsupported',
} as const satisfies Record<MigrationItemView['result'], MessageKey>

const supports: Texts = { full: 'migrationSupportFull', partial: 'migrationSupportPartial', none: 'migrationSupportNone' }

/** What a form for a new job starts from: what an earlier job of the same source was told. */
export interface MigrationPrefill {
  readonly adapter: string
  readonly continues?: string
  readonly name?: string
  readonly pathPrefix?: string
  readonly conflicts?: 'keep' | 'replace' | 'review'
  readonly defaultStatus?: MigrationJobDetails['target']['defaultStatus']
  readonly restrictedSpace?: string
  readonly mapRestrictions?: boolean
  readonly mapSpacePermissions?: boolean
  /** What the adapter was told, without credentials. */
  readonly options?: Readonly<Record<string, unknown>>
}

export const migrationSourceLabel = (adapter: string): string => textFrom(sources, adapter) ?? adapter
export const migrationSourceHint = (adapter: string): string => textFrom(sourceHints, adapter) ?? ''
export const migrationFieldLabel = (adapter: string, field: string, choice?: string): string =>
  textFrom(fields, [adapter, field, ...(choice === undefined ? [] : [choice])].join('.')) ?? choice ?? field
export const migrationFeatureLabel = (feature: string): string => textFrom(features, feature) ?? feature
export const migrationSupportLabel = (support: string): string => textFrom(supports, support) ?? support
export const migrationResultLabel = (result: MigrationItemView['result']): string => t(results[result])

export const migrationStateLabel = ({ phase, status, outcome, actions }: Pick<MigrationJobView, 'phase' | 'status' | 'outcome' | 'actions'>): string => {
  if (phase === 'source' && !actions.includes('check')) return t('migrationWaitingForFile')
  // Read, and nothing in it can be imported.
  if (phase === 'preflight' && status === 'waiting' && !actions.includes('prepare')) return t('migrationStateUnusable')
  const state = `${phase}-${status}`
  return textFrom(states, `${state}-${outcome}`) ?? textFrom(states, state) ?? state
}

/** Remarks about one link, which the server names by its words where it has some. */
const LINK_REMARKS: ReadonlySet<string> = new Set(['broken-link', 'link-restricted', 'link-failed', 'link-excluded', 'link-removed', 'link-anchor'])

/** Why an item is held back for its space, which says more than that it is treated as restricted. */
const SPACE_BLOCKS: ReadonlySet<string> = new Set(
  ['not-closable', 'in-use', 'other-members', 'opened', 'outside', 'not-prepared'].map((why) => `space-${why}`),
)
export const isHeldForSpace = (issues: ReadonlyArray<{ readonly code: string }>): boolean => issues.some(({ code }) => SPACE_BLOCKS.has(code))

/** A remark in the interface language, or as the server wrote it when its code is new. */
export const migrationRemark = ({ code, message, position }: {
  readonly code: string | null
  readonly message?: string | null
  readonly position?: string
}): string => {
  const listed = listedIn(message ?? '')
  const detail = code === 'view-partial' ? listed.split(', ').map((part) => textFrom(viewParts, part) ?? part).join(t('listSeparator')) : listed
  const parts = code === 'base-imported' ? BASE_IMPORTED.exec(message ?? '')?.groups
    : code === 'base-columns' ? BASE_COLUMNS.exec(message ?? '')?.groups
      : code === 'base-rows-held' ? BASE_ROWS_HELD.exec(message ?? '')?.groups : undefined
  const named = { name: namedIn(message ?? ''), detail, ...parts, ...(parts?.listed === undefined ? {} : { columns: columnsIn(parts.listed) }) }
  const text = textFrom(remarks, code ?? '', named) ?? textFrom(steps, code ?? '') ?? (message ? localizeServerError(message) ?? message : code ?? '')
  // The words are what somebody looks for in the page. An address of the source may be that of the page itself.
  const words = LINK_REMARKS.has(code ?? '') ? /“(.*)”$/s.exec(message ?? '')?.[1] : undefined
  if (words) return text.includes(words) ? text : `${text} (${t('migrationQuoted', { text: words })})`
  return position && !text.includes(position) ? `${text} (${position})` : text
}

/** Those that read differently before anything is written, or after it. */
const foundAt: Readonly<Record<'plan' | 'result', Texts>> = {
  plan: { 'file-missing': 'migrationFoundFileMissingPlan', 'broken-link': 'migrationFoundBrokenLinkPlan' },
  result: { 'needs-review': 'migrationFoundNeedsReviewResult' },
}

/** A finding of the checks. Those of the check of the source are named after its remarks. */
export const migrationFindingText = ({ code, message }: { readonly code: string; readonly message: string }, stage?: 'plan' | 'result'): string =>
  (stage ? textFrom(foundAt[stage], code) : null) ?? textFrom(found, code) ?? migrationRemark({ code: code.replace(/^source-/, ''), message })
