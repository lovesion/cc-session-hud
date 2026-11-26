import { atom, read, update } from 'claude-code'
import type { EngineInterface, PluginOptions, Register } from 'claude-code'
import type { HudStats, QuotaFigures, UsageFigures } from '../types'

/**
 * A one-line session HUD drawn in the documented `AbovePrompt` band — the row
 * directly above the prompt input. The tree is ours, the host adds no plugin
 * name, so the line is only the figures:
 *
 * `⟳ 2轮 24步 · ⚡ 103 tok/s · ▦ 5.46M tok · 缓存 99% · 上下文 23%   5h:58% wk:82%`
 *
 * The left half counts this session; the right edge, when a quota endpoint is
 * configured, shows up to two rate-limit windows read from any HTTP endpoint
 * the person points it at. With no endpoint configured the right side is
 * absent and the plugin makes no network request at all.
 *
 * Nothing here is tied to one provider: the endpoint, auth header, how to read
 * a window out of the response and the two window paths all come from the
 * plugin's `userConfig`.
 *
 * Everything it reads is a documented engine surface:
 *   - $.session.usage() / session.measure   the live context window
 *   - turn.start / turn.step                rounds, steps, token usage
 *   - ui.render AbovePrompt                 the band above the prompt input
 *   - $.http.fetch                          the optional quota endpoint
 *   - $.clock.every                         the quota refresh timer
 *   - $.store                               the last quota reading, across sessions
 *
 * The engine identifies a mod by its folder name, not by `plugin.json` name:
 * the installed folder must be `cc-session-hud`, or every `$.state` write is
 * refused as owned by a different plugin.
 */

// Five minutes is the default. An endpoint that rotates which account it
// shows can ask for a shorter redraw through `quotaRefreshSeconds`; a remote
// endpoint should keep this default so it is not polled every few seconds.
const QUOTA_REFRESH_MS = 5 * 60 * 1000
const QUOTA_MIN_GAP_MS = 60 * 1000
const QUOTA_STORE_GAP_MS = 60 * 1000

const stats = atom(
  { plugin: 'cc-session-hud', key: 'stats' } as const,
  {
    rounds: 0,
    steps: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    lastTokPerSec: null,
  },
  { shape: 'stats-1' },
)

const usageFigures = atom(
  { plugin: 'cc-session-hud', key: 'usage' } as const,
  { contextPercent: null, at: 0 } as UsageFigures,
  { shape: 'usage-1' },
)

const quota = atom(
  { plugin: 'cc-session-hud', key: 'quota' } as const,
  {
    firstPercent: null,
    secondPercent: null,
    name: '',
    label1: '',
    label2: '',
    at: 0,
    status: 'idle',
  } as QuotaFigures,
  { shape: 'quota-2' },
)

// ── labels ──────────────────────────────────────────────────────────────────

/**
 * The words in the band. The two suffixes carry their own separator, since
 * English needs a space before the noun (`2 turns`) and Chinese does not
 * (`2轮`).
 */
type Labels = {
  roundSuffix: string
  stepSuffix: string
  cache: string
  context: string
  syncing: string
  none: string
}

const EN: Labels = {
  roundSuffix: ' turns',
  stepSuffix: ' steps',
  cache: 'cache',
  context: 'ctx',
  syncing: 'sync',
  none: '—',
}

const ZH: Labels = {
  roundSuffix: '轮',
  stepSuffix: '步',
  cache: '缓存',
  context: '上下文',
  syncing: '同步中',
  none: '—',
}

/** Unknown values fall back to English, since the option list is a picker. */
function labelsFor(language: string): Labels {
  return language === 'zh' ? ZH : EN
}

// ── session figures ─────────────────────────────────────────────────────────

function emptyStats(): HudStats {
  return {
    rounds: 0,
    steps: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    lastTokPerSec: null,
  }
}

/** The input-side total: what a cache hit rate is a fraction of. */
function inputSide(s: HudStats): number {
  return s.inputTokens + s.cacheReadTokens + s.cacheWriteTokens
}

function totalTokens(s: HudStats): number {
  return inputSide(s) + s.outputTokens
}

