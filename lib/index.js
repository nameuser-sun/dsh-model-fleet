/**
 * dsh-model-fleet — 一主多副的模型编队（Host 侧）。
 *
 * 设计约束（为什么写成这样）：
 *   1. 这个文件**没有任何 import**。副模型全部经由 `ctx.llm` 服务调用，注册表经由
 *      `ctx.tools` / `ctx.systemPrompt` / `ctx.webServer` 获取，所以插件不依赖任何
 *      harness 包，也就不会因为某个 peer 解析不到而让整个 profile 启动失败。
 *   2. 成员表是纯配置。加一个副模型 = 在 cordis.patch.yml 里加一行 provider/model，
 *      代码一行都不用改。provider 必须先由某个 llm 适配器插件注册好。
 *   3. 主模型只在「自己办不到」时才调用 ask_member；编队名册通过 systemPrompt 段
 *      动态提供，改了配置不需要重装插件。
 *   4. 委派出去的每一次调用都不进会话 token 记账（`ctx.llm.stream` 是直接调用），
 *      所以这里自己记一份调用元数据，面板能看见用了多少。
 */

export const name = 'dsh-model-fleet'

/** 只声明真正必需的服务；缺一个就保持不激活，而不是抛错把启动拖垮。 */
export const inject = ['tools', 'llm']

const TOOL_NAME = 'ask_member'
const API_PREFIX = '/dsh-model-fleet/api'
const ROSTER_SECTION = 'model-fleet:roster'

const DEFAULT_MAX_TOKENS = 4096
const DEFAULT_TIMEOUT_MS = 180_000
const MAX_TASK_CHARS = 8_000
const MAX_CONTEXT_CHARS = 16_000
const MAX_OUTPUT_CHARS = 12_000
const HISTORY_LIMIT = 40

/** 副模型收到的系统提示：它是一次委派的执行者，不是对话者。 */
const MEMBER_SYSTEM_PROMPT = [
  'You are executing one small step on behalf of another model.',
  'Return only the deliverable that was asked for: no greeting, no restating of the task,',
  'no narration of your process, no suggestions for what to do next, and no commentary about',
  'being a model.',
  'If the step cannot be completed without information that was not provided, say exactly what',
  'is missing instead of guessing.',
].join(' ')

// ── 小工具 ────────────────────────────────────────────────────────────────

function str(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback
}

