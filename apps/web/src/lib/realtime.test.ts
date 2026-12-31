import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const realtimeTicket = vi.fn(async () => ({ ticket: 'ticket' }))
vi.mock('./api', () => ({ Api: { realtimeTicket: () => realtimeTicket() }, getToken: () => 'token' }))

class Stream {
  static opened: Stream[] = []
  closed = false
  onopen: (() => void) | null = null
  onmessage: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor() {
    Stream.opened.push(this)
  }
  close(): void {
    this.closed = true
  }
}

const open = () => Stream.opened.filter((stream) => !stream.closed)
const leave = () => window.dispatchEvent(new Event('pagehide'))
const show = (persisted: boolean) => window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }))

describe('the event stream of a page that is left', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('EventSource', Stream)
    Stream.opened = []
    vi.resetModules()
  })

  afterEach(() => {
    // The listeners of this module copy stay on the window; leaving keeps it quiet.
    leave()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('is closed, and opened again when the page comes back from the cache', async () => {
    const { connectRealtime, onAccessChange } = await import('./realtime')
    const changed = vi.fn()
    onAccessChange(changed)
    connectRealtime()
    await vi.advanceTimersByTimeAsync(0)
    expect(open()).toHaveLength(1)

    leave()
    expect(open()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(open()).toHaveLength(0)

    show(true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(open()).toHaveLength(1)
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('is not opened by a ticket that arrives after the page was left', async () => {
    const { connectRealtime } = await import('./realtime')
    connectRealtime()
    leave()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(Stream.opened).toHaveLength(0)
  })
})
