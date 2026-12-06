/**
 * Network side of the LLM integration (main process). Kept free of Electron
 * imports so it can be unit tested against a local HTTP server.
 */
const {
  LLM_PROVIDERS,
  normalizeModelList,
  createSseParser,
  describeHttpError,
  describeNetworkError,
  joinUrl,
  getModelsUrl,
  reasoningRequestFields,
  parseOllamaThinking,
  parseLmStudioReasoning,
  extractUsageCost
} = require('../common/llm')

const APP_REFERER = 'https://github.com/hipete12/pdf_md_annotator'
const APP_TITLE = 'PDF Annotator'

class LlmError extends Error {
  constructor({ code, message }) {
    super(message)
    this.code = code
  }
}

function getProvider(providerId) {
  const provider = LLM_PROVIDERS[providerId]
  if (!provider) throw new LlmError({ code: 'config', message: `Unknown provider "${providerId}"` })
  return provider
}

function isLoopbackHost(hostname) {
  const host = String(hostname || '').toLowerCase()
  return host === 'localhost' || host === '::1' || host === '[::1]' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
}

/**
 * Validate a provider base URL before the main process sends requests (or
 * attaches a stored API key). Built-in cloud providers are locked to their
 * official HTTPS origins so a compromised renderer or untrusted file can never
 * redirect a stored key to an attacker host.
 * @param {string} providerId
 * @param {string} [candidateUrl]
 * @returns {string} normalized base URL
 */
function resolveSafeBaseUrl(providerId, candidateUrl) {
  const provider = getProvider(providerId)
  const raw = String(candidateUrl || '').trim() || provider.baseUrl
  if (!raw) throw new LlmError({ code: 'config', message: 'No base URL configured for this provider' })
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    throw new LlmError({ code: 'config', message: `Invalid base URL "${raw}"` })
  }
  if (parsed.username || parsed.password) {
    throw new LlmError({ code: 'config', message: 'Base URL must not contain embedded credentials' })
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new LlmError({ code: 'config', message: 'Base URL must use http:// or https://' })
  }

  if (provider.local) {
    if (!isLoopbackHost(parsed.hostname)) {
      throw new LlmError({ code: 'config', message: `${provider.label} base URL must point to localhost. Use the "Custom" provider for remote servers.` })
    }
  } else if (provider.id === 'custom') {
    if (parsed.protocol !== 'https:' && !isLoopbackHost(parsed.hostname)) {
      throw new LlmError({ code: 'config', message: 'Remote custom endpoints must use https://' })
    }
  } else {
    const officialOrigin = new URL(provider.baseUrl).origin
    if (parsed.protocol !== 'https:' || parsed.origin !== officialOrigin) {
      throw new LlmError({
        code: 'config',
        message: `${provider.label} requests are restricted to ${officialOrigin}. Use the "Custom" provider for other endpoints.`
      })
    }
  }
  return parsed.href.replace(/\/+$/, '')
}

const DEFAULT_USER_AGENT = 'PDF-Annotator'

