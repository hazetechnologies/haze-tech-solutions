import { createClient } from '@supabase/supabase-js'
import { trackedOpenAi } from './_lib/tracked-openai.js'
import { clientIp, checkRateLimits } from './_lib/rate-limit.js'
import { handleChatPost } from './_lib/chat-core.js'
import { forwardChatLead, isInternalEmail } from './_lib/hazeceo.js'
import { sourceFromRequest } from './_lib/lead-details.js'

export default async function handler(req, res) {
  // GET — public, display-safe chatbot config for the widget (greeting, avatar,
  // idle follow-up). No secrets; safe for anonymous visitors.
  if (req.method === 'GET') {
    const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY
    const settings = {}
    if (key) {
      try {
        const r = await fetch(`${url}/rest/v1/admin_settings?select=key,value&key=in.(chatbot_greeting,chatbot_avatar_url,chatbot_followup_enabled,chatbot_followup_delay,chatbot_followup_message)`, {
          headers: { apikey: key, Authorization: `Bearer ${key}` },
        })
        const d = await r.json()
        if (Array.isArray(d)) for (const s of d) settings[s.key] = s.value
      } catch { /* fall back to widget defaults */ }
    }
    return res.status(200).json({
      greeting: settings.chatbot_greeting || '',
      avatarUrl: settings.chatbot_avatar_url || '',
      followupEnabled: settings.chatbot_followup_enabled === 'true',
      followupDelaySec: Math.max(5, parseInt(settings.chatbot_followup_delay) || 30),
      followupMessage: settings.chatbot_followup_message || '',
    })
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY

  if (!supabaseKey) {
    return res.status(500).json({ error: 'Service key not configured' })
  }

  // Limits, message caps and the "actions only from a validated tool call"
  // rule live in api/_lib/chat-core.js (Deno-tested). This wires them up.
  const headers = {
    'apikey': supabaseKey,
    'Authorization': `Bearer ${supabaseKey}`,
  }
  const sb = createClient(supabaseUrl, supabaseKey)

  const deps = {
    checkLimits: (limits) => checkRateLimits(sb, limits),
    loadConfig: async () => {
      const settings = {}
      let businessInfo = [], faqs = [], triggers = []
      try {
        const [settingsRes, bizRes, faqRes, trigRes] = await Promise.all([
          fetch(`${supabaseUrl}/rest/v1/admin_settings?select=key,value`, { headers }),
          fetch(`${supabaseUrl}/rest/v1/business_info?select=*&active=eq.true&order=display_order`, { headers }),
          fetch(`${supabaseUrl}/rest/v1/chatbot_faqs?select=*&active=eq.true`, { headers }),
          fetch(`${supabaseUrl}/rest/v1/automation_triggers?select=*&active=eq.true&trigger_source=eq.chatbot`, { headers }),
        ])
        const settingsData = await settingsRes.json()
        if (Array.isArray(settingsData)) {
          for (const s of settingsData) settings[s.key] = s.value
        }
        const asArray = (v) => (Array.isArray(v) ? v : [])
        businessInfo = asArray(await bizRes.json())
        faqs = asArray(await faqRes.json())
        triggers = asArray(await trigRes.json())
      } catch (e) {
        console.error('Failed to fetch config:', e.message)
      }
      if (!settings.openai_api_key && process.env.OPENAI_API_KEY) settings.openai_api_key = process.env.OPENAI_API_KEY
      return { settings, businessInfo, faqs, triggers }
    },
    callOpenAi: async ({ apiKey, model, messages, params, distinctId }) => {
      const { data } = await trackedOpenAi({
        apiKey, model, messages, params, distinctId,
        eventProperties: { surface: 'chatbot' },
      })
      if (data?.error) console.error('Chat OpenAI error:', data.error.message || data.error)
      return data?.choices?.[0]?.message || null
    },
    // Only reached for an allowlisted trigger chosen by a validated tool call
    // that won its once-per-conversation / per-IP / site-wide claim.
    fireWebhook: async (trigger, payload) => {
      const r = await fetch(trigger.webhook_url, {
        method: trigger.webhook_method || 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(trigger.webhook_headers || {}),
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5000),
      })
      if (!r.ok) console.error(`Trigger ${trigger.name} answered ${r.status}`)
    },
    // Chat lead (api/_lib/chat-core.js captureChatLead decides when). Stored
    // with auto_replied_at set so the email auto-responder cron never emails an
    // address someone merely typed into a public chat.
    saveLead: async ({ name, email, message }) => {
      const { data, error } = await sb.from('leads')
        .insert({ name, email, message, source: 'chatbot', auto_replied_at: new Date().toISOString() })
        .select('id').single()
        .abortSignal(AbortSignal.timeout(3000)) // never hold the visitor's reply on a stuck insert
      if (error) {
        console.error('chat lead insert failed:', error.code || 'unknown')
        return null
      }
      return data
    },
    forwardLead: (leadId, fields, ip) => forwardChatLead(leadId, {
      ...fields,
      source: sourceFromRequest(req),
      request: { form: 'chat', summary: 'Left their email in the website chat' },
    }, ip),
    isInternalEmail,
    // Conversations analytics (best-effort): stateless chat, so persist only the
    // newest user turn + this reply. Never blocks the response.
    logExchange: (sessionId, lastUser, reply) => {
      const rows = []
      if (lastUser) rows.push({ session_id: sessionId, channel: 'web', role: 'user', content: String(lastUser).slice(0, 4000) })
      rows.push({ session_id: sessionId, channel: 'web', role: 'assistant', content: String(reply).slice(0, 4000) })
      fetch(`${supabaseUrl}/rest/v1/chat_messages`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
        body: JSON.stringify(rows),
      }).catch((e) => console.error('chat log failed:', e.message))
    },
  }

  try {
    const out = await handleChatPost({ body: req.body, ip: clientIp(req), deps })
    return res.status(out.status).json(out.json)
  } catch (err) {
    console.error('Chat error:', err)
    return res.status(500).json({ error: 'chat_failed', reply: "Sorry, I'm having trouble right now. Please try our contact form!" })
  }
}
