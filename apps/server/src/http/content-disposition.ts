/** HTTP headers are ASCII only, so other characters go in the encoded form that every browser prefers. */
export const contentDisposition = (type: 'inline' | 'attachment', filename: string): string => {
  const encoded = encodeURIComponent(filename.toWellFormed()).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
  return `${type}; filename="${filename.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encoded}`
}
