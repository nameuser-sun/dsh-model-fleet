/**
 * 本地冒烟测试：用假的 ctx 跑 lib/index.js 的 apply()。
 * 验证点：配置规整、工具 schema 落在 harness 支持的子集里、委派循环、
 *         名册文本、面板路由、空成员时不注册工具。
 */
import { EventEmitter } from 'node:events'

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
function makeCtx({ members, defaultModel = { provider: 'tokenrs', model: 'deepseek-v4.1-flash' }, reply, withEditor = true } = {}) {
  const state = { tools: [], sections: [], routes: [], logs: [], effects: [], streams: [], written: [], disposed: 0 }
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
      if (service === 'configEditor') {
        if (!withEditor) return undefined
        return {
          entries: () => [{ options: { id: 'model-fleet' }, fiber: {} }],
          async edit(entry, change) {
            state.written.push(change({}, { other: 'kept' }))
          },
        }
      }
      if (service === 'llm') {
        return {
          listProviders: () => [
            { id: 'ollama', name: 'young Qwen', getModels: () => [{ id: 'qwen2.5-coder:14b' }, { id: 'deepseek-r1:7b' }] },
            { id: 'zhipu', displayName: '智谱GLM-Coding', models: [{ id: 'glm-5.3-flash' }] },
            { getModels: () => [] },
          ],
          listConfigurableProviders: () => [{ id: 'dormant', displayName: '配了但没启用' }],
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
  const res = { statusCode: 0, headers: {}, body: '', ended: false }
  res.setHeader = (k, v) => {
    res.headers[k.toLowerCase()] = v
  }
  res.end = (payload) => {
    res.body = payload ?? ''
    res.ended = true
  }
  return res
}

/** 假 req：GET 用不上流，POST 需要真的 emit data/end。 */
function fakeReq({ method = 'GET', headers = {}, body = null, remote = '127.0.0.1' } = {}) {
  const emitter = new EventEmitter()
  const req = Object.assign(emitter, {
    method,
    headers,
    url: '/dsh-model-fleet/api/members',
    socket: { remoteAddress: remote },
    destroy() {},
  })
  queueMicrotask(() => {
    if (body === null) {
      emitter.emit('end')
      return
    }
    emitter.emit('data', Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)))
    emitter.emit('end')
  })
  return req
}

const LOCAL = { host: '127.0.0.1:50511' }

async function call(handler, options) {
  const res = fakeRes()
  await handler(fakeReq({ headers: LOCAL, ...options }), res)
  return res
}

