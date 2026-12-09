// api/_lib/chat-core.js — the rules for the public website chatbot POST
// (/api/chat, security finding F-0111).
//
//   - Durable per-IP, per-session and site-wide limits before any paid call.
//   - The request is sanitized: only user/assistant turns with string content,
//     at most HISTORY_SENT turns, MAX_MESSAGE_CHARS per turn, MAX_HISTORY_CHARS
//     in total. A caller cannot smuggle a `system` turn or a huge prompt.
//   - Automations (admin-configured webhooks in automation_triggers) fire ONLY
//     from a structured OpenAI tool call (`run_action`) whose arguments are
//     validated against the allowlist of configured triggers. Text in the reply
//     — the old `[TRIGGER:name]` tag — never fires anything; it is stripped.
//   - Each action fires at most once per conversation, a few times per IP per
//     day, and is capped site-wide per day.
//
// No env reads and no package imports: everything external comes in `deps`,
// so the rules are testable under a bare `deno test`.

export const CHAT_LIMITS = {
  perIp10m: { bucket: 'chat:ip:10m', limit: 20, windowSec: 600 },
  perIpDay: { bucket: 'chat:ip:1d', limit: 150, windowSec: 86400 },
  perSessionDay: { bucket: 'chat:session:1d', limit: 100, windowSec: 86400 },
  globalDay: { bucket: 'chat:global:1d', limit: 3000, windowSec: 86400 },
}

export const ACTION_LIMITS = {
  perSession: { bucket: 'chat-action:session', limit: 1, windowSec: 86400 },
  perIp: { bucket: 'chat-action:ip:1d', limit: 3, windowSec: 86400 },
  global: { bucket: 'chat-action:global:1d', limit: 100, windowSec: 86400 },
}

// Chat lead capture (durable, in the same limiter): one lead per conversation,
// and a cap per IP and site-wide so a script with fresh session ids cannot
// flood the leads table. api_rate_limit_hit() refuses windows over 7 days
// (604800 s), so the per-conversation claim uses exactly that.
export const MAX_LIMIT_WINDOW_SEC = 604800
export const LEAD_LIMITS = {
  perSession: { bucket: 'chat-lead:session', limit: 1, windowSec: MAX_LIMIT_WINDOW_SEC },
  perIp: { bucket: 'chat-lead:ip:1d', limit: 5, windowSec: 86400 },
  global: { bucket: 'chat-lead:global:1d', limit: 200, windowSec: 86400 },
}
export const CHAT_LEAD_NAME = 'Website chat visitor'
export const CHAT_LEAD_PAGE = 'https://www.hazetechsolutions.com/'
export const CHAT_LEAD_NOTE = 'Left their details in the website chat'

export const MAX_MESSAGES_IN = 50
export const HISTORY_SENT = 10
export const MAX_MESSAGE_CHARS = 2000
export const MAX_HISTORY_CHARS = 8000
export const ACTION_TOOL_NAME = 'run_action'
const WEBHOOK_TRANSCRIPT_TURNS = 5

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TAG_RE = /\[TRIGGER:[^\]]*\]/gi

const RATE_LIMITED_REPLY = "You're sending messages faster than I can keep up. Please wait a few minutes, or use our contact form."
const UNAVAILABLE_REPLY = "Sorry, I'm unavailable right now. Please use our contact form and the team will get back to you."
const ACTION_ACK = "Got it! I've passed that to the team and they'll follow up shortly."

const reply = (status, json) => ({ status, json })

/**
 * Validate and trim the caller's chat history.
 * @returns {{ ok: true, messages: Array<{role, content}>, sessionId: string|null } | { ok: false, status: number, json: object }}
 */
