/**
 * 本地冒烟测试：用假 window / 迷你 React 跑 lib/client.js 的工厂。
 * 验证点：bundle id、字典键对齐、两个 slot 注册、图标与页面渲染、空/错/正常三态。
 */
import fs from 'node:fs'
import path from 'node:path'

const SOURCE = fs.readFileSync(path.join(import.meta.dirname, '..', 'lib', 'client.js'), 'utf8')

let failures = 0
function check(label, ok, detail = '') {
  if (ok) console.log(`  ok   ${label}`)
  else {
    failures += 1
    console.log(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`)
  }
}

// ── 迷你 React：单实例 hooks 存储 + 可重入渲染 ────────────────────────────
function makeReact() {
  const store = new Map()
  let current = null
  let pending = []

  function createElement(type, props, ...children) {
    if (typeof type === 'function') {
      if (!store.has(type)) store.set(type, { hooks: [], index: 0 })
      const inst = store.get(type)
      inst.index = 0
      const prev = current
      current = inst
      try {
        return type({ ...(props || {}), children: children.length > 1 ? children : children[0] })
      } finally {
        current = prev
      }
    }
    return {
      type,
      props: { ...(props || {}), children: children.length > 1 ? children : children[0] },
    }
  }

  function useState(initial) {
    const inst = current
    const i = inst.index++
    if (!(i in inst.hooks)) inst.hooks[i] = typeof initial === 'function' ? initial() : initial
    const set = (next) => {
      inst.hooks[i] = typeof next === 'function' ? next(inst.hooks[i]) : next
    }
    return [inst.hooks[i], set]
  }

  function useEffect(fn, deps) {
    const inst = current
    const i = inst.index++
    const prev = inst.hooks[i]
    const changed = !prev || !deps || !prev.deps || deps.some((d, k) => d !== prev.deps[k])
    if (!changed) return
    const slot = { deps, cleanup: undefined }
    inst.hooks[i] = slot
    pending.push(() => {
      const cleanup = fn()
      if (typeof cleanup === 'function') slot.cleanup = cleanup
    })
  }

  async function flush() {
    const queued = pending
    pending = []
    for (const run of queued) run()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  /** 模拟卸载：丢掉所有组件实例的 hook 状态。 */
  function reset() {
    store.clear()
    pending = []
  }

  return { api: { createElement, useState, useEffect }, flush, reset }
}

// ── 把整棵元素树拍平成可搜索的文本 ─────────────────────────────────────────
function textOf(node) {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  const { children } = node.props || {}
  return textOf(children)
}

function find(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const child of node) find(child, predicate, out)
    return out
  }
  if (predicate(node)) out.push(node)
  find(node.props && node.props.children, predicate, out)
  return out
}

// ── 加载 bundle ──────────────────────────────────────────────────────────
async function loadClient() {
  const captured = []
  globalThis.window = { __ModuleLoader__: { load: (decl) => captured.push(decl) } }
  // eslint-disable-next-line no-new-func
  new Function(SOURCE)()
  if (captured.length !== 1) throw new Error(`expected one load() call, got ${captured.length}`)
  const { api, flush, reset } = makeReact()
  const module = captured[0].factory((specifier) => {
    if (specifier === 'react') return api
    throw new Error(`unexpected require("${specifier}")`)
  })
  return { decl: captured[0], module, flush, reset }
}

// ── 假 client ctx ────────────────────────────────────────────────────────
function makeClientCtx() {
  const state = { panellist: [], main: [], effects: [], dicts: null, lang: 'zh' }
  const ctx = {
    effect(fn, label) {
      const dispose = fn()
      state.effects.push({ label, dispose })
      return dispose
    },
    locale: {
      register(ns, dicts) {
        state.dicts = { ns, dicts }
        return () => {}
      },
      bind(ns) {
        return (key) => {
          const dict = state.dicts && state.dicts.dicts[state.lang]
          return (dict && dict[key]) ?? key
        }
      },
    },
    slots: {
      inject(owner, callback) {
        return callback()
      },
      register(options, component) {
        if (options.name === 'sidebar.panellist') state.panellist.push({ options, component })
        else if (options.name === 'main') state.main.push({ options, component })
        return () => {}
      },
    },
  }
  return { ctx, state }
}

const { decl, module, flush, reset } = await loadClient()

console.log('\n[1] bundle 形状')
{
  check('id 等于包名', decl.id === 'dsh-model-fleet', decl.id)
  check('工厂返回 inject', Array.isArray(module.inject), JSON.stringify(module.inject))
  check('inject 不需要 layout/remote', !module.inject.includes('layout') && !module.inject.includes('remote'))
  check('导出 apply', typeof module.apply === 'function')
}

const { ctx, state } = makeClientCtx()
module.apply(ctx)

console.log('\n[2] 注册')
{
  check('注册了侧栏图标', state.panellist.length === 1, `got ${state.panellist.length}`)
  check('注册了主面板', state.main.length === 1, `got ${state.main.length}`)

  const sidebar = state.panellist[0]
  check('侧栏 id 与主面板 key 一致', sidebar.options.id === state.main[0].options.key)
  check('侧栏 id 是 model-fleet', sidebar.options.id === 'model-fleet', sidebar.options.id)
  check('侧栏有 order', typeof sidebar.options.order === 'number')
  check('label 是可调用函数', typeof sidebar.options.label === 'function')
  check('label 走 locale', sidebar.options.label() === '模型编队', sidebar.options.label())
  check('主面板带 locale', state.main[0].options.locale === 'model-fleet' || state.main[0].options.locale === 'modelFleet', state.main[0].options.locale)

  state.lang = 'en'
  check('切到英文后 label 变英文', sidebar.options.label() === 'Model fleet', sidebar.options.label())
  state.lang = 'zh'

  const zhKeys = Object.keys(state.dicts.dicts.zh).sort()
  const enKeys = Object.keys(state.dicts.dicts.en).sort()
  check('中英字典键完全一致', JSON.stringify(zhKeys) === JSON.stringify(enKeys), `zh=${zhKeys.length} en=${enKeys.length}`)
  const missing = zhKeys.filter((k) => !state.dicts.dicts.en[k])
  check('英文没有空值', missing.length === 0, missing.join(','))
}

console.log('\n[3] 图标')
{
  const Icon = state.panellist[0].component
  const node = Icon({ size: 20 })
  check('渲染出 svg', node && node.type === 'svg')
  check('用传入的 size', node.props.width === 20 && node.props.height === 20)
  check('没有垂直基线偏移', node.props.style.display === 'block')
  const fallback = Icon({})
  check('无 size 时默认 16', fallback.props.width === 16)
}

// ── 页面三态 ────────────────────────────────────────────────────────────
async function renderPage(fetchImpl) {
  reset()
  globalThis.fetch = fetchImpl
  const Page = state.main[0].component
  let tree = Page({})
  await flush()
  tree = Page({})
  await flush()
  tree = Page({})
  return tree
}

function okResponse(payload) {
  return Promise.resolve({ ok: true, status: 200, json: async () => payload })
}

console.log('\n[4] 页面 · 正常')
{
  const text = textOf(
    await renderPage(() =>
      okResponse({
        ok: true,
        main: { provider: 'tokenrs', model: 'deepseek-v4.1-flash' },
        members: [
          { id: 'glm', label: 'GLM 视觉副手', provider: 'zhipu', model: 'glm-5.3-flash', note: '看图' },
        ],
        calls: [
          { seq: 1, member: 'glm', label: 'GLM 视觉副手', ok: true, inputTokens: 120, outputTokens: 30, elapsedMs: 900 },
        ],
      }),
    ),
  )
  check('显示标题', text.includes('模型编队'))
  check('显示主模型', text.includes('tokenrs / deepseek-v4.1-flash'), text.slice(0, 120))
  check('显示成员', text.includes('GLM 视觉副手') && text.includes('glm-5.3-flash'))
  check('显示成员备注', text.includes('看图'))
  check('显示委派记录', text.includes('120→30') && text.includes('900ms'))
  check('不再显示加载中', !text.includes('正在读取'))
}

console.log('\n[5] 页面 · 空成员')
{
  const text = textOf(await renderPage(() => okResponse({ ok: true, main: null, members: [], calls: [] })))
  check('提示还没有配置', text.includes('还没有配置副模型'))
  check('提示配置位置', text.includes('cordis.patch.yml'))
  check('主模型缺失时的兜底', text.includes('未读取到'))
  check('委派为空时提示', text.includes('还没有发生过委派'))
}

console.log('\n[6] 页面 · 请求失败')
{
  const text = textOf(await renderPage(() => Promise.reject(new Error('boom'))))
  check('显示错误', text.includes('读取失败') && text.includes('boom'))
  check('提供重试', text.includes('重试'))
}

console.log('\n[7] 页面 · 非 2xx')
{
  const text = textOf(await renderPage(() => Promise.resolve({ ok: false, status: 503, json: async () => ({}) })))
  check('非 2xx 也算错误', text.includes('HTTP 503'))
}

console.log('\n[8] 请求形状')
{
  let captured = null
  await renderPage((url, init) => {
    captured = { url, init }
    return okResponse({ ok: true, main: null, members: [], calls: [] })
  })
  check('打到正确的 API', captured.url === '/dsh-model-fleet/api/members', captured.url)
  check('带 same-origin 凭据', captured.init.credentials === 'same-origin')
  check('GET 方法', captured.init.method === 'GET')
}

// ── 9. 面板编辑 ──────────────────────────────────────────────────────────
console.log('\n[9] 面板编辑')

function mountPage(fetchImpl) {
  reset()
  globalThis.fetch = fetchImpl
  const Page = state.main[0].component
  const api = {
    tree: null,
    async render() {
      api.tree = Page({})
      await flush()
      api.tree = Page({})
      await flush()
      return api.tree
    },
  }
  return api
}

function button(tree, label) {
  return find(tree, (n) => n.type === 'button' && textOf(n).trim() === label)[0]
}

function inputs(tree) {
  return find(tree, (n) => n.type === 'input')
}

// 按字段名取，不靠位置：表单顺序会变，字段名不会。
function field(tree, key) {
  return find(tree, (n) => n.type === 'input' && n.props.name === key)[0]
}

const TWO_MEMBERS = {
  ok: true,
  main: { provider: 'tokenrs', model: 'deepseek-v4.1-flash' },
  members: [
    { id: 'qwen', label: '本地 Qwen', provider: 'ollama', model: 'qwen2.5-coder:14b', note: '写代码', maxTokens: 2048 },
    { id: 'r1', label: '本地 R1', provider: 'ollama-local', model: 'deepseek-r1:7b', note: '', maxTokens: 4096 },
  ],
  providers: [
    { id: 'ollama', label: 'young Qwen', models: ['qwen2.5-coder:14b'] },
    { id: 'zhipu', label: '智谱GLM-Coding', models: ['glm-5.3-flash', 'glm-5.3-flashx'] },
  ],
  calls: [],
}

{
  const posted = []
  const view = mountPage(async (url, init) => {
    if (init && init.method === 'POST') {
      const body = JSON.parse(init.body)
      posted.push({ url, init, body })
      const members = body.members.map((m) => ({ ...m, maxTokens: 4096 }))
      return { ok: true, status: 200, json: async () => ({ ok: true, members }) }
    }
    return okResponse(TWO_MEMBERS)
  })

  let tree = await view.render()
  check('有「添加成员」按钮', Boolean(button(tree, '添加成员')))

  button(tree, '添加成员').props.onClick()
  tree = await view.render()
  check('出现 5 个输入框', inputs(tree).length === 5, `got ${inputs(tree).length}`)
  const order = inputs(tree).map((node) => node.props.name)
  check('第一个框是名称，不是 id', order[0] === 'label', JSON.stringify(order))
  check('id 排在最后（它是可选项）', order[order.length - 1] === 'id', JSON.stringify(order))
  check('保存按钮初始被禁用', Boolean(button(tree, '保存')) && button(tree, '保存').props.disabled === true)
  check('提示 provider/model 必填', textOf(tree).includes('provider 和 model 必填'))

  field(tree, 'id').props.onChange({ target: { value: 'glm' } })
  tree = await view.render()
  field(tree, 'label').props.onChange({ target: { value: 'GLM 视觉' } })
  tree = await view.render()
  field(tree, 'provider').props.onChange({ target: { value: 'zhipu' } })
  tree = await view.render()
  field(tree, 'model').props.onChange({ target: { value: 'glm-5.3-flash' } })
  tree = await view.render()
  field(tree, 'note').props.onChange({ target: { value: '看图' } })
  tree = await view.render()

  check('填齐后保存按钮可用', button(tree, '保存').props.disabled === false)

  button(tree, '保存').props.onClick()
  await view.render()

  check('发了一个 POST', posted.length === 1, String(posted.length))
  check('POST 到同一个 API', posted[0].url === '/dsh-model-fleet/api/members', posted[0].url)
  check('POST 方法', posted[0].init.method === 'POST')
  check('带 content-type', String(posted[0].init.headers['content-type']).includes('application/json'))
  check('提交的是整表', posted[0].body.members.length === 3, String(posted[0].body.members.length))
  const added = posted[0].body.members[2]
  check('提交新成员字段', added.id === 'glm' && added.provider === 'zhipu' && added.model === 'glm-5.3-flash')
  check('原成员被原样带回', posted[0].body.members[0].maxTokens === 2048)

  tree = await view.render()
  check('保存后表单关闭', inputs(tree).length === 0)
  check('新成员出现在列表', textOf(tree).includes('GLM 视觉'))
}

{
  const posted = []
  const view = mountPage(async (url, init) => {
    if (init && init.method === 'POST') {
      posted.push(JSON.parse(init.body))
      return { ok: true, status: 200, json: async () => ({ ok: true, members: JSON.parse(init.body).members }) }
    }
    return okResponse(TWO_MEMBERS)
  })
  let tree = await view.render()
  const editButtons = find(tree, (n) => n.type === 'button' && textOf(n).trim() === '编辑')
  check('每个成员都有编辑按钮', editButtons.length === 2, String(editButtons.length))

  editButtons[0].props.onClick()
  tree = await view.render()
  const values = inputs(tree).map((node) => node.props.value)
  check('编辑预填当前值', field(tree, 'id').props.value === 'qwen' && field(tree, 'provider').props.value === 'ollama', JSON.stringify(inputs(tree).map((n) => n.props.value)))

  field(tree, 'label').props.onChange({ target: { value: '改名了' } })
  tree = await view.render()
  button(tree, '保存').props.onClick()
  await view.render()

  check('编辑后仍然两行', posted[0].members.length === 2)
  check('改了 label', posted[0].members[0].label === '改名了')
  check('provider/model 没动', posted[0].members[0].provider === 'ollama' && posted[0].members[0].model === 'qwen2.5-coder:14b')
  check('保留 maxTokens', posted[0].members[0].maxTokens === 2048)
}

{
  const posted = []
  const view = mountPage(async (url, init) => {
    if (init && init.method === 'POST') {
      posted.push(JSON.parse(init.body))
      return { ok: true, status: 200, json: async () => ({ ok: true, members: JSON.parse(init.body).members }) }
    }
    return okResponse(TWO_MEMBERS)
  })
  let tree = await view.render()
  find(tree, (n) => n.type === 'button' && textOf(n).trim() === '删除')[0].props.onClick()
  tree = await view.render()
  check('先问一句再删', textOf(tree).includes('删掉这个成员？'))
  check('没确认前不写盘', posted.length === 0)

  button(tree, '取消').props.onClick()
  tree = await view.render()
  check('取消后回到普通状态', !textOf(tree).includes('删掉这个成员？'))

  find(tree, (n) => n.type === 'button' && textOf(n).trim() === '删除')[0].props.onClick()
  tree = await view.render()
  button(tree, '确认删除').props.onClick()
  await view.render()
  check('确认后提交整表', posted.length === 1 && posted[0].members.length === 1)
  check('删掉的是第一个', posted[0].members[0].id === 'r1')
}

{
  const view = mountPage(async (url, init) => {
    if (init && init.method === 'POST') {
      return { ok: false, status: 400, json: async () => ({ ok: false, error: 'duplicate member id "qwen"' }) }
    }
    return okResponse(TWO_MEMBERS)
  })
  let tree = await view.render()
  button(tree, '添加成员').props.onClick()
  tree = await view.render()
  field(tree, 'provider').props.onChange({ target: { value: 'ollama' } })
  tree = await view.render()
  field(tree, 'model').props.onChange({ target: { value: 'qwen2.5-coder:14b' } })
  tree = await view.render()
  button(tree, '保存').props.onClick()
  tree = await view.render()
  check('显示服务端错误', textOf(tree).includes('duplicate member id'))
  check('表单还开着', inputs(tree).length === 5)
}

// ── 10. provider 目录与 key 说明 ─────────────────────────────────────────
console.log('\n[10] provider 目录')
{
  const view = mountPage(async () => okResponse(TWO_MEMBERS))
  let tree = await view.render()
  const text = textOf(tree)
  check('未注册的 provider 被标出来', text.includes('这个 provider 没有注册'))
  check('只标未注册的那一个', text.split('这个 provider 没有注册').length - 1 === 1, String(text.split('这个 provider 没有注册').length - 1))
  check('成员卡不出现 api key 输入框', !text.includes('apiKey') && !text.includes('API key'))

  button(tree, '添加成员').props.onClick()
  tree = await view.render()
  const all = inputs(tree)
  const providerInput = all.find((node) => node.props.list === 'fleet-providers')
  check('provider 字段挂了候选列表', Boolean(providerInput))
  check('候选列表里是已注册的 provider', Boolean(find(tree, (n) => n.type === 'datalist' && n.props.id === 'fleet-providers')))

  // 选了 provider 之后，model 字段也应该有候选
  providerInput.props.onChange({ target: { value: 'zhipu' } })
  tree = await view.render()
  const modelInput = inputs(tree).find((node) => node.props.list === 'fleet-models')
  check('model 字段按 provider 给候选', Boolean(modelInput))
  const options = find(tree, (n) => n.type === 'option').map((n) => n.props.value)
  check('候选里有该 provider 的模型', options.includes('glm-5.3-flash') && options.includes('glm-5.3-flashx'), JSON.stringify(options))
  check('表单里说明了 key 在哪配', textOf(tree).includes('api key 不在成员表里'))

  // 手填一个目录里没有的 provider 也照样能填
  inputs(tree).find((node) => node.props.list === 'fleet-providers').props.onChange({ target: { value: 'brand-new' } })
  tree = await view.render()
  const kept = inputs(tree).find((node) => node.props.list === 'fleet-providers')
  check('手填未注册的 provider 不被拦', kept && kept.props.value === 'brand-new', kept && kept.props.value)
}

{
  // 目录读不到时不要乱标
  const noDirectory = { ...TWO_MEMBERS, providers: [] }
  const view = mountPage(async () => okResponse(noDirectory))
  const tree = await view.render()
  check('目录为空时不标未注册', !textOf(tree).includes('这个 provider 没有注册'))
  button(tree, '添加成员').props.onClick()
  const after = await view.render()
  check('目录为空时 provider 仍是纯手填', !inputs(after).some((node) => node.props.list === 'fleet-providers'))
}

// ── 11. id 输入即时校验 ──────────────────────────────────────────────────
console.log('\n[11] id 校验')
{
  const view = mountPage(async () => okResponse(TWO_MEMBERS))
  let tree = await view.render()
  button(tree, '添加成员').props.onClick()
  tree = await view.render()

  const idInput = () => field(tree, 'id')
  check('id 占位符给出留空时会用的 id', idInput().props.placeholder === 'member', idInput().props.placeholder)

  field(tree, 'provider').props.onChange({ target: { value: 'zhipu' } })
  tree = await view.render()
  field(tree, 'model').props.onChange({ target: { value: 'glm-5.3-flash' } })
  tree = await view.render()
  check('一看就知道会生成什么 id', idInput().props.placeholder === 'zhipu-glm-5.3-flash', idInput().props.placeholder)
  check('留空不拦保存', button(tree, '保存').props.disabled === false)

  // 输入中文：立刻报错并禁用保存，不等服务端
  idInput().props.onChange({ target: { value: '本地 Qwen' } })
  tree = await view.render()
  check('非法 id 当场提示', textOf(tree).includes('id 只能用英文字母、数字、点、下划线、短横线'))
  check('非法 id 禁用保存', button(tree, '保存').props.disabled === true)

  idInput().props.onChange({ target: { value: 'local-qwen' } })
  tree = await view.render()
  check('改回合法就恢复', button(tree, '保存').props.disabled === false)
  check('提示消失', !textOf(tree).includes('id 只能用英文字母'))

  idInput().props.onChange({ target: { value: 'a'.repeat(41) } })
  tree = await view.render()
  check('超过 40 字也拦', button(tree, '保存').props.disabled === true)
}

console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项失败`)
process.exitCode = failures === 0 ? 0 : 1
