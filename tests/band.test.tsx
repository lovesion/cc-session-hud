import { expect, mock, test } from 'claude-code/testing'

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

test('the band draws the session figures on every surface', async ($, on) => {
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.measure', () => ({ changed: [] }))
  mock.store(on)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    const row = await ui.find({ type: 'Text', text: /turns/ })

    expect(row?.text).toContain('0 turns 0 steps')
    expect(row?.text).toContain('tok/s')
    expect(row?.text).toContain('ctx')
    // No quota endpoint configured: the quota side must not appear.
    expect(row?.text).not.toContain('5h:')

    await ui.unmount()
  }
})

test(
  'the labels follow the configured language',
  { options: { language: 'zh' } },
  async ($, on) => {
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('session.measure', () => ({ changed: [] }))
    mock.store(on)

    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    const row = await ui.find({ type: 'Text', text: /轮/ })

    expect(row?.text).toContain('0轮 0步')
    expect(row?.text).toContain('上下文')

    await ui.unmount()
  },
)