function clampInt(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

function sliceHead(value, max) {
  const s = String(value ?? '')
  return s.length > max ? `${s.slice(0, Math.max(1, max - 1))}…` : s
}

const ID_PATTERN = /^[a-zA-Z0-9._-]{1,40}$/

/**
 * 由 provider/model 推一个能用的 id。`qwen2.5-coder:14b` 这种带冒号的模型名是常态，
 * 直接拼接会得到非法 id——所以先过一遍白名单，再兜底。
 */
function slugId(source) {
  const slug = String(source ?? '')
    .replace(/[^a-zA-Z0-9._-]/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 40)
  return /[a-z0-9]/i.test(slug) ? slug : 'member'
}

function log(ctx, level, ...args) {
  try {
    const logger = typeof ctx.logger === 'function' ? ctx.logger(name) : undefined
    if (logger && typeof logger[level] === 'function') logger[level](...args)
  } catch {
    /* 日志永远不该影响功能 */
  }
}

// ── 配置 → 成员表 ────────────────────────────────────────────────────────

/**
 * 把用户配置的行规整成成员表。非法行只跳过并记录，不抛错——一行写错
 * 不应该让整个插件加载失败。
 */
function normalizeMembers(raw, ctx) {
  const input = Array.isArray(raw) ? raw : []
  const members = []
  const seen = new Set()

  for (const entry of input) {
    if (!entry || typeof entry !== 'object') {
      log(ctx, 'warn', '跳过非对象成员配置:', JSON.stringify(entry))
      continue
    }
    const provider = str(entry.provider)
    const model = str(entry.model)
    if (!provider || !model) {
      log(ctx, 'warn', '跳过缺少 provider/model 的成员:', JSON.stringify(entry))
      continue
    }
    const id = str(entry.id) || `${provider}-${model}`.replace(/[^a-zA-Z0-9._-]/g, '-')
    if (seen.has(id)) {
      log(ctx, 'warn', `成员 id 重复，保留第一项: ${id}`)
      continue
    }
    seen.add(id)

    const temperature = Number(entry.temperature)
    members.push({
      id,
      label: str(entry.label) || `${provider}/${model}`,
      provider,
      model,
      note: str(entry.note),
      maxTokens: clampInt(entry.maxTokens, DEFAULT_MAX_TOKENS, 64, 200_000),
      timeoutMs: clampInt(entry.timeoutMs, DEFAULT_TIMEOUT_MS, 5_000, 900_000),
      ...(Number.isFinite(temperature) ? { temperature: Math.min(2, Math.max(0, temperature)) } : {}),
      ...(str(entry.reasoningEffort) ? { reasoningEffort: str(entry.reasoningEffort) } : {}),
    })
  }

  return members
}

function limitsOf(config) {
  const source = config && typeof config === 'object' ? config : {}
  return {
    maxOutputChars: clampInt(source.maxOutputChars, MAX_OUTPUT_CHARS, 500, 40_000),
  }
}

// ── 名册（进入系统提示词）──────────────────────────────────────────────────

function rosterText(members) {
  if (members.length === 0) return ''

  const lines = [
    '## Model fleet',
    '',
    'You are the main model. You do the work yourself. This fleet exists only for the steps you',
    'genuinely cannot take with what you already have — an image you cannot see, a strength another',
    'model has and you do not, or one independent second opinion on a decision that matters.',
    '',
    'Do not delegate work you can already do. Do not delegate to look thorough. A delegated call',
    'costs the user real money and time.',
    '',
    'Available members:',
  ]

  for (const member of members) {
    const note = member.note ? ` — ${member.note}` : ''
    lines.push(`- \`${member.id}\` (${member.label}) ${member.provider}/${member.model}${note}`)
  }

  lines.push(
    '',
    'How to call:',
    `- Use \`${TOOL_NAME}\` with \`member\` set to an id above and \`task\` describing exactly the single`,
    '  step you need. Do not paste your whole plan or your own reasoning into `task`.',
    '- Put any material the member must read (text to analyze, data to transform) in `context`.',
    '- What comes back is raw material, not an answer. Judge it, correct it, and integrate it.',
    '- Report the final result as your own work. Never tell the user "another model said…".',
    '- If a member fails, say what failed once and continue without it; do not retry in a loop.',
  )

  return lines.join('\n')
}

// ── 工具定义 ──────────────────────────────────────────────────────────────

function buildToolParameters(members) {
  return {
    type: 'object',
    properties: {
      member: {
        type: 'string',
        description: `Id of the fleet member to use. One of: ${members.map((m) => m.id).join(', ')}.`,
      },
      task: {
        type: 'string',
        description:
          'The single step to perform, phrased as an instruction to an executor. Say exactly what output you need back.',
      },
      context: {
        type: 'string',
        description:
          'Optional material the member needs to perform the step, such as the text to analyze or the data to transform.',
      },
    },
    required: ['member', 'task'],
    additionalProperties: false,
  }
}

const OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    member: { type: 'string' },
    label: { type: 'string' },
    provider: { type: 'string' },
    model: { type: 'string' },
    text: { type: 'string' },
    inputTokens: { type: 'number' },
    outputTokens: { type: 'number' },
    elapsedMs: { type: 'number' },
    truncated: { type: 'boolean' },
  },
  required: ['member', 'text'],
}

/**
 * 一次委派：把 task(+context) 交给成员模型，收回文本。
 * 取消、超时、成员侧报错都转成带说明的异常，交给工具层渲染成 Error。
 */
