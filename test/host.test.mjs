/**
 * 本地冒烟测试：用假的 ctx 跑 lib/index.js 的 apply()。
 * 验证点：配置规整、工具 schema 落在 harness 支持的子集里、委派循环、
 *         名册文本、面板路由、空成员时不注册工具。
 */
import { apply, inject, name } from '../lib/index.js'

let failures = 0
function check(label, ok, detail = '') {
  if (ok) {
    console.log(`  ok   ${label}`)
  } else {
    failures += 1
    console.log(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`)
  }
}

// —— harness 支持的 JSON Schema 子集（照 dsh-tools 的 checkSchemaNode 规则）——
const CONSTRAINT_KEYWORDS = new Set([
  'type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const',
  'description', 'title', 'default', 'examples', 'deprecated', 'readOnly', 'writeOnly', '$comment',
])
const SCHEMA_TYPES = ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']

function validateSchema(node, path, out) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    out.push(`${path} must be a schema object`)
    return
  }
  for (const key of Object.keys(node)) {
    if (!CONSTRAINT_KEYWORDS.has(key)) out.push(`${path}.${key} is not a supported keyword`)
  }
  const hasType = Object.hasOwn(node, 'type')
  const hasOneOf = Object.hasOwn(node, 'oneOf')
  if (hasType && hasOneOf) out.push(`${path} cannot declare both type and oneOf`)
  if (!hasType && !hasOneOf) {
    for (const key of ['properties', 'required', 'additionalProperties', 'items', 'enum', 'const']) {
      if (Object.hasOwn(node, key)) out.push(`${path}.${key} requires type or oneOf`)
    }
    return
  }
  if (hasOneOf) return
  if (!SCHEMA_TYPES.includes(node.type)) out.push(`${path}.type invalid`)
  if (Object.hasOwn(node, 'required')) {
    const declared = node.properties && typeof node.properties === 'object' ? node.properties : {}
    for (const key of node.required) {
      if (!Object.hasOwn(declared, key)) out.push(`${path}.required names "${key}" which is not in properties`)
    }
  }
  if (Object.hasOwn(node, 'additionalProperties') && typeof node.additionalProperties !== 'boolean') {
    out.push(`${path}.additionalProperties must be a boolean`)
  }
  if (node.properties && typeof node.properties === 'object') {
    for (const [key, child] of Object.entries(node.properties)) validateSchema(child, `${path}.properties.${key}`, out)
  }
}

// —— 假 ctx ——
function makeCtx({ members, defaultModel = { provider: 'tokenrs', model: 'deepseek-v4.1-flash' }, reply } = {}) {
  const state = { tools: [], sections: [], routes: [], logs: [], effects: [], streams: [], disposed: 0 }
  const ctx = {
    logger: () => ({
      info: (...a) => state.logs.push(['info', ...a]),
      warn: (...a) => state.logs.push(['warn', ...a]),
      error: (...a) => state.logs.push(['error', ...a]),
    }),
    effect(fn, label) {
      const dispose = fn()
      state.effects.push({ label, dispose })
      return () => {
        state.disposed += 1
        if (typeof dispose === 'function') dispose()
      }
    },
    get(service) {
      if (service === 'tools') {
        return {
          register(definition) {
            state.tools.push(definition)
            return () => {
              state.disposed += 1
            }
          },
        }
      }
      if (service === 'systemPrompt') {
        return {
          section(options) {
            state.sections.push(options)
            return () => {
              state.disposed += 1
            }
          },
        }
      }
      if (service === 'webServer') {
        return {
          register(route) {
            state.routes.push(route)
            return () => {
              state.disposed += 1
            }
          },
        }
      }
      if (service === 'agentDefaultModel') {
        return { currentSelection: () => defaultModel }
      }
      if (service === 'llm') {
        return {
          stream(options) {
            state.streams.push(options)
            const chunks = reply ?? [
              { type: 'text-delta', text: 'hello ' },
              { type: 'text-delta', text: 'from glm' },
              { type: 'usage', usage: { inputTokens: 12, outputTokens: 4 } },
              { type: 'finish', reason: { kind: 'stop' } },
            ]
            return {
              async *[Symbol.asyncIterator]() {
                for (const chunk of chunks) yield chunk
              },
            }
          },
        }
      }
      return undefined
    },
  }
  // Cordis 把 inject 声明的服务也挂成 ctx 上的访问器，这里补上同样的形状。
  for (const service of ['tools', 'llm', 'systemPrompt', 'webServer', 'agentDefaultModel']) {
    Object.defineProperty(ctx, service, {
      enumerable: true,
      get: () => ctx.get(service),
    })
  }
  return { ctx, state }
}

function fakeRes() {
  const res = { statusCode: 0, headers: {}, body: '' }
  res.setHeader = (k, v) => {
    res.headers[k.toLowerCase()] = v
  }
  res.end = (payload) => {
    res.body = payload
  }
  return res
}

// ── 1. 正常配置 ──────────────────────────────────────────────────────────
console.log('\n[1] 正常配置')
{
  const { ctx, state } = makeCtx()
  apply(ctx, {
    members: [
      { id: 'glm', label: 'GLM 视觉副手', provider: 'zhipu', model: 'glm-5.3-flash', note: '看图' },
      { provider: 'ollama', model: 'qwen2.5-coder:14b' },
      { id: 'broken', provider: 'x' },
      'nonsense',
    ],
  })

  check('只在 members 有内容时注册工具', state.tools.length === 1, `got ${state.tools.length}`)
  check('注册了名册段', state.sections.length === 1, `got ${state.sections.length}`)
  check('注册了面板路由', state.routes.length === 1, `got ${state.routes.length}`)
  check('非法行被跳过并 warn', state.logs.some(([lvl, msg]) => lvl === 'warn' && String(msg).includes('provider/model')))

  const tool = state.tools[0]
  check('工具名是 ask_member', tool.name === 'ask_member', tool.name)

  const problems = []
  validateSchema(tool.parameters, 'parameters', problems)
  validateSchema(tool.output.schema, 'output.schema', problems)
  check('参数与输出 schema 落在支持子集内', problems.length === 0, problems.join('; '))

  check('member 参数列出可用 id', String(tool.parameters.properties.member.description).includes('glm'))
  check('required 只含 member/task', JSON.stringify(tool.parameters.required) === '["member","task"]')
  check('第二项自动生成 id', String(tool.parameters.properties.member.description).includes('ollama-qwen2'))

  const roster = state.sections[0].text()
  check('名册含成员行', roster.includes('`glm`') && roster.includes('zhipu/glm-5.3-flash'))
  check('名册含「别委派你能做的」', roster.includes('Do not delegate work you can already do'))
  check('名册要求主模型自己汇报', roster.includes('Never tell the user'))

  // 路由
  const res = fakeRes()
  state.routes[0].handler(
    { method: 'GET', headers: { host: '127.0.0.1:50511' }, socket: { remoteAddress: '127.0.0.1' } },
    res,
  )
  const payload = JSON.parse(res.body)
  check('面板路由返回 ok', payload.ok === true)
  check('面板路由带成员表', Array.isArray(payload.members) && payload.members.length === 2, `got ${payload.members?.length}`)
  check('面板路由带主模型', payload.main?.model === 'deepseek-v4.1-flash')

  const res2 = fakeRes()
  state.routes[0].handler({ method: 'POST', headers: {}, socket: { remoteAddress: '127.0.0.1' } }, res2)
  check('非 GET 被拒绝', res2.statusCode === 405, String(res2.statusCode))

  const res3 = fakeRes()
  state.routes[0].handler(
    { method: 'GET', headers: { host: '127.0.0.1:50511', origin: 'https://evil.example' }, socket: { remoteAddress: '127.0.0.1' } },
    res3,
  )
  check('跨源请求被拒绝', res3.statusCode === 403, String(res3.statusCode))
}

// ── 2. 委派一次 ──────────────────────────────────────────────────────────
console.log('\n[2] 委派一次')
{
  const { ctx, state } = makeCtx()
  apply(ctx, { members: [{ id: 'glm', label: 'GLM', provider: 'zhipu', model: 'glm-5.3-flash' }] })
  const tool = state.tools[0]

  const value = await tool.execute({ member: 'glm', task: '把这句话翻译成英文', context: '你好' }, { signal: new AbortController().signal })
  check('返回成员 id', value.member === 'glm')
  check('拼出文本', value.text === 'hello from glm', JSON.stringify(value.text))
  check('带上用量', value.inputTokens === 12 && value.outputTokens === 4)
  check('带上 provider/model', value.provider === 'zhipu' && value.model === 'glm-5.3-flash')
  check('记录耗时', typeof value.elapsedMs === 'number' && value.elapsedMs >= 0)

  const sent = state.streams[0]
  check('调用的是成员的 provider/model', sent.provider === 'zhipu' && sent.model === 'glm-5.3-flash')
  check('带上了执行者系统提示', String(sent.system).includes('executing one small step'))
  check('task 与 context 拼成一条 user 消息', sent.messages[0].content[0].text.includes('把这句话翻译成英文') && sent.messages[0].content[0].text.includes('你好'))
  check('输出有 render', typeof tool.output.render === 'function')
  const rendered = tool.output.render({}, value)
  check('render 返回 text block', Array.isArray(rendered) && rendered[0].type === 'text' && rendered[0].text === value.text)

  // 台账
  const res = fakeRes()
  state.routes[0].handler({ method: 'GET', headers: { host: '127.0.0.1:50511' }, socket: { remoteAddress: '127.0.0.1' } }, res)
  const payload = JSON.parse(res.body)
  check('台账记录了一次成功调用', payload.calls.length === 1 && payload.calls[0].ok === true)
  check('台账带上 token 数', payload.calls[0].inputTokens === 12)
}

// ── 3. 错误路径 ──────────────────────────────────────────────────────────
console.log('\n[3] 错误路径')
{
  const { ctx, state } = makeCtx()
  apply(ctx, { members: [{ id: 'glm', provider: 'zhipu', model: 'glm-5.3-flash' }] })
  const tool = state.tools[0]
  const signal = new AbortController().signal

  try {
    await tool.execute({ member: 'nope', task: 'x' }, { signal })
    check('未知成员应抛错', false)
  } catch (error) {
    check('未知成员提示可用 id', String(error.message).includes('glm'))
  }

  try {
    await tool.execute({ member: 'glm', task: '   ' }, { signal })
    check('空 task 应抛错', false)
  } catch (error) {
    check('空 task 报错清楚', String(error.message).includes('task is empty'))
  }
}

{
  // 成员侧报错
  const { ctx, state } = makeCtx({
    reply: [{ type: 'finish', reason: { kind: 'error', failure: { message: 'upstream 429', code: 'rate_limited' } } }],
  })
  apply(ctx, { members: [{ id: 'glm', provider: 'zhipu', model: 'glm-5.3-flash' }] })
  try {
    await state.tools[0].execute({ member: 'glm', task: 'x' }, { signal: new AbortController().signal })
    check('成员报错应抛错', false)
  } catch (error) {
    check('成员报错带成员 id 与原因', String(error.message).includes('glm') && String(error.message).includes('upstream 429'))
    check('错误码被透传', error.code === 'rate_limited')
  }
}

{
  // 空输出
  const { ctx, state } = makeCtx({ reply: [{ type: 'finish', reason: { kind: 'stop' } }] })
  apply(ctx, { members: [{ id: 'glm', provider: 'zhipu', model: 'glm-5.3-flash' }] })
  try {
    await state.tools[0].execute({ member: 'glm', task: 'x' }, { signal: new AbortController().signal })
    check('空输出应抛错', false)
  } catch (error) {
    check('空输出报错清楚', String(error.message).includes('returned nothing'))
  }
}

// ── 4. 空成员 ────────────────────────────────────────────────────────────
console.log('\n[4] 没有任何成员')
{
  const { ctx, state } = makeCtx()
  apply(ctx, { members: [] })
  check('不注册工具', state.tools.length === 0)
  check('不注册名册段', state.sections.length === 0)
  check('仍然注册面板路由', state.routes.length === 1)
  check('日志说明了原因', state.logs.some(([lvl, msg]) => lvl === 'warn' && String(msg).includes('ask_member')))

  const res = fakeRes()
  state.routes[0].handler({ method: 'GET', headers: { host: 'h' }, socket: { remoteAddress: '127.0.0.1' } }, res)
  check('面板显示空成员表', JSON.parse(res.body).members.length === 0)
}

// ── 5. 缺服务 ────────────────────────────────────────────────────────────
console.log('\n[5] 缺 webServer / systemPrompt')
{
  const { ctx, state } = makeCtx()
  const originalGet = ctx.get
  ctx.get = (service) => (service === 'webServer' || service === 'systemPrompt' ? undefined : originalGet(service))
  apply(ctx, { members: [{ id: 'glm', provider: 'zhipu', model: 'glm-5.3-flash' }] })
  check('工具照样注册', state.tools.length === 1)
  check('缺服务只 warn 不抛错', state.logs.filter(([l]) => l === 'warn').length >= 2)
}

// ── 6. 集成抛错时不能把宿主拖下水 ────────────────────────────────────────
console.log('\n[6] 集成抛错不向上传播')
{
  const { ctx, state } = makeCtx()
  const originalGet = ctx.get
  ctx.get = (service) => {
    if (service === 'webServer') {
      return {
        register() {
          throw new Error('duplicate route')
        },
      }
    }
    if (service === 'systemPrompt') {
      return {
        section() {
          throw new Error('assembly busy')
        },
      }
    }
    return originalGet(service)
  }
  let threw = null
  try {
    apply(ctx, { members: [{ id: 'glm', provider: 'zhipu', model: 'glm-5.3-flash' }] })
  } catch (error) {
    threw = error
  }
  check('apply 不抛错', threw === null, threw && threw.message)
  check('工具仍然注册成功', state.tools.length === 1)
  check('留下了 warn 说明', state.logs.filter(([l]) => l === 'warn').length >= 2)
}

console.log(`\n元数据：name=${name} inject=${JSON.stringify(inject)}`)
console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项失败`)
process.exitCode = failures === 0 ? 0 : 1