function cacheHit(s: HudStats): number | null {
  const base = inputSide(s)
  if (base <= 0) return null
  return Math.round((s.cacheReadTokens / base) * 100)
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) {
    return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 1 : 2)}M`
  }
  if (n >= 1_000) {
    return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k`
  }
  return String(Math.round(n))
}

function bandText(
  s: HudStats,
  contextPercent: number | null,
  labels: Labels,
): string {
  const hit = cacheHit(s)
  const tps = s.lastTokPerSec === null ? '—' : String(Math.round(s.lastTokPerSec))
  const ctx = contextPercent === null ? '—' : `${Math.round(contextPercent)}%`
  return [
    `⟳ ${s.rounds}${labels.roundSuffix} ${s.steps}${labels.stepSuffix}`,
    `⚡ ${tps} tok/s`,
    `▦ ${formatTokens(totalTokens(s))} tok`,
    `${labels.cache} ${hit === null ? '—' : `${hit}%`}`,
    `${labels.context} ${ctx}`,
  ].join(' · ')
}

/** Read the engine's context figure once and keep it in state. */
async function syncUsage($: EngineInterface): Promise<void> {
  try {
    const usage = await $.session.usage()
    await update($, usageFigures, () => ({
      contextPercent: usage.context.percent ?? null,
      at: Date.now(),
    }))
  } catch {
    // Leave the previous figure up.
  }
}

// ── quota ───────────────────────────────────────────────────────────────────

function objectOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

/**
 * Walks a dot path into the response (`windowLimits.fiveHour`), numeric
 * segments indexing arrays (`windows.0.percent`). An empty path answers the
 * whole body.
 */
function atPath(root: unknown, path: string): unknown {
  if (path === '') return root
  let node: unknown = root
  for (const segment of path.split('.')) {
    if (segment === '') continue
    if (Array.isArray(node)) {
      const index = Number(segment)
      if (!Number.isInteger(index)) return undefined
      node = node[index]
    } else {
      const obj = objectOf(node)
      if (!obj) return undefined
      node = obj[segment]
    }
    if (node === undefined) return undefined
  }
  return node
}

function numberAt(obj: Record<string, unknown>, names: string[]): number | null {
  for (const name of names) {
    const value = obj[name]
    if (typeof value === 'number' && Number.isFinite(value)) return value
  }
  return null
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)))
}

/**
 * One window as the share still available (0–100; 100 = untouched), the way a
 * quota reads. `null` when the window is absent or unreadable, so the band can
 * show `—` rather than a guessed figure.
 */
function windowPercent(value: unknown, mode: string): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (mode === 'percentUsed') return clampPercent(100 - value)
    return clampPercent(value)
  }
  const w = objectOf(value)
  if (!w) return null
  const used = numberAt(w, ['used', 'value', 'consumed', 'current'])
  const cap = numberAt(w, ['cap', 'limit', 'max', 'total'])
  if (used === null || cap === null || cap <= 0) return null
  return clampPercent(100 - (used / cap) * 100)
}

type QuotaReading = {
  firstPercent: number | null
  secondPercent: number | null
  /** The account the endpoint is showing; '' when it sends none. */
  name: string
  /** A label the endpoint drew with each window; '' to keep the option. */
  label1: string
  label2: string
}

/** The short label an endpoint may put on a window object. */
function windowLabel(value: unknown): string {
  const w = objectOf(value)
  if (!w) return ''
  const label = w['label']
  return typeof label === 'string' ? label.trim() : ''
}

/**
 * What a quota refresh needs. It is a top-level shape because the loader only
 * lets a hook hand `$` to a function declared at the top of this module.
 */
type QuotaConfig = {
  url: string
  apiKey: string
  /** The key a fetch resolved, kept so the cache fingerprint matches it. */
  resolvedKey: string
  headerName: string
  headerPrefix: string
  mode: string
  path1: string
  path2: string
  lastAttemptAt: number
  /** When the reading was last put in the store; not on every display tick. */
  lastStoreAt: number
  inFlight: boolean
}

function cleanKey(raw: string): string {
  return raw
    .replace(/^﻿/, '')
    .trim()
    .replace(/^"(.*)"$/s, '$1')
    .trim()
}

/** FNV-1a over the endpoint and key: the store keeps this, never the key. */
function fingerprint(url: string, key: string): number {
  const text = `${url}\n${key}`
  let hash = 2166136261
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

/**
 * The key from the environment variable, used only when the plugin's own
 * config holds none. The name is a literal at the call site because the loader
 * lists the variables a module reads.
 */
async function envKey($: EngineInterface): Promise<string> {
  try {
    const value = await $.env.get('CC_SESSION_HUD_QUOTA_KEY')
    return value ? cleanKey(value) : ''
  } catch {
    return ''
  }
}

/** The key to send: the configured one, else the environment variable. */
async function resolveKey($: EngineInterface, config: QuotaConfig): Promise<string> {
  return config.apiKey || (await envKey($))
}

async function readQuota(
  $: EngineInterface,
  config: QuotaConfig,
): Promise<QuotaReading | null> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  }
  // The same key the store's fingerprint is taken over, so the cache is only
  // reused by the key that actually filled it.
  const key = config.resolvedKey || (await resolveKey($, config))
  if (key) {
    headers[config.headerName] = `${config.headerPrefix}${key}`
  }
  const res = await $.http.fetch(config.url, { headers })
  if (!res.ok) return null
  const body = parseJson(res.text)
  const first = config.path1 === '' ? undefined : atPath(body, config.path1)
  const second = config.path2 === '' ? undefined : atPath(body, config.path2)
  const root = objectOf(body)
  const name = root && typeof root['name'] === 'string' ? root['name'].trim() : ''
  const reading: QuotaReading = {
    firstPercent: config.path1 === '' ? null : windowPercent(first, config.mode),
    secondPercent: config.path2 === '' ? null : windowPercent(second, config.mode),
    name,
    label1: windowLabel(first),
    label2: windowLabel(second),
  }
  if (reading.firstPercent === null && reading.secondPercent === null) {
    return null
  }
  return reading
}

async function syncQuota(
  $: EngineInterface,
  config: QuotaConfig,
  force: boolean,
): Promise<void> {
  if (config.url === '') return
  if (config.inFlight) return
  const now = Date.now()
  if (!force && now - config.lastAttemptAt < QUOTA_MIN_GAP_MS) return

  config.inFlight = true
  try {
    // Resolve the key once for this fetch so the request and the cache entry
    // below agree on whose reading it is.
    config.resolvedKey = await resolveKey($, config)

    // Keep real numbers up while refreshing; with none, say the fetch is on.
    await update($, quota, q =>
      q.firstPercent === null && q.secondPercent === null
        ? { ...q, status: 'syncing' as const }
        : q,
    )

    config.lastAttemptAt = now
    const reading = await readQuota($, config)
    if (reading) {
      const at = Date.now()
      await update($, quota, () => ({ ...reading, at, status: 'ready' as const }))
      // A three-second display tick must not mean a store write every tick.
      if (at - config.lastStoreAt >= QUOTA_STORE_GAP_MS) {
        try {
          await $.store.set('quota', {
            ...reading,
            at,
            fingerprint: fingerprint(config.url, config.resolvedKey),
          })
          config.lastStoreAt = at
        } catch {
          // The store only makes the next session draw faster.
        }
      }
    } else {
      await update($, quota, q =>
        q.firstPercent === null && q.secondPercent === null
          ? { ...q, status: 'error' as const }
          : q,
      )
    }
  } catch {
    // Network or shape failure: keep the last real reading. The key is never
    // put into state, a toast, or an error message.
    await update($, quota, q =>
      q.firstPercent === null && q.secondPercent === null
        ? { ...q, status: 'error' as const }
        : q,
    )
  } finally {
    config.inFlight = false
  }
}

/**
 * The last reading, kept across sessions, so opening a session draws real
 * numbers at once instead of dashes for the second the endpoint takes. Only a
 * reading from the same endpoint and key is used.
 */
