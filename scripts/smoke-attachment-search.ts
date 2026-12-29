/**
 * Checks in a running container that the text of attachments is read and found:
 * the image has its own set of packages, its own user and its own shell.
 *
 *   bun scripts/smoke-attachment-search.ts http://127.0.0.1:4000
 */
import { docxFile, overExpandingPdf, pdfFile } from '../apps/server/src/attachments/test-support.ts'
import { DOCX_MIME, PDF_MIME } from '../apps/server/src/attachments/types.ts'

const origin = process.argv[2] ?? 'http://127.0.0.1:4000'
const WAIT_MS = 90_000
let token = ''

const call = async <T>(method: string, path: string, body?: object): Promise<T> => {
  const isForm = body instanceof FormData
  const response = await fetch(`${origin}${path}`, {
    method,
    headers: { ...(token && { authorization: `Bearer ${token}` }), ...(body && !isForm && { 'content-type': 'application/json' }) },
    body: isForm ? body : body && JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`)
  return await response.json() as T
}

const upload = async (name: string, bytes: Uint8Array, type: string): Promise<string> => {
  const form = new FormData()
  form.set('file', new File([bytes], name, { type }))
  return (await call<{ url: string }>('POST', '/api/assets', form)).url
}

const waitFor = async (what: string, check: () => Promise<boolean>): Promise<void> => {
  const deadline = Date.now() + WAIT_MS
  while (!await check()) {
    if (Date.now() > deadline) {
      console.error(JSON.stringify(await call('GET', '/api/admin/attachment-texts'), null, 2))
      throw new Error(`Not in time: ${what}`)
    }
    await Bun.sleep(1_000)
  }
  console.log(`✓ ${what}`)
}

token = (await call<{ token: string }>('POST', '/api/setup/complete', {
  email: 'smoke@example.com', name: 'Smoke', password: 'smoke-password', siteTitle: 'Smoke', theme: 'system', tokenizer: 'unicode61', sampleContent: false,
})).token
const links = await Promise.all([
  upload('contract.pdf', pdfFile({ pages: ['業務委託契約書'] }), PDF_MIME),
  upload('minutes.docx', docxFile({ paragraphs: ['Minutes about a zebra'] }), DOCX_MIME),
  upload('bomb.pdf', overExpandingPdf(1_200_000_000), PDF_MIME),
])
await call('POST', '/api/pages', { path: 'files', title: 'Files', content: links.map((url) => `[file](${url})`).join('\n'), status: 'verified' })

const finds = async (query: string, filename: string): Promise<boolean> =>
  (await call<{ hits: Array<{ attachment?: { filename: string } }> }>('GET', `/api/search?q=${encodeURIComponent(query)}`))
    .hits.some(({ attachment }) => attachment?.filename === filename)
await waitFor('finds the text of a PDF', () => finds('委託契約', 'contract.pdf'))
await waitFor('finds the text of a DOCX', () => finds('zebra', 'minutes.docx'))
await waitFor('stops a PDF that needs too much memory', async () => {
  const { attachments } = await call<{ attachments: Array<{ filename: string; reason: string | null }> }>('GET', '/api/admin/attachment-texts?state=too-large')
  return attachments.some(({ filename, reason }) => filename === 'bomb.pdf' && reason === 'memory')
})
await call('GET', '/api/health')
