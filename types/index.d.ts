/**
 * The values cc-session-hud keeps in `$.state` for the life of one session.
 *
 * Stats are bumped from turn/step hooks; the context figure comes from the
 * engine's `session.measure` event and `$.session.usage()`. A hot reload of the
 * module meets the values the previous copy wrote, which is why the atoms carry
 * a `shape` tag.
 */
export type HudStats = {
  /** Turns (rounds) of the main loop, not of subagents. */
  rounds: number
  /** Model requests (steps) of the main loop. */
  steps: number
  /** Uncached input tokens over every main-loop step. */
  inputTokens: number
  /** Generated tokens over every main-loop step. */
  outputTokens: number
  /** Input tokens served by the prompt cache. */
  cacheReadTokens: number
  /** Input tokens written to the prompt cache. */
  cacheWriteTokens: number
  /** Output tokens per second of the last step, null until one is measured. */
  lastTokPerSec: number | null
}

/** The live context figure from `session.measure` / `$.session.usage()`. */
export type UsageFigures = {
  contextPercent: number | null
  /** `$.clock.now()` milliseconds of the last reading. */
  at: number
}

/**
 * The two configured quota windows, as the share still available (0–100; 100 =
 * untouched), read from the configured endpoint and derived by `quotaMode`.
 * `null` means the window was absent or unreadable — the band shows `—`, never
 * a guessed number.
 */
export type QuotaFigures = {
  /** How the right-edge quota should read. */
  status: 'idle' | 'syncing' | 'ready' | 'error'
  /** Share of the first window still available. */
  firstPercent: number | null
  /** Share of the second window still available. */
  secondPercent: number | null
  /** Account name the endpoint sent, drawn before the windows; '' for none. */
  name: string
  /** Labels the endpoint sent with each window; '' falls back to the option. */
  label1: string
  label2: string
  /** `$.clock.now()` milliseconds of the last successful reading. */
  at: number
}

declare module 'claude-code' {
  interface PluginState {
    'cc-session-hud': {
      stats: Shaped<HudStats>
      usage: Shaped<UsageFigures>
      quota: Shaped<QuotaFigures>
    }
  }
}