async function seedQuota($: EngineInterface, config: QuotaConfig): Promise<void> {
  if (config.url === '') return
  try {
    config.resolvedKey = await resolveKey($, config)
    const cached = objectOf(await $.store.get('quota'))
    if (!cached) return
    if (cached.fingerprint !== fingerprint(config.url, config.resolvedKey)) return
    const at = typeof cached.at === 'number' ? cached.at : 0
    const firstPercent =
      typeof cached.firstPercent === 'number' ? cached.firstPercent : null
    const secondPercent =
      typeof cached.secondPercent === 'number' ? cached.secondPercent : null
    if (firstPercent === null && secondPercent === null) return
    await update($, quota, () => ({
      firstPercent,
      secondPercent,
      name: typeof cached.name === 'string' ? cached.name : '',
      label1: typeof cached.label1 === 'string' ? cached.label1 : '',
      label2: typeof cached.label2 === 'string' ? cached.label2 : '',
      at,
      status: 'ready' as const,
    }))
  } catch {
    // A missing or unreadable store just means the first fetch fills it in.
  }
}

/**
 * `5h:58% wk:82%` — the share left in each configured window. Before the first
 * reading it says `sync` beside each label, so the band never looks like it
 * failed.
 */
function quotaText(
  q: QuotaFigures,
  label1: string,
  label2: string,
  labels: Labels,
): string {
  const one = (label: string, value: number | null): string => {
    if (label === '') return ''
    if (q.status === 'idle' || q.status === 'syncing') {
      return `${label}:${labels.syncing}`
    }
    return `${label}:${value === null ? labels.none : `${value}%`}`
  }
  const parts = [
    one(q.label1 || label1, q.firstPercent),
    one(q.label2 || label2, q.secondPercent),
  ].filter(part => part !== '')
  if (parts.length === 0) return ''
  const windows = parts.join(' ')
  return q.name === '' ? windows : `${q.name} ${windows}`
}

function optionString(options: PluginOptions, key: string): string {
  const value = options[key]
  return typeof value === 'string' ? value.trim() : ''
}

function optionBool(
  options: PluginOptions,
  key: string,
  fallback: boolean,
): boolean {
  const value = options[key]
  return typeof value === 'boolean' ? value : fallback
}

/**
 * How often the quota side is redrawn. Blank or unreadable keeps the five
 * minute default; an endpoint that rotates its own windows can ask for less,
 * down to one second and up to an hour.
 */
function refreshIntervalMs(options: PluginOptions): number {
  const seconds = Number(optionString(options, 'quotaRefreshSeconds'))
  if (!Number.isFinite(seconds) || seconds <= 0) return QUOTA_REFRESH_MS
  const ms = Math.round(seconds * 1000)
  return Math.max(1000, Math.min(60 * 60 * 1000, ms))
}

function normalizeUrl(raw: string): string {
  const trimmed = raw.replace(/\/+$/, '')
  return /^https?:\/\/[^\s]+$/i.test(trimmed) ? trimmed : ''
}

