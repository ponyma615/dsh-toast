/** Normalize the bundle row's config; every field is optional and falls back to a documented default. */
const DEFAULTS = {
  enabled: true,
  completion: {
    enabled: true,
    notifyOn: ['completed', 'error', 'max-tokens'],
    includeSubagents: false,
    includeSide: false,
    maxTitleChars: 64,
    maxBodyChars: 400,
    coalescePerSession: true,
    suppressWhenForeground: true,
  },
  reply: {
    enabled: true,
    mode: 'queue',
    maxChars: 4000,
    placeholder: 'Reply to DSH',
    buttonLabel: 'Reply',
  },
  approval: {
    enabled: true,
    allowLabel: '允许一次',
    rejectLabel: '拒绝',
    timeoutMs: 600_000,
    maxPending: 8,
    suppressWhenForeground: false,
  },
  helper: {
    autoStart: true,
    aumid: 'Local.DshWinToast',
    targetBundleId: 'com.deepseek.dsh',
  },
}

const NOTIFY_REASONS = [
  'completed', 'error', 'max-tokens', 'aborted', 'blocked', 'interrupted', 'forked',
]

function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

function flag(value, fallback) {
  return typeof value === 'boolean' ? value : fallback
}

function text(value, fallback, max) {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  if (trimmed.length === 0) return fallback
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed
}

function integer(value, fallback, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const rounded = Math.round(value)
  if (rounded < min || rounded > max) return fallback
  return rounded
}

export function normalizeConfig(raw) {
  const root = record(raw)
  const completion = record(root.completion)
  const reply = record(root.reply)
  const approval = record(root.approval)
  const helper = record(root.helper)
  const reasons = Array.isArray(completion.notifyOn)
    ? completion.notifyOn.filter(value => typeof value === 'string' && NOTIFY_REASONS.includes(value))
    : DEFAULTS.completion.notifyOn
  return {
    enabled: flag(root.enabled, DEFAULTS.enabled),
    completion: {
      enabled: flag(completion.enabled, DEFAULTS.completion.enabled),
      notifyOn: reasons.length > 0 ? [...new Set(reasons)] : DEFAULTS.completion.notifyOn,
      includeSubagents: flag(completion.includeSubagents, DEFAULTS.completion.includeSubagents),
      includeSide: flag(completion.includeSide, DEFAULTS.completion.includeSide),
      maxTitleChars: integer(completion.maxTitleChars, DEFAULTS.completion.maxTitleChars, 8, 120),
      maxBodyChars: integer(completion.maxBodyChars, DEFAULTS.completion.maxBodyChars, 40, 400),
      coalescePerSession: flag(completion.coalescePerSession, DEFAULTS.completion.coalescePerSession),
      suppressWhenForeground: flag(completion.suppressWhenForeground, DEFAULTS.completion.suppressWhenForeground),
    },
    reply: {
      enabled: flag(reply.enabled, DEFAULTS.reply.enabled),
      mode: reply.mode === 'steer' ? 'steer' : 'queue',
      maxChars: integer(reply.maxChars, DEFAULTS.reply.maxChars, 1, 4000),
      placeholder: text(reply.placeholder, DEFAULTS.reply.placeholder, 60),
      buttonLabel: text(reply.buttonLabel, DEFAULTS.reply.buttonLabel, 24),
    },
    approval: {
      enabled: flag(approval.enabled, DEFAULTS.approval.enabled),
      allowLabel: text(approval.allowLabel, DEFAULTS.approval.allowLabel, 24),
      rejectLabel: text(approval.rejectLabel, DEFAULTS.approval.rejectLabel, 24),
      timeoutMs: integer(approval.timeoutMs, DEFAULTS.approval.timeoutMs, 5_000, 3_600_000),
      maxPending: integer(approval.maxPending, DEFAULTS.approval.maxPending, 1, 32),
      suppressWhenForeground: flag(approval.suppressWhenForeground, DEFAULTS.approval.suppressWhenForeground),
    },
    helper: {
      autoStart: flag(helper.autoStart, DEFAULTS.helper.autoStart),
      aumid: text(helper.aumid, DEFAULTS.helper.aumid, 64),
      targetBundleId: text(helper.targetBundleId, DEFAULTS.helper.targetBundleId, 128),
    },
  }
}

export { DEFAULTS, NOTIFY_REASONS }
