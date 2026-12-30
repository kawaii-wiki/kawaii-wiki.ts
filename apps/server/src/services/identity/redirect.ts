/** A path on this wiki to go on to after signing in, or null. Anything that could lead elsewhere is dropped. */
export const safeRedirectPath = (value: string | null | undefined): string | null =>
  value && value.length <= 2000 && /^\/(?![/\\])[^\\\u0000-\u001f\u007f]*$/.test(value) ? value : null