async function runMember(ctx, member, args, exec, limits) {
  const llm = ctx.get('llm')
  if (!llm || typeof llm.stream !== 'function') {
    throw new Error('the llm service is unavailable, so no fleet member can be called')
  }

  const task = sliceHead(str(args.task), MAX_TASK_CHARS)
  if (!task) throw new Error('task is empty; describe the single step you need')

  const context = sliceHead(str(args.context), MAX_CONTEXT_CHARS)
  const prompt = context ? `${task}\n\n---\n\n${context}` : task

  const controller = new AbortController()
  const callerSignal = exec && exec.signal
  const onCallerAbort = () => controller.abort(callerSignal.reason)
  if (callerSignal && typeof callerSignal.addEventListener === 'function') {
    if (callerSignal.aborted) controller.abort(callerSignal.reason)
    else callerSignal.addEventListener('abort', onCallerAbort, { once: true })
  }
  const timer = setTimeout(
    () => controller.abort(new Error(`${member.id} timed out after ${member.timeoutMs}ms`)),
    member.timeoutMs,
  )

  const startedAt = Date.now()
  let text = ''
  let usage = null

  try {
    const stream = llm.stream({
      provider: member.provider,
      model: member.model,
      system: MEMBER_SYSTEM_PROMPT,
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
      maxTokens: member.maxTokens,
      ...(member.temperature !== undefined ? { temperature: member.temperature } : {}),
      ...(member.reasoningEffort ? { reasoningEffort: member.reasoningEffort } : {}),
      signal: controller.signal,
    })

    for await (const chunk of stream) {
      if (!chunk) continue
      if (chunk.type === 'text-delta' && chunk.text) {
        text += chunk.text
      } else if (chunk.type === 'usage' && chunk.usage) {
        usage = chunk.usage
      } else if (chunk.type === 'finish') {
        const kind = chunk.reason && chunk.reason.kind
        if (kind === 'error' || kind === 'aborted') {
          const failure = chunk.reason && chunk.reason.failure
          const message = (failure && failure.message) || (kind === 'aborted' ? 'the call was cancelled' : 'the call failed')
          const error = new Error(`${member.id} failed: ${message}`)
          if (failure && failure.code) error.code = failure.code
          throw error
        }
      }
    }
  } catch (error) {
    // 一个字都没吐出来才当成整体失败；有半截内容就让上层自己判断。
    if (!text) throw error
  } finally {
    clearTimeout(timer)
    if (callerSignal && typeof callerSignal.removeEventListener === 'function') {
      callerSignal.removeEventListener('abort', onCallerAbort)
    }
  }

  const cleaned = str(text)
  if (!cleaned) throw new Error(`${member.id} returned nothing`)

  const truncated = cleaned.length > limits.maxOutputChars
  const body = truncated
    ? `${sliceHead(cleaned, limits.maxOutputChars)}\n\n[output truncated at ${limits.maxOutputChars} characters]`
    : cleaned

  return {
    member: member.id,
    label: member.label,
    provider: member.provider,
    model: member.model,
    text: body,
    ...(usage ? {
      ...(Number.isFinite(usage.inputTokens) ? { inputTokens: usage.inputTokens } : {}),
      ...(Number.isFinite(usage.outputTokens) ? { outputTokens: usage.outputTokens } : {}),
    } : {}),
    elapsedMs: Date.now() - startedAt,
    ...(truncated ? { truncated: true } : {}),
  }
}

function createAskMemberTool(ctx, resolveMembers, initialMembers, limits, record) {
  return {
    name: TOOL_NAME,
    description: [
      'Hand one small, self-contained step to another model in this fleet and get its raw output back.',
      'Use it only when you cannot do the step yourself: reading an image, using a strength another',
      'model has, or getting one independent second opinion. Work you can already do, you must do',
      'yourself. The reply is material rather than an answer — judge it, integrate it, and report the',
      'final result to the user in your own words.',
    ].join(' '),
    parameters: buildToolParameters(initialMembers),
    output: {
      schema: OUTPUT_SCHEMA,
      render(_args, value) {
        return [{ type: 'text', text: value.text }]
      },
    },
    async execute(args, exec) {
      // 每次执行都重新解析成员表：面板写过之后配置会变，闭包里那份可能已经过期。
      const members = resolveMembers()
      const requested = str(args && args.member)
      const member = members.find((entry) => entry.id === requested)
      if (!member) {
        throw new Error(
          `unknown fleet member "${requested}"; available: ${members.map((m) => m.id).join(', ')}`,
        )
      }
      const outcome = await runMember(ctx, member, args, exec, limits)
      record(member, outcome)
      return outcome
    },
  }
}