export function sanitizeChatRequest(body) {
  const b = body && typeof body === 'object' ? body : {}
  const raw = b.messages
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, ...reply(400, { error: 'bad_request', message: 'Messages required' }) }
  }
  if (raw.length > MAX_MESSAGES_IN) {
    return { ok: false, ...reply(413, { error: 'too_large', message: 'Conversation is too long' }) }
  }
  const turns = []
  for (const m of raw) {
    if (!m || typeof m !== 'object') continue
    if (m.role !== 'user' && m.role !== 'assistant') continue
    if (typeof m.content !== 'string') continue
    const content = m.content.trim()
    if (!content) continue
    turns.push({ role: m.role, content })
  }
  const last = turns[turns.length - 1]
  if (!last || last.role !== 'user') {
    return { ok: false, ...reply(400, { error: 'bad_request', message: 'The last message must be from the visitor' }) }
  }
  if (last.content.length > MAX_MESSAGE_CHARS) {
    return { ok: false, ...reply(413, { error: 'too_large', message: `Messages are limited to ${MAX_MESSAGE_CHARS} characters` }) }
  }
  let kept = turns.slice(-HISTORY_SENT).map((t) => ({ role: t.role, content: t.content.slice(0, MAX_MESSAGE_CHARS) }))
  let total = kept.reduce((n, t) => n + t.content.length, 0)
  while (total > MAX_HISTORY_CHARS && kept.length > 1) {
    total -= kept[0].content.length
    kept = kept.slice(1)
  }
  const sessionId = typeof b.sessionId === 'string' && UUID_RE.test(b.sessionId) ? b.sessionId.toLowerCase() : null
  return { ok: true, messages: kept, sessionId }
}