export const register: Register = (on, options) => {
  // Everything the band needs is taken from `options` here, at load, not in
  // `session.start`: a drawing made before the session starts (a test mount, a
  // band restored after a reload) then already has the right words and URL.
  const headerName = optionString(options, 'quotaAuthHeader')
  const refreshMs = refreshIntervalMs(options)
  const config: QuotaConfig = {
    url: normalizeUrl(optionString(options, 'quotaUrl')),
    apiKey: cleanKey(optionString(options, 'quotaKey')),
    resolvedKey: '',
    headerName: headerName || 'Authorization',
    headerPrefix: headerName ? optionString(options, 'quotaAuthPrefix') : 'Bearer ',
    mode: optionString(options, 'quotaMode') || 'object',
    path1: optionString(options, 'quotaPath1'),
    path2: optionString(options, 'quotaPath2'),
    lastAttemptAt: 0,
    lastStoreAt: 0,
    inFlight: false,
  }
  let quotaTimer: { cancel: () => void } | null = null

  const labels: Labels = labelsFor(optionString(options, 'language'))
  const showStats = optionBool(options, 'showStats', true)
  const label1 = optionString(options, 'quotaLabel1')
  const label2 = optionString(options, 'quotaLabel2')

  on('session.start', async ($, e, next) => {
    config.lastAttemptAt = 0

    // A cheap "the module really loaded" marker, also what a self-check reads.
    try {
      await $.store.set('loadedAt', { at: Date.now(), version: '1.0.1' })
    } catch {
      // The store is a nicety; never block the session on it.
    }

    // Leave the footer status line free: the band is where this draws.
    try {
      $.ui.status(undefined)
    } catch {
      // A surface with no status line is fine.
    }

    quotaTimer?.cancel()
    quotaTimer = null
    if (config.url !== '') {
      await seedQuota($, config)
      quotaTimer = $.clock.every(refreshMs, () => {
        void syncQuota($, config, true).catch(() => {})
      })
      void syncQuota($, config, true).catch(() => {})
    }

    await syncUsage($)
    return next(e)
  })

  // The engine's own measurement: fires when the context window moves.
  on('session.measure', async ($, e, next) => {
    await update($, usageFigures, () => ({
      contextPercent: e.context.percent ?? null,
      at: Date.now(),
    }))
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (!e.agentId) {
      await update($, stats, s => ({ ...s, rounds: s.rounds + 1 }))
    }
    return next(e)
  })

  // One model request of a turn. The engine's stream is forwarded untouched;
  // the step's own usage is read off the result after it settles.
  on('turn.step', async function* ($, e, next) {
    const startedAt = await $.clock.now()
    const result = yield* next(e)
    if (e.agentId) return

    const endedAt = await $.clock.now()
    const usage = result.usage
    const seconds = Math.max(0.05, (endedAt - startedAt) / 1000)
    const tokPerSec = usage === null ? null : usage.output_tokens / seconds

    try {
      await update($, stats, s => ({
        ...s,
        steps: s.steps + 1,
        inputTokens: s.inputTokens + (usage?.input_tokens ?? 0),
        outputTokens: s.outputTokens + (usage?.output_tokens ?? 0),
        cacheReadTokens:
          s.cacheReadTokens + (usage?.cache_read_input_tokens ?? 0),
        cacheWriteTokens:
          s.cacheWriteTokens + (usage?.cache_creation_input_tokens ?? 0),
        lastTokPerSec: tokPerSec ?? s.lastTokPerSec,
      }))
    } catch {
      // Counting is best effort; never break the model stream for it.
    }

    await syncUsage($)
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (!e.agentId) {
      await syncUsage($)
      void syncQuota($, config, false).catch(() => {})
    }
    return done
  })

  on('session.end', async ($, e, next) => {
    quotaTimer?.cancel()
    quotaTimer = null

    if (e.reason === 'clear') {
      await update($, stats, () => emptyStats())
      try {
        $.ui.status(undefined)
      } catch {
        // A surface with no status line is fine.
      }
    }
    return next(e)
  })

  // ── the band ──────────────────────────────────────────────────────────────
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    // A survey holds the band; yield to it rather than draw over it.
    if (e.props.hasSurvey) return next(e)

    const [s, figures, q] = await Promise.all([
      read($, stats),
      read($, usageFigures),
      read($, quota),
    ])
    const { Box, Text } = $.ui.resolve(e)

    const left = showStats ? bandText(s, figures.contextPercent, labels) : ''
    const right =
      config.url === '' ? '' : quotaText(q, label1, label2, labels)

    if (left === '' && right === '') return next(e)

    if (right === '') {
      return (
        <Box width="100%">
          <Text dimColor wrap="truncate-end">
            {left}
          </Text>
        </Box>
      )
    }

    if (left === '') {
      return (
        <Box width="100%" justifyContent="flex-end">
          <Text dimColor tabular>
            {right}
          </Text>
        </Box>
      )
    }

    return (
      <Box width="100%" justifyContent="space-between" gap={2}>
        <Box flexShrink={1} minWidth={0}>
          <Text dimColor wrap="truncate-end">
            {left}
          </Text>
        </Box>
        <Box flexShrink={0}>
          <Text dimColor tabular>
            {right}
          </Text>
        </Box>
      </Box>
    )
  })
}
