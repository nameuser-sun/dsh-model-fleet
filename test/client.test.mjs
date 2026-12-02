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

console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项失败`)
process.exitCode = failures === 0 ? 0 : 1