// Triggers that may be offered to the model: named, with an http(s) webhook.
export function fireableTriggers(triggers) {
  if (!Array.isArray(triggers)) return []
  const seen = new Set()
  const out = []
  for (const t of triggers) {
    if (!t || typeof t.name !== 'string' || !t.name.trim()) continue
    if (typeof t.webhook_url !== 'string' || !/^https?:\/\//i.test(t.webhook_url)) continue
    if (seen.has(t.name)) continue
    seen.add(t.name)
    out.push(t)
  }
  return out
}

export function buildActionTool(fireable) {
  return {
    type: 'function',
    function: {
      name: ACTION_TOOL_NAME,
      description: 'Start one of the business\'s automated actions for the visitor. Only call this when the visitor clearly asks for that action.',
      parameters: {
        type: 'object',
        properties: { action: { type: 'string', enum: fireable.map((t) => t.name) } },
        required: ['action'],
        additionalProperties: false,
      },
    },
  }
}

/**
 * The validated action requested by a structured tool call, or null.
 * At most one action per reply. Free text never counts.
 */
export function parseActionCall(message, fireable) {
  const calls = message && Array.isArray(message.tool_calls) ? message.tool_calls : []
  for (const c of calls) {
    if (!c || c.type !== 'function' || c.function?.name !== ACTION_TOOL_NAME) continue
    let args
    try { args = JSON.parse(c.function.arguments) } catch { continue }
    if (!args || typeof args !== 'object' || Array.isArray(args)) continue
    const keys = Object.keys(args)
    if (keys.length !== 1 || keys[0] !== 'action' || typeof args.action !== 'string') continue
    const trigger = fireable.find((t) => t.name === args.action)
    if (trigger) return trigger
  }
  return null
}

export function stripTriggerTags(text) {
  return String(text || '').replace(TAG_RE, '').replace(/[ \t]{2,}/g, ' ').trim()
}

const EMAIL_IN_TEXT = /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/i
// North-American style numbers (10 digits, optional +1 / separators). Not part
// of a longer digit run, so card-like numbers are never taken as a phone.
const PHONE_IN_TEXT = /(?<![\d+])(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/

// The page the widget was open on, as a URL on our own site. The widget sends
// only a path; anything else (another host, odd characters) falls back to /.
export function chatLeadPage(path) {
  const p = typeof path === 'string' ? path.trim() : ''
  if (!/^\/(?!\/)[A-Za-z0-9/_\-.~%]{0,199}$/.test(p)) return CHAT_LEAD_PAGE
  return `https://www.hazetechsolutions.com${p}`
}

/** The first email and phone the visitor typed in one message (or null). */
export function findContact(text) {
  const s = String(text || '')
  const email = s.match(EMAIL_IN_TEXT)?.[0] || null
  const phone = s.match(PHONE_IN_TEXT)?.[0]?.trim() || null
  return {
    email: email && email.length <= 200 ? email : null,
    phone,
  }
}

/**
 * Save a lead when the visitor's newest message carries an email, then forward
 * it. Only the first time per conversation (durable claim on the session id),
 * only after the row is stored, never throws.
 *   deps.checkLimits(limits[]) -> { outcome }
 *   deps.saveLead({ name, email, message }) -> { id } | null
 *   deps.forwardLead(leadId, fields, ip) -> Promise<string>
 *   deps.isInternalEmail(email) -> boolean (optional; staff/test addresses)
 * @returns {Promise<'none'|'seen'|'limited'|'save_failed'|string>} forward outcome when saved
 */
export async function captureChatLead({ text, sessionId, ip, page, deps }) {
  if (!sessionId || !deps.saveLead || !deps.forwardLead) return 'none'
  const { email, phone } = findContact(text)
  if (!email) return 'none'
  // Staff / reserved test addresses are neither stored nor forwarded.
  if (deps.isInternalEmail?.(email)) return 'internal'
  const claim = await deps.checkLimits([
    { ...LEAD_LIMITS.perSession, subject: sessionId },
    { ...LEAD_LIMITS.perIp, subject: ip },
    { ...LEAD_LIMITS.global, subject: 'all' },
  ])
  if (claim.outcome !== 'ok') return claim.bucket === LEAD_LIMITS.perSession.bucket && claim.outcome === 'limited' ? 'seen' : 'limited'
  let saved = null
  try {
    saved = await deps.saveLead({ name: CHAT_LEAD_NAME, email, message: String(text).slice(0, 5000) })
  } catch { saved = null }
  if (!saved?.id) return 'save_failed'
  try {
    return await deps.forwardLead(saved.id, { email, phone, message: CHAT_LEAD_NOTE, page: chatLeadPage(page) }, ip)
  } catch {
    return 'failed'
  }
}

export function buildSystemPrompt({ settings = {}, businessInfo = [], faqs = [], fireable = [] }) {
  let systemPrompt = settings.chatbot_system_prompt || 'You are Haze, the friendly AI assistant for Haze Tech Solutions.'
  const personality = settings.chatbot_personality || 'professional'
  const tones = {
    professional: 'Be professional, knowledgeable, and concise.',
    friendly: 'Be warm, friendly, and conversational. Use casual language.',
    casual: 'Be super casual and fun. Use emojis occasionally.',
  }
  systemPrompt += `\n\nTone: ${tones[personality] || tones.professional}`

  if (Array.isArray(businessInfo) && businessInfo.length > 0) {
    systemPrompt += '\n\n=== BUSINESS INFORMATION ===\n'
    for (const info of businessInfo) {
      systemPrompt += `\n[${String(info.category || '').toUpperCase()}: ${info.title}]\n${info.content}\n`
    }
  }

  if (Array.isArray(faqs) && faqs.length > 0) {
    systemPrompt += '\n\n=== FREQUENTLY ASKED QUESTIONS ===\nUse these to answer visitor questions accurately:\n'
    for (const faq of faqs) {
      systemPrompt += `\nQ: ${faq.question}\nA: ${faq.answer}\n`
    }
  }

  if (fireable.length > 0) {
    systemPrompt += `\n\n=== AVAILABLE ACTIONS ===\nWhen a visitor clearly asks for one of these, call the ${ACTION_TOOL_NAME} tool with its name and also reply with a short confirmation. Never claim an action was started unless you called the tool.\n`
    for (const t of fireable) {
      systemPrompt += `\n- "${t.name}": Trigger phrases: ${(Array.isArray(t.trigger_phrases) ? t.trigger_phrases : []).join(', ')}. ${t.description || ''}\n`
    }
  }

  if (settings.chatbot_lead_capture !== 'false') {
    systemPrompt += '\n\nIMPORTANT: Gently guide visitors to share their name and email. When they do, acknowledge warmly and say the team will reach out within 24 hours.'
  }

  systemPrompt += '\n\nKeep responses SHORT (2-3 sentences max). Never use markdown formatting. Write conversationally.'
  return systemPrompt
}

/**
 * @param {object} args
 * @param {object} args.body  parsed request body ({ messages, sessionId })
 * @param {string} args.ip    caller IP
 * @param {object} args.deps
 *   checkLimits(limits[]) -> { outcome: 'ok'|'limited'|'error' }
 *   loadConfig() -> { settings, businessInfo, faqs, triggers }
 *   callOpenAi({ apiKey, model, messages, params, distinctId }) -> assistant message object | null
 *   fireWebhook(trigger, payload) -> Promise<void>
 *   logExchange(sessionId, lastUserContent, reply) -> void (best-effort)
 *   now() -> ISO string (optional)
 */
export async function handleChatPost({ body, ip, deps }) {
  const req = sanitizeChatRequest(body)
  if (!req.ok) return reply(req.status, req.json)
  const { messages, sessionId } = req

  const limits = [
    { ...CHAT_LIMITS.perIp10m, subject: ip },
    { ...CHAT_LIMITS.perIpDay, subject: ip },
  ]
  if (sessionId) limits.push({ ...CHAT_LIMITS.perSessionDay, subject: sessionId })
  limits.push({ ...CHAT_LIMITS.globalDay, subject: 'all' })
  const lim = await deps.checkLimits(limits)
  if (lim.outcome === 'limited') return reply(429, { error: 'rate_limited', reply: RATE_LIMITED_REPLY })
  if (lim.outcome !== 'ok') return reply(503, { error: 'unavailable', reply: UNAVAILABLE_REPLY })

  const { settings = {}, businessInfo = [], faqs = [], triggers = [] } = (await deps.loadConfig()) || {}

  // Lead capture (admin toggle on by default): before the paid call, so a
  // missing key or a model outage does not lose a visitor's details.
  if (settings.chatbot_lead_capture !== 'false') {
    try {
      await captureChatLead({ text: messages[messages.length - 1].content, sessionId, ip, page: body?.page, deps })
    } catch { /* best-effort; never blocks the reply */ }
  }

  const apiKey = settings.openai_api_key
  if (!apiKey) return reply(500, { error: 'OpenAI API key not configured. Go to Admin → Settings.' })

  const model = settings.chatbot_model || 'gpt-4o-mini'
  const maxTokens = Math.min(Math.max(parseInt(settings.chatbot_max_tokens) || 300, 16), 1000)
  // Actions are only offered inside a real conversation (a session id), so the
  // once-per-conversation rule has something to key on.
  const fireable = sessionId ? fireableTriggers(triggers) : []

  const params = { max_tokens: maxTokens, temperature: 0.7 }
  if (fireable.length > 0) {
    params.tools = [buildActionTool(fireable)]
    params.tool_choice = 'auto'
    params.parallel_tool_calls = false
  }

  let message = await deps.callOpenAi({
    apiKey,
    model,
    messages: [{ role: 'system', content: buildSystemPrompt({ settings, businessInfo, faqs, fireable }) }, ...messages],
    params,
    distinctId: sessionId || 'anonymous',
  })
  // A model that rejects tools (OpenAI answers with an error, which is not
  // billed) must not take the whole chatbot down: retry once without actions.
  if (!message && params.tools) {
    message = await deps.callOpenAi({
      apiKey,
      model,
      messages: [{ role: 'system', content: buildSystemPrompt({ settings, businessInfo, faqs, fireable: [] }) }, ...messages],
      params: { max_tokens: maxTokens, temperature: 0.7 },
      distinctId: sessionId || 'anonymous',
    })
    if (message) message = { content: message.content } // no actions on the fallback path
  }

  let text = stripTriggerTags(message?.content)
  const action = message ? parseActionCall(message, fireable) : null
  if (action) {
    const claim = await deps.checkLimits([
      { ...ACTION_LIMITS.perSession, subject: `${action.name}|${sessionId}` },
      { ...ACTION_LIMITS.perIp, subject: `${action.name}|${ip}` },
      { ...ACTION_LIMITS.global, subject: action.name },
    ])
    if (claim.outcome === 'ok') {
      try {
        await deps.fireWebhook(action, {
          trigger: action.name,
          sessionId,
          // Visitor-supplied transcript: context only, treat as untrusted.
          messages: messages.slice(-WEBHOOK_TRANSCRIPT_TURNS),
          timestamp: deps.now ? deps.now() : new Date().toISOString(),
        })
      } catch (e) {
        console.error(`[chat] trigger ${action.name} failed:`, e?.message || e)
      }
    }
    if (!text) text = ACTION_ACK
  }
  if (!text) text = 'Sorry, something went wrong.'

  if (sessionId) {
    try { deps.logExchange(sessionId, messages[messages.length - 1].content, text) } catch { /* best-effort */ }
  }
  return reply(200, { reply: text })
}