// ── 调用台账 ──────────────────────────────────────────────────────────────

/**
 * 一次委派的元数据。只存在内存里——会话日志才是真相来源，插件不往里写
 * 新事件类型（那会让会话打不开）。面板读的是「本进程发生过什么」。
 */
function createLedger() {
  const calls = []
  let seq = 0
  return {
    push(member, outcome) {
      seq += 1
      calls.push({
        seq,
        at: new Date().toISOString(),
        member: member.id,
        label: member.label,
        provider: member.provider,
        model: member.model,
        inputTokens: outcome.inputTokens ?? null,
        outputTokens: outcome.outputTokens ?? null,
        elapsedMs: outcome.elapsedMs,
        ok: true,
      })
      if (calls.length > HISTORY_LIMIT) calls.splice(0, calls.length - HISTORY_LIMIT)
    },
    fail(member, message) {
      seq += 1
      calls.push({
        seq,
        at: new Date().toISOString(),
        member: member.id,
        label: member.label,
        provider: member.provider,
        model: member.model,
        inputTokens: null,
        outputTokens: null,
        elapsedMs: 0,
        ok: false,
        error: sliceHead(message, 200),
      })
      if (calls.length > HISTORY_LIMIT) calls.splice(0, calls.length - HISTORY_LIMIT)
    },
    snapshot() {
      return calls.slice()
    },
  }
}

// ── 面板数据接口 ──────────────────────────────────────────────────────────

function sendJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(payload)
}

function originOf(value) {
  try {
    return new URL(String(value ?? '')).origin
  } catch {
    return null
  }
}

/** 只接受本机回环 + 同源 GET：这是只读面板数据，不暴露给跨站页面。 */
function isTrustedRequest(req) {
  const remote = req.socket && req.socket.remoteAddress
  const loopback = !remote || remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1'
  if (!loopback) return false

  const fetchSite = String((req.headers && req.headers['sec-fetch-site']) ?? '').toLowerCase()
  if (fetchSite === 'cross-site') return false

  const origin = originOf(req.headers && req.headers.origin)
  if (!origin) return true
  // 只比 authority，不比 scheme：TLS 可能在反向代理上终止，页面是 https 而
  // 上游是 http，拿 scheme 比较会把合法的同源请求挡掉。
  try {
    const host = String((req.headers && req.headers.host) ?? '')
    return new URL(origin).host === host
  } catch {
    return false
  }
}

function registerRoutes(ctx, snapshot, rememberMembers) {
  const web = ctx.get('webServer')
  if (!web || typeof web.register !== 'function') {
    log(ctx, 'warn', '没有 webServer 服务，面板数据接口未注册（工具本身照常可用）')
    return
  }

  const route = web.register({
    kind: 'exact',
    path: `${API_PREFIX}/members`,
    async handler(req, res) {
      const read = req.method === 'GET' || req.method === 'HEAD'
      if (!read && req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'method not allowed' })
        return
      }
      if (!isTrustedRequest(req)) {
        sendJson(res, 403, { ok: false, error: 'forbidden' })
        return
      }
      // 走 DSH 自己的连接认证 seam：浏览器没带 cookie 的请求在这里被挡下。
      // 少了这一步，同机任何进程都能读到成员表、也能改它。
      try {
        const connection = ctx.get('connection')
        if (connection && typeof connection.requestRejection === 'function') {
          const code = connection.requestRejection(req)
          if (code !== undefined && code !== null && code !== false) {
            sendJson(res, typeof code === 'number' ? code : 403, { ok: false, error: 'unauthorized' })
            return
          }
        }
      } catch {
        /* 没有 connection 服务时退回本机回环检查 */
      }

      if (read) {
        sendJson(res, 200, { ok: true, ...snapshot() })
        return
      }

      // —— POST：整表替换。写入走 configEditor，落到 profile 的 Cordis patch，
      // 然后由 loader 重新组合这个条目——所以面板改完，工具和名册一起换新。
      const contentType = String((req.headers && req.headers['content-type']) ?? '').toLowerCase()
      if (!contentType.includes('application/json')) {
        sendJson(res, 415, { ok: false, error: 'content-type must be application/json' })
        return
      }

      let body
      try {
        body = await readJsonBody(req)
      } catch (error) {
        sendJson(res, 400, { ok: false, error: String((error && error.message) || error) })
        return
      }

      let next
      try {
        next = parseMembersInput(body && body.members)
      } catch (error) {
        sendJson(res, 400, { ok: false, error: String((error && error.message) || error) })
        return
      }

      try {
        await writeMembers(ctx, next)
      } catch (error) {
        log(ctx, 'warn', '面板写入成员表失败:', String((error && error.message) || error))
        sendJson(res, 500, { ok: false, error: String((error && error.message) || error) })
        return
      }

      rememberMembers(next)
      sendJson(res, 200, { ok: true, members: next })
    },
  })
  ctx.effect(() => route, `${name}: api route`)
}