function buildHeaders(provider, apiKey, { userAgent, sessionId } = {}) {
  const headers = {
    'Content-Type': 'application/json',
    // Identify the app rather than the HTTP library (OpenCode asks for this)
    'User-Agent': userAgent || DEFAULT_USER_AGENT
  }
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`
  if (provider.sessionHeader && sessionId) headers[provider.sessionHeader] = sessionId
  if (provider.id === 'openrouter') {
    headers['HTTP-Referer'] = APP_REFERER
    headers['X-Title'] = APP_TITLE
  }
  return headers
}

async function request(provider, baseUrl, url, options, { effort } = {}) {
  if (!baseUrl) throw new LlmError({ code: 'config', message: 'No base URL configured for this provider' })
  let response
  try {
    response = await fetch(url, options)
  } catch (err) {
    throw new LlmError(describeNetworkError(err, baseUrl, provider))
  }
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new LlmError(describeHttpError(response.status, text, provider.label, { effort }))
  }
  return response
}

// Apply local-server reasoning info ({ efforts, defaultEffort } or null)
function setLocalEfforts(model, reasoning) {
  if (!reasoning) return
  model.efforts = reasoning.efforts
  model.defaultEffort = reasoning.defaultEffort
  model.effortSource = 'provider'
}

// Local servers expose richer model info than their OpenAI-compatible
// /models endpoint; use it (best effort) to detect vision support and
// reasoning effort levels.
async function enrichLocalModels(provider, baseUrl, models, signal) {
  const origin = String(baseUrl).replace(/\/v1\/?$/, '')
  try {
    if (provider.id === 'ollama') {
      await Promise.all(models.map(async (model) => {
        const res = await fetch(`${origin}/api/show`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: model.id }),
          signal
        })
        if (!res.ok) return
        const info = await res.json()
        if (Array.isArray(info.capabilities)) {
          model.vision = info.capabilities.includes('vision')
          model.visionSource = 'provider'
        }
        // { values: [...levels or true/false], default } (newer Ollama)
        setLocalEfforts(model, parseOllamaThinking(info.thinking))
      }))
    } else if (provider.id === 'lmstudio') {
      const res = await fetch(`${origin}/api/v0/models`, { signal }).catch(() => null)
      if (res?.ok) {
        const info = await res.json()
        const byId = new Map((info.data || []).map(m => [m.id, m]))
        for (const model of models) {
          const entry = byId.get(model.id)
          if (entry?.type) {
            model.vision = entry.type === 'vlm'
            model.visionSource = 'provider'
          }
          if (entry?.max_context_length) model.contextLength = entry.max_context_length
        }
      }
      // Reasoning options are only in the v1 REST API (LM Studio 0.4.8+)
      const v1 = await fetch(`${origin}/api/v1/models`, { signal }).catch(() => null)
      if (v1?.ok) {
        const list = (await v1.json())?.models || []
        for (const model of models) {
          const entry = list.find(m => m.key === model.id ||
            (m.loaded_instances || []).some(instance => instance.id === model.id))
          setLocalEfforts(model, parseLmStudioReasoning(entry?.capabilities?.reasoning))
        }
      }
    }
  } catch {
    // Older server versions: keep the name-based guess
  }
}

/**
 * List chat models for a provider.
 * @returns {Promise<Array>} normalized models (see normalizeModelList)
 */
async function listModels({ providerId, baseUrl, apiKey, userAgent, timeoutMs = 15000 }) {
  const provider = getProvider(providerId)
  if (provider.requiresKey && !provider.publicModels && !apiKey) {
    throw new LlmError({ code: 'auth', message: `Add your ${provider.label} API key first` })
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await request(provider, baseUrl, getModelsUrl(provider, baseUrl), {
      headers: buildHeaders(provider, apiKey, { userAgent }),
      signal: controller.signal
    })
    const models = normalizeModelList(await response.json())
    if (provider.local) await enrichLocalModels(provider, baseUrl, models, controller.signal)
    return models
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new LlmError({ code: 'timeout', message: `Timed out contacting ${baseUrl}` })
    }
    throw err
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Stream a chat completion.
 * @param {object} params
 * @param {string} params.providerId
 * @param {string} params.baseUrl
 * @param {string} [params.apiKey]
 * @param {string} params.model
 * @param {Array} params.messages - OpenAI-format messages
 * @param {number} [params.temperature]
 * @param {string} [params.sessionId] - stable id of the conversation (sent when the provider needs it)
 * @param {string} [params.userAgent]
 * @param {Array} [params.tools] - OpenAI-format tool definitions
 * @param {string} [params.toolChoice] - e.g. 'none' to forbid tool calls
 * @param {string} [params.reasoningEffort] - thinking effort (e.g. 'high', 'max'); omitted = model default
 * @param {AbortSignal} [params.signal]
 * @param {(event: object) => void} params.onEvent - receives parser events
 * @returns {Promise<{ content: string, reasoning: string, model: string|null, usage: object|null, finishReason: string|null, toolCalls: Array<{id: string, name: string, arguments: string}> }>}
 */
async function streamChat({ providerId, baseUrl, apiKey, model, messages, temperature, sessionId, userAgent, tools, toolChoice, reasoningEffort, signal, onEvent }) {
  const provider = getProvider(providerId)
  if (provider.requiresKey && !apiKey) {
    throw new LlmError({ code: 'auth', message: `Add your ${provider.label} API key in Settings` })
  }
  if (!model) throw new LlmError({ code: 'config', message: 'Choose a model in Settings first' })
  if (provider.sessionHeader && !sessionId) {
    throw new LlmError({ code: 'config', message: `${provider.label} requires a session id` })
  }

  const body = { model, messages, stream: true }
  if (typeof temperature === 'number') body.temperature = temperature
  // Ask OpenRouter to include usage and cost accounting in the final SSE chunk
  if (provider.id === 'openrouter') body.usage = { include: true }
  if (Array.isArray(tools) && tools.length) {
    body.tools = tools
    if (toolChoice) body.tool_choice = toolChoice
  }
  Object.assign(body, reasoningRequestFields(provider.id, reasoningEffort))

  const response = await request(provider, baseUrl, joinUrl(baseUrl, 'chat/completions'), {
    method: 'POST',
    headers: buildHeaders(provider, apiKey, { userAgent, sessionId }),
    body: JSON.stringify(body),
    signal
  }, { effort: reasoningEffort })

  const result = { content: '', reasoning: '', model: null, usage: null, cost: null, finishReason: null, toolCalls: [] }
  let topLevelCost = null
  const callsByIndex = new Map()
  let streamError = null
  const parser = createSseParser((event) => {
    if (event.type === 'delta') {
      result.content += event.content
      result.reasoning += event.reasoning
    } else if (event.type === 'meta') {
      result.model = event.model || result.model
      result.usage = event.usage || result.usage
      result.finishReason = event.finishReason || result.finishReason
      if (typeof event.cost === 'number') topLevelCost = event.cost
    } else if (event.type === 'tool_call') {
      let call = callsByIndex.get(event.index)
      if (!call) {
        call = { id: '', name: '', arguments: '' }
        callsByIndex.set(event.index, call)
      }
      if (event.id) call.id = event.id
      // The name arrives whole in the first piece (some servers repeat it)
      if (event.name && !call.name) call.name = event.name
      call.arguments += event.arguments
    } else if (event.type === 'error') {
      streamError = event.message
    }
    onEvent?.(event)
  })

  const decoder = new TextDecoder()
  try {
    for await (const chunk of response.body) {
      parser.feed(decoder.decode(chunk, { stream: true }))
    }
    parser.feed(decoder.decode())
    parser.end()
  } catch (err) {
    throw new LlmError(describeNetworkError(err, baseUrl, provider))
  }

  if (streamError) throw new LlmError({ code: 'stream', message: streamError })
  result.cost = extractUsageCost(result.usage, { topLevelCost })
  result.toolCalls = [...callsByIndex.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([index, call]) => ({ ...call, id: call.id || `call_${index}` }))
    .filter(call => call.name)
  return result
}

module.exports = { listModels, streamChat, resolveSafeBaseUrl, LlmError }
