import { describe, it, expect, vi } from 'vitest'

// Fake model stream: four chunks, 150 ms apart (about 600 ms in total)
vi.mock('groq-sdk', () => {
  class Groq {
    chat = {
      completions: {
        create: async () =>
          (async function* () {
            for (const t of ['a', 'b', 'c', 'd']) {
              await new Promise(r => setTimeout(r, 150))
              yield { choices: [{ delta: { content: t } }] }
            }
          })(),
      },
    }
  }
  return { default: Groq }
})

import { invokeClaudeStream } from '../server/claude'

function fakeRes() {
  const writes: { t: number; data: string }[] = []
  const t0 = performance.now()
  return {
    writes,
    setHeader: vi.fn(),
    flushHeaders: vi.fn(),
    write(d: string) { writes.push({ t: performance.now() - t0, data: d }); return true },
    end: vi.fn(),
  } as any
}

describe('invokeClaudeStream', () => {
  it('writes the first chunk long before the model has finished', async () => {
    const res = fakeRes()
    const start = performance.now()
    await invokeClaudeStream(
      { systemPrompt: 's', messages: [{ role: 'user', content: 'q' }] },
      res,
    )
    const total = performance.now() - start
    const chunks = res.writes.filter((w: any) => w.data.includes('"type":"chunk"'))

    expect(chunks.length).toBe(4)
    expect(chunks[0].t).toBeLessThan(300)            // first chunk arrives after about 150 ms
    expect(total - chunks[0].t).toBeGreaterThan(300) // most of the stream is still to come
    expect(res.flushHeaders).toHaveBeenCalled()
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'text/event-stream')
    expect(res.setHeader).toHaveBeenCalledWith('X-Accel-Buffering', 'no')
  })
})