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

function createAskMemberTool(ctx, members, limits, record) {
  return {
    name: TOOL_NAME,
    description: [
      'Hand one small, self-contained step to another model in this fleet and get its raw output back.',
      'Use it only when you cannot do the step yourself: reading an image, using a strength another',
      'model has, or getting one independent second opinion. Work you can already do, you must do',
      'yourself. The reply is material rather than an answer — judge it, integrate it, and report the',
      'final result to the user in your own words.',
    ].join(' '),
    parameters: buildToolParameters(members),
    output: {
      schema: OUTPUT_SCHEMA,
      render(_args, value) {
        return [{ type: 'text', text: value.text }]
      },
    },
    async execute(args, exec) {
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

function registerRoutes(ctx, snapshot) {
  const web = ctx.get('webServer')
  if (!web || typeof web.register !== 'function') {
    log(ctx, 'warn', '没有 webServer 服务，面板数据接口未注册（工具本身照常可用）')
    return
  }
  const dispose = web.register({
    kind: 'exact',
    path: `${API_PREFIX}/members`,
    handler(req, res) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(res, 405, { ok: false, error: 'method not allowed' })
        return
      }
      if (!isTrustedRequest(req)) {
        sendJson(res, 403, { ok: false, error: 'forbidden' })
        return
      }
      // 走 DSH 自己的连接认证 seam：浏览器没带 cookie 的请求在这里被挡下。
      // 少了这一步，同机任何进程都能读到成员表。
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
      sendJson(res, 200, { ok: true, ...snapshot() })
    },
  })
  ctx.effect(() => dispose, `${name}: api route`)
}

// ── 入口 ──────────────────────────────────────────────────────────────────

export function apply(ctx, config = {}) {
  const members = normalizeMembers(config && config.members, ctx)
  const limits = limitsOf(config)
  const ledger = createLedger()

  const snapshot = () => {
    let active = null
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
      members: members.map((member) => ({
        id: member.id,
        label: member.label,
        provider: member.provider,
        model: member.model,
        note: member.note,
        maxTokens: member.maxTokens,
      })),
      calls: ledger.snapshot(),
      main: active,
    }
  }

  // 每一块集成都单独兜住：插件加载失败会把整个 profile 拖下水（DSH 启动是全有全无），
  // 所以这里宁可少一个能力并留下 warn，也绝不把异常抛出去。
  try {
    registerRoutes(ctx, snapshot)
  } catch (error) {
    log(ctx, 'warn', '面板数据接口注册失败（工具不受影响）:', String((error && error.message) || error))
  }

  if (members.length === 0) {
    log(ctx, 'warn', '没有任何副模型配置，ask_member 未注册。在 cordis.patch.yml 的 config.members 里加一项 provider/model。')
    return
  }

  try {
    const tool = createAskMemberTool(ctx, members, limits, (member, outcome) => ledger.push(member, outcome))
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
        text: () => rosterText(members),
      })
      if (typeof dispose === 'function') ctx.effect(() => dispose, `${name}: roster section`)
    } else {
      log(ctx, 'warn', '没有 systemPrompt 服务，主模型看不到编队名册（工具仍然注册）')
    }
  } catch (error) {
    log(ctx, 'warn', '编队名册未注入系统提示词（工具仍然可用）:', String((error && error.message) || error))
  }

  log(ctx, 'info', `模型编队已就绪：${members.map((m) => m.id).join(', ')}`)
}
