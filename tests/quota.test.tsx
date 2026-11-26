import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'

/**
 * The quota side is the one part every installer configures differently, so it
 * gets its own test: a JSON body, the three quota modes and the two window
 * paths, with the HTTP call answered by a stub beneath the plugin.
 */

const BAND = {
  plugin: 'cc-session-hud',
  component: 'AbovePrompt',
  requestId: 'cc-session-hud',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 4,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 3 },
    view: {},
  },
} as const

const BODY = JSON.stringify({
  windows: {
    fiveHour: { used: 42, cap: 100 },
    weekly: { used: 18, cap: 60 },
  },
  limits: [{ remaining: 58 }, { remaining: 82 }],
})

function stubEngine(on: On, body: string = BODY): void {
  // Nothing sits beneath the plugin in a test, so each call on `$` the plugin
  // makes while starting and reading quota is answered here.
  on('session.start', (_, e) => ({ sessionId: 's', cwd: e.cwd }))
  on('session.measure', () => ({ changed: [] }))
  mock.store(on)
  mock.env(on, {})
  mock.clock(on)
  on('ui.status', () => ({ value: undefined }))
  on('http.fetch', () => ({
    value: { status: 200, ok: true, headers: {}, text: body },
  }))
}

/** Raises the session start the plugin fetches quota from, then draws. */
async function mountAfterStart($: Engine, surface: 'terminal' | 'desktop') {
  await $.session.start({ cwd: '/', surface, isInteractive: true })
  return $.ui.mount({ ...BAND, surface })
}

test(
  'object mode reads {used, cap} as the share left',
  {
    options: {
      quotaUrl: 'https://example.test/usage',
      quotaMode: 'object',
      quotaPath1: 'windows.fiveHour',
      quotaPath2: 'windows.weekly',
    },
  },
  async ($, on) => {
    stubEngine(on)

    const ui = await mountAfterStart($, 'desktop')
    const row = await ui.find({ type: 'Text', text: /5h:/ })

    expect(row?.text).toContain('5h:58% wk:70%')
    await ui.unmount()
  },
)

test(
  'an endpoint may name the account and label its own windows',
  {
    options: {
      quotaUrl: 'https://example.test/rotating',
      quotaMode: 'object',
      quotaPath1: 'windows.first',
      quotaPath2: 'windows.second',
    },
  },
  async ($, on) => {
    stubEngine(
      on,
      JSON.stringify({
        name: 'GOAT',
        windows: {
          first: { used: 42, cap: 100, label: '5h' },
          second: { used: 18, cap: 60, label: '周' },
        },
      }),
    )

    const ui = await mountAfterStart($, 'desktop')
    const row = await ui.find({ type: 'Text', text: /GOAT/ })

    expect(row?.text).toContain('GOAT 5h:58% 周:70%')
    await ui.unmount()
  },
)

test(
  'percentRemaining mode takes the value as it stands, indexing arrays',
  {
    options: {
      quotaUrl: 'https://example.test/usage',
      quotaMode: 'percentRemaining',
      quotaLabel1: 'day',
      quotaLabel2: '',
      quotaPath1: 'limits.0.remaining',
      quotaPath2: 'limits.1.remaining',
    },
  },
  async ($, on) => {
    stubEngine(on)

    const ui = await mountAfterStart($, 'desktop')
    const row = await ui.find({ type: 'Text', text: /day:/ })

    // The second label is empty, so only one window is drawn.
    expect(row?.text).toContain('day:58%')
    expect(row?.text).not.toContain('wk')
    await ui.unmount()
  },
)

test('no quota endpoint means no request and no quota text', async ($, on) => {
  let calls = 0
  on('session.start', (_, e) => ({ sessionId: 's', cwd: e.cwd }))
  on('session.measure', () => ({ changed: [] }))
  on('ui.status', () => ({ value: undefined }))
  on('http.fetch', () => {
    calls += 1
    return { value: { status: 200, ok: true, headers: {}, text: '{}' } }
  })
  mock.store(on)
  mock.env(on, {})
  mock.clock(on)

  const ui = await mountAfterStart($, 'desktop')
  const rows = await ui.findAll({ type: 'Text' })

  expect(calls).toBe(0)
  for (const row of rows) expect(row.text).not.toContain('5h:')
  await ui.unmount()
})

test(
  'percentUsed mode inverts the value',
  {
    options: {
      quotaUrl: 'https://example.test/usage',
      quotaMode: 'percentUsed',
      quotaLabel1: '5h',
      quotaLabel2: '',
      quotaPath1: 'windows.fiveHour.used',
    },
  },
  async ($, on) => {
    stubEngine(on)

    const ui = await mountAfterStart($, 'desktop')
    const row = await ui.find({ type: 'Text', text: /5h:/ })

    expect(row?.text).toContain('5h:58%')
    await ui.unmount()
  },
)