function json(res) {
  try {
    return JSON.parse(res.body)
  } catch {
    return { _raw: res.body }
  }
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
  const payload = json(await call(state.routes[0].handler))
  check('面板路由返回 ok', payload.ok === true)
  check('面板路由带成员表', Array.isArray(payload.members) && payload.members.length === 2, `got ${payload.members?.length}`)
  check('面板路由带主模型', payload.main?.model === 'deepseek-v4.1-flash')
  check('成员表带上限字段', payload.members[0].maxTokens === 4096 && payload.members[0].timeoutMs === 180000)

  check('带上 provider 目录', Array.isArray(payload.providers) && payload.providers.length === 3, JSON.stringify(payload.providers))
  const byId = Object.fromEntries(payload.providers.map((p) => [p.id, p]))
  check('provider 带显示名', byId.zhipu.label === '智谱GLM-Coding', byId.zhipu.label)
  check('provider 带模型表', byId.ollama.models.length === 2 && byId.ollama.models[0] === 'qwen2.5-coder:14b')
  check('provider 目录里没有函数', byId.ollama.getModels === undefined)
  check('没 id 的 provider 被跳过', payload.providers.length === 3)
  check('声明未启用的标 dormant', byId.dormant && byId.dormant.dormant === true)

  const put = await call(state.routes[0].handler, { method: 'PUT' })
  check('PUT 被拒绝', put.statusCode === 405, String(put.statusCode))

  const cross = await call(state.routes[0].handler, { headers: { ...LOCAL, origin: 'https://evil.example' } })
  check('跨源请求被拒绝', cross.statusCode === 403, String(cross.statusCode))

  const remote = await call(state.routes[0].handler, { remote: '10.0.0.5' })
  check('非回环请求被拒绝', remote.statusCode === 403, String(remote.statusCode))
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
  const payload = json(await call(state.routes[0].handler))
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

  const emptyPayload = json(await call(state.routes[0].handler))
  check('面板显示空成员表', emptyPayload.members.length === 0)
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

// ── 7. 面板写入成员表 ────────────────────────────────────────────────────
console.log('\n[7] 写入成员表')
{
  const { ctx, state } = makeCtx()
  apply(ctx, { members: [{ id: 'qwen', provider: 'ollama', model: 'qwen2.5-coder:14b' }] })
  const route = state.routes[0].handler
  const post = (body, headers = {}) =>
    call(route, { method: 'POST', headers: { ...LOCAL, 'content-type': 'application/json', ...headers }, body })

  const good = await post({
    members: [
      { id: 'qwen', label: '本地 Qwen', provider: 'ollama', model: 'qwen2.5-coder:14b', maxTokens: 1024 },
      { provider: 'zhipu', model: 'glm-5.3-flash', note: '看图' },
    ],
  })
  const written = json(good)
  check('写入返回 200', good.statusCode === 200, String(good.statusCode))
  check('落盘调用了一次 configEditor.edit', state.written.length === 1)
  check('保留其它字段', state.written[0].other === 'kept')
  check('写入的是规范化后的成员表', state.written[0].members.length === 2)
  check('自动补 id', state.written[0].members[1].id === 'zhipu-glm-5.3-flash', state.written[0].members[1].id)
  check('保留 maxTokens', state.written[0].members[0].maxTokens === 1024)
  check('响应回显新成员表', written.members.length === 2)

  const afterWrite = json(await call(route))
  check('GET 立刻看到新成员表', afterWrite.members.length === 2 && afterWrite.members[0].label === '本地 Qwen')
  check('名单即时可见（不靠重挂）', afterWrite.members.some((m) => m.id === 'zhipu-glm-5.3-flash'))

  const roster = state.sections[0].text()
  check('名册也跟着变', roster.includes('zhipu/glm-5.3-flash') && roster.includes('本地 Qwen'))

  // 校验
  const badType = await call(route, { method: 'POST', headers: LOCAL, body: { members: [] } })
  check('缺 content-type 被挡', badType.statusCode === 415, String(badType.statusCode))

  const notJson = await call(route, { method: 'POST', headers: { ...LOCAL, 'content-type': 'application/json' }, body: '{oops' })
  check('坏 JSON 返回 400', notJson.statusCode === 400, String(notJson.statusCode))
  check('坏 JSON 提示清楚', String(json(notJson).error).includes('not valid JSON'))

  const missingProvider = await post({ members: [{ model: 'x' }] })
  check('缺 provider 返回 400', missingProvider.statusCode === 400)
  check('指出是哪一行', String(json(missingProvider).error).includes('members[0].provider'))

  const dup = await post({ members: [{ id: 'a', provider: 'p', model: 'm' }, { id: 'a', provider: 'p', model: 'n' }] })
  check('重复 id 返回 400', dup.statusCode === 400)

  const badId = await post({ members: [{ id: '本地 Qwen', provider: 'p', model: 'm' }] })
  check('非法 id 返回 400', badId.statusCode === 400)
  const badIdMsg = String(json(badId).error)
  check('报错点出是哪个值', badIdMsg.includes('本地 Qwen'), badIdMsg)
  check('报错给出可用的替代 id', badIdMsg.includes('p-m'), badIdMsg)
  check('报错是中文字段名', badIdMsg.includes('members[0].id'), badIdMsg)

  const notArray = await post({ members: 'nope' })
  check('members 非数组返回 400', notArray.statusCode === 400)

  check('失败时不写盘', state.written.length === 1, String(state.written.length))

  // 带冒号的模型名（ollama 的 tag）不该拼出非法 id
  const colon = await post({ members: [{ provider: 'ollama', model: 'qwen2.5-coder:14b' }] })
  check('带冒号的模型也能自动出 id', json(colon).members[0].id === 'ollama-qwen2.5-coder-14b', json(colon).members[0].id)

  const chinese = await post({ members: [{ provider: '本地', model: '模型' }] })
  check('全中文也有兜底 id', json(chinese).members[0].id === 'member', json(chinese).members[0].id ?? '(no id)')
}

// ── 8. 没有 configEditor ─────────────────────────────────────────────────
console.log('\n[8] 没有 configEditor')
{
  const { ctx, state } = makeCtx({ withEditor: false })
  apply(ctx, { members: [{ id: 'qwen', provider: 'ollama', model: 'qwen2.5-coder:14b' }] })
  const res = await call(state.routes[0].handler, {
    method: 'POST',
    headers: { ...LOCAL, 'content-type': 'application/json' },
    body: { members: [{ provider: 'ollama', model: 'qwen2.5-coder:14b' }] },
  })
  check('写入返回 500', res.statusCode === 500, String(res.statusCode))
  check('提示 configEditor 不可用', String(json(res).error).includes('configEditor'))
  check('读仍然可用', json(await call(state.routes[0].handler)).members.length === 1)
}

console.log(`\n元数据：name=${name} inject=${JSON.stringify(inject)}`)
console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项失败`)
process.exitCode = failures === 0 ? 0 : 1