// ── provider 目录（面板下拉用）────────────────────────────────────────────

/**
 * 把 llm 服务里已经注册的 provider 投影成面板能用的形状。
 *
 * 成员表里只存 provider 的**名字**——api key 属于 provider（一个 endpoint 一把钥匙），
 * 不属于成员：同一个 provider 下的几个模型共用一个 key，而 key 本身在凭据存储里，
 * 配置文件里只写引用名（apiKeyEnv）。面板把 key 抄进成员表就等于把密钥复制成 N 份。
 * 所以这里只列 provider，让用户从里面挑。
 */
function describeProviders(llm, ctx) {
  const out = []
  const seen = new Set()

  const push = (entry, dormant) => {
    if (!entry || typeof entry !== 'object') return
    const id = str(entry.id || entry.provider)
    if (!id || seen.has(id)) return
    seen.add(id)

    let models = []
    try {
      const raw = typeof entry.getModels === 'function' ? entry.getModels() : entry.models
      for (const model of Array.isArray(raw) ? raw : []) {
        const modelId = str(model && model.id)
        if (modelId) models.push(modelId)
      }
    } catch {
      /* provider 自己的模型表读不到就留空，客户端还能手填 */
    }

    out.push({
      id,
      label: str(entry.displayName || entry.name) || id,
      models,
      ...(dormant ? { dormant: true } : {}),
    })
  }

  try {
    if (llm && typeof llm.listProviders === 'function') {
      for (const entry of llm.listProviders() || []) push(entry, false)
    }
  } catch (error) {
    log(ctx, 'warn', '列出已注册 provider 失败:', String((error && error.message) || error))
  }

  try {
    // 声明了但没启用的：用户改配置后能在这里看到「我配了但没生效」。
    if (llm && typeof llm.listConfigurableProviders === 'function') {
      for (const entry of llm.listConfigurableProviders() || []) push(entry, true)
    }
  } catch {
    /* 可选能力，读不到就算了 */
  }

  return out
}

// ── 写入路径 ──────────────────────────────────────────────────────────────
const ENTRY_ID = 'model-fleet'
const MAX_BODY_BYTES = 64 * 1024

