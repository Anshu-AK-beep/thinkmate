import { writeFileSync } from 'node:fs'
import { invokeClaude, invokeClaudeStream } from '../server/claude'
import { SYSTEM_PROMPT, buildAnalysisPrompt } from '../src/lib/prompts'

const N_STREAM = Number(process.argv[2] ?? 50)
const N_NON = Number(process.argv[3] ?? 20)
const GAP_MS = Number(process.argv[4] ?? 12000)
const WARMUP = 2

const userMessage = buildAnalysisPrompt({
  problem: 'Find the derivative of f(x) = x^2 * sin(x).',
  subject: 'math',
  studentResponse: 'I think I differentiate each part separately, so 2x * cos(x).',
  conversationHistory: [],
  attemptNumber: 1,
} as any)

const opts = {
  systemPrompt: SYSTEM_PROMPT,
  messages: [{ role: 'user', content: userMessage }] as any,
  maxTokens: 1200,
  temperature: 0.5,
}

function fakeRes() {
  const t0 = performance.now()
  let first: number | null = null
  let chunks = 0
  return {
    firstMs: () => first,
    chunkCount: () => chunks,
    setHeader() {},
    flushHeaders() {},
    write() { chunks++; if (first === null) first = performance.now() - t0; return true },
    end() {},
  } as any
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const pct = (a: number[], p: number) => {
  const s = [...a].sort((x, y) => x - y)
  return s.length ? s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] : NaN
}

async function one(mode: 'stream' | 'non') {
  const t0 = performance.now()
  if (mode === 'stream') {
    const res = fakeRes()
    const text = await invokeClaudeStream(opts, res)
    return { mode, firstMs: res.firstMs() as number, totalMs: performance.now() - t0, chunks: res.chunkCount() as number, chars: text.length }
  }
  const text = await invokeClaude(opts)
  return { mode, firstMs: NaN, totalMs: performance.now() - t0, chunks: 0, chars: text.length }
}

async function phase(mode: 'stream' | 'non', n: number) {
  const rows: any[] = []
  let errors = 0
  for (let i = 1; i <= n + WARMUP; i++) {
    try {
      const r = await one(mode)
      if (i > WARMUP) rows.push({ i, ...r })
    } catch (e: any) {
      errors++
      console.log(mode, 'error on run', i, e?.status ?? '', String(e?.message ?? e).slice(0, 100))
      await sleep(30000)
    }
    await sleep(GAP_MS)
  }
  return { rows, errors }
}

function report(label: string, rows: any[], errors: number) {
  const c = (k: string) => rows.map(r => r[k]).filter((v: number) => !Number.isNaN(v))
  console.log(`${label}: kept=${rows.length} errors=${errors}`)
  if (rows[0] && !Number.isNaN(rows[0].firstMs)) console.log('  firstMs  p50', pct(c('firstMs'), 50).toFixed(0), 'p95', pct(c('firstMs'), 95).toFixed(0))
  console.log('  totalMs  p50', pct(c('totalMs'), 50).toFixed(0), 'p95', pct(c('totalMs'), 95).toFixed(0))
  console.log('  chars    p50', pct(c('chars'), 50), 'min', Math.min(...c('chars')), '| runs under 200 chars:', rows.filter(r => r.chars < 200).length)
}

async function main() {
  const s = await phase('stream', N_STREAM)
  const n = await phase('non', N_NON)
  console.log('model:', process.env.GROQ_MODEL, '| gap ms:', GAP_MS)
  report('stream', s.rows, s.errors)
  report('non-stream', n.rows, n.errors)
  writeFileSync('scripts/bench2_results.json', JSON.stringify({ model: process.env.GROQ_MODEL, GAP_MS, stream: s.rows, non: n.rows }, null, 2))
}
main()