/**
 * Path & heading slugification — pure, dependency-free, and Unicode-friendly.
 *
 * We use an allow-list (keep letters & numbers, turn everything else into a
 * hyphen) rather than a block-list, so it's robust to arbitrary punctuation.
 * Crucially it keeps non-ASCII letters, so Japanese, Cyrillic, etc. survive in
 * paths and anchors (e.g. `/ガイド/はじめに`).
 */

import { isPersonalSpaceKey } from './spaces.ts'

const NON_WORD = /[^\p{L}\p{N}]+/gu
const MULTI_DASH = /-{2,}/g
const EDGE_DASH = /^-+|-+$/g

/** Slugify a single segment (no slashes): lowercase, non-word runs → `-`. */
export const slugifySegment = (input: string): string =>
  input
    .normalize('NFKC')
    .toLowerCase()
    .replace(NON_WORD, '-')
    .replace(MULTI_DASH, '-')
    .replace(EDGE_DASH, '')

/** Slugify every segment, except the key of a personal space in front. */
const slugifySegments = (segments: readonly string[], slugify: (segment: string) => string): string =>
  segments
    .map((segment, index) => index === 0 && isPersonalSpaceKey(segment) ? segment : slugify(segment))
    .filter((segment) => segment.length > 0)
    .join('/')

/**
 * Normalise a full wiki path: split on `/`, slugify each segment, drop empties.
 * `"  Docs / Getting Started "` → `"docs/getting-started"`.
 */
export const normalizePath = (input: string): string =>
  slugifySegments(input.split('/').map((segment) => segment.trim()).filter(Boolean), slugifySegment)

/** Slugify heading text into an anchor id. Shared by the renderer and the TOC. */
export const slugifyHeading = (input: string): string => slugifySegment(input) || 'section'

/** The path that a link in a page names. */
export const normalizeLinkPath = (input: string): string => slugifySegments(input.trim().split('/'), slugifyHeading)