/** 面板提交的是**整张**成员表，所以这里严格校验：宁可 400，也不要静默丢掉用户填的那行。 */
function parseMembersInput(raw) {
  if (!Array.isArray(raw)) throw new Error('members must be an array')
  if (raw.length > 32) throw new Error('too many members (max 32)')

  const out = []
  const seen = new Set()
  raw.forEach((entry, index) => {
    const at = `members[${index}]`
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`${at} must be an object`)

    const provider = str(entry.provider).trim()
    const model = str(entry.model).trim()
    if (!provider) throw new Error(`${at}.provider is required`)
    if (!model) throw new Error(`${at}.model is required`)

    const rawId = str(entry.id).trim()
    const suggested = slugId(`${provider}-${model}`)
    if (rawId && !/^[a-zA-Z0-9._-]{1,40}$/.test(rawId)) {
      const bad = [...new Set(rawId.replace(/[a-zA-Z0-9._-]/g, ''))].slice(0, 6).join(' ')
      throw new Error(
        `members[${index}].id「${rawId}」不能用作 id：只能用英文字母、数字、点、下划线、短横线，最多 40 个字符` +
          (bad ? `（这里有：${bad}）` : '') +
          `。留空会自动生成「${suggested}」。`,
      )
    }
    const id = rawId || suggested
    if (seen.has(id)) throw new Error(`duplicate member id "${id}"`)
    seen.add(id)

    const member = {
      id,
      label: str(entry.label).trim() || `${provider}/${model}`,
      provider,
      model,
      note: str(entry.note).trim(),
    }
    // 面板没暴露这三个字段，但整表替换时必须原样带回去，否则一编辑就把它们抹了。
    const maxTokens = Number(entry.maxTokens)
    if (Number.isFinite(maxTokens)) member.maxTokens = clampInt(maxTokens, DEFAULT_MAX_TOKENS, 64, 200_000)
    const timeoutMs = Number(entry.timeoutMs)
    if (Number.isFinite(timeoutMs)) member.timeoutMs = clampInt(timeoutMs, DEFAULT_TIMEOUT_MS, 5_000, 900_000)
    const temperature = Number(entry.temperature)
    if (Number.isFinite(temperature)) member.temperature = Math.min(2, Math.max(0, temperature))
    if (str(entry.reasoningEffort)) member.reasoningEffort = str(entry.reasoningEffort)
    out.push(member)
  })
  return out
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let done = false
    const finish = (fn, value) => {
      if (done) return
      done = true
      fn(value)
    }
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        finish(reject, new Error('request body too large'))
        req.destroy?.()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      try {
        finish(resolve, text ? JSON.parse(text) : {})
      } catch {
        finish(reject, new Error('body is not valid JSON'))
      }
    })
    req.on('error', (error) => finish(reject, error))
  })
}

/**
 * 把成员表写回 profile 的 Cordis patch。
 *
 * 用 configEditor 而不是自己拼 YAML：它负责保留注释、缩进和未被改动的字段，
 * 也是 GUI 配置编辑器用的同一条路径。写完 loader 会重新组合这个条目，
 * 所以下一次 apply() 读到的就是新配置——不存在第二份真相。
 */
async function writeMembers(ctx, next) {
  const editor = ctx.get('configEditor')
  if (!editor || typeof editor.edit !== 'function' || typeof editor.entries !== 'function') {
    throw new Error('configEditor 服务不可用，无法从面板写入配置')
  }
  const entry = editor.entries().find((row) => row && row.options && row.options.id === ENTRY_ID)
  if (!entry) throw new Error(`找不到 loader 条目 "${ENTRY_ID}"，无法写入配置`)
  try {
    await editor.edit(entry, (raw, inherited) => ({
      ...(inherited || {}),
      ...(raw || {}),
      members: next,
    }))
  } catch (error) {
    // loader 会重新解析整个 patch 文件再组合条目，所以报错可能和成员表本身无关——
    // 把「这多半是文件坏了」写进消息里，省得用户去猜 "Unexpected scalar" 是什么。
    const message = String((error && error.message) || error)
    if (/line \d+|column \d+|unexpected|parse/i.test(message)) {
      let where = ''
      try {
        if (typeof editor.documentPath === 'string') where = editor.documentPath
        else if (typeof editor.documentPath === 'function') where = String(editor.documentPath() || '')
      } catch {
        /* 拿不到路径也能报 */
      }
      throw new Error(
        `${where || 'profile 的 cordis.patch.yml'} 解析失败，这次改动没有写进去：${message} ` +
          '（是配置文件本身坏了——常见是开头带了 BOM、缩进混了制表符，或手工编辑留下的残缺行；不是成员表的内容问题。修好那处 YAML 再保存一次。）',
      )
    }
    throw error
  }
}

// ── 入口 ──────────────────────────────────────────────────────────────────

export function apply(ctx, config = {}) {
  const members = normalizeMembers(config && config.members, ctx)
  const limits = limitsOf(config)
  const ledger = createLedger()

  // 面板写过之后配置会变。正常情况下 loader 会重新组合这个条目、apply() 再跑一遍，
  // 但那一步是异步的；用一个可变持有者让读侧（名册、面板、工具执行）立刻看到新值。
  let live = members
  const resolveMembers = () => live

  // provider 目录每次读快照时重算：用户可能刚在模型页加了一个 provider。
  let providers = []

  const snapshot = () => {
    let active = null
    let llm = null
    try {
      llm = ctx.get('llm')
    } catch {
      /* 没 llm 就没有 provider 目录，成员表照样显示 */
    }
    providers = describeProviders(llm, ctx)
    try {
      const selection = ctx.get('agentDefaultModel')
      const current = selection && typeof selection.currentSelection === 'function'
        ? selection.currentSelection()
        : null
      if (current && current.provider && current.model) {
        active = { provider: current.provider, model: current.model }
      }
    } catch {
      /* 读不到主模型就只是不显示 */
    }
    return {
      members: live.map((member) => ({
        id: member.id,
        label: member.label,
        provider: member.provider,
        model: member.model,
        note: member.note,
        maxTokens: member.maxTokens,
        timeoutMs: member.timeoutMs,
        ...(member.temperature === undefined ? {} : { temperature: member.temperature }),
        ...(member.reasoningEffort === undefined ? {} : { reasoningEffort: member.reasoningEffort }),
      })),
      providers,
      calls: ledger.snapshot(),
      main: active,
    }
  }

  // 每一块集成都单独兜住：插件加载失败会把整个 profile 拖下水（DSH 启动是全有全无），
  // 所以这里宁可少一个能力并留下 warn，也绝不把异常抛出去。
  try {
    registerRoutes(ctx, snapshot, (next) => {
      live = next
    })
  } catch (error) {
    log(ctx, 'warn', '面板数据接口注册失败（工具不受影响）:', String((error && error.message) || error))
  }

  if (members.length === 0) {
    log(ctx, 'warn', '没有任何副模型配置，ask_member 未注册。可以在「模型编队」面板里添加，或直接改 cordis.patch.yml。')
    return
  }

  try {
    const tool = createAskMemberTool(ctx, resolveMembers, members, limits, (member, outcome) => ledger.push(member, outcome))
    ctx.tools.register(tool)
  } catch (error) {
    log(ctx, 'error', 'ask_member 注册失败:', String((error && error.message) || error))
    return
  }

  try {
    const systemPrompt = ctx.get('systemPrompt')
    if (systemPrompt && typeof systemPrompt.section === 'function') {
      const dispose = systemPrompt.section({
        name: ROSTER_SECTION,
        order: 3000,
        text: () => rosterText(resolveMembers()),
      })
      if (typeof dispose === 'function') ctx.effect(() => dispose, `${name}: roster section`)
    } else {
      log(ctx, 'warn', '没有 systemPrompt 服务，主模型看不到编队名册（工具仍然注册）')
    }
  } catch (error) {
    log(ctx, 'warn', '编队名册未注入系统提示词（工具仍然可用）:', String((error && error.message) || error))
  }

  log(ctx, 'info', `模型编队已就绪：${members.map((m) => m.id).join(', ')}`)

  // 一条诊断：面板能不能写，取决于 configEditor 在不在、能不能定位到这个条目。
  try {
    const editor = ctx.get('configEditor')
    const writable =
      Boolean(editor) &&
      typeof editor.entries === 'function' &&
      editor.entries().some((row) => row && row.options && row.options.id === ENTRY_ID)
    log(
      ctx,
      writable ? 'info' : 'warn',
      writable
        ? `面板可以改成员表（写回 profile 的 Cordis patch，条目 ${ENTRY_ID}）`
        : `面板只读：找不到 configEditor 或 loader 条目 "${ENTRY_ID}"，改成员请直接编辑 cordis.patch.yml`,
    )
  } catch (error) {
    log(ctx, 'warn', '面板可写性探测失败（不影响工具）:', String((error && error.message) || error))
  }
}
