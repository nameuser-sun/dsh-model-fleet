/**
 * dsh-model-fleet — Client 侧（浏览器）。
 *
 * 这个文件是**手写的** `window.__ModuleLoader__.load` 工厂，不经过任何构建：
 * 宿主只读 `lib/client.js`，所以发布包里它就是最终产物。`id` 必须等于包名全称，
 * 否则宿主加载不到（不报错，只是没有面板）。
 *
 * 只 require('react')——它来自浏览器的模块表。不要 require 任何 harness 客户端包：
 * 它们会变，而纯 JS 没有类型检查，组件一抛异常整个 slot 条目就白屏。
 */
window.__ModuleLoader__.load({
  id: 'dsh-model-fleet',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'modelFleet'
    const PANEL_ID = 'model-fleet'
    const API = '/dsh-model-fleet/api/members'

    const zh = {
      panel: '模型编队',
      title: '模型编队',
      intro: '你只跟主模型说话。主模型办不到的事，才交给副模型；结果由主模型汇报。',
      mainLabel: '主模型',
      mainUnknown: '未读取到',
      membersTitle: '副模型',
      membersEmpty: '还没有配置副模型。',
      membersEmptyHint: '在 profile 的 cordis.patch.yml 里给 model-fleet 加一行 config.members。',
      callsTitle: '最近委派',
      callsEmpty: '本进程还没有发生过委派。',
      loading: '正在读取…',
      error: '读取失败',
      retry: '重试',
      refresh: '刷新',
      ok: '成功',
      failed: '失败',
      tokens: 'tokens',
      configHint: '成员表来自 cordis.patch.yml；provider 必须已经由某个 llm 适配器注册好。',
    }

    const en = {
      panel: 'Model fleet',
      title: 'Model fleet',
      intro: 'You only talk to the main model. What it cannot do, it hands to a member, and it reports the result.',
      mainLabel: 'Main model',
      mainUnknown: 'not detected',
      membersTitle: 'Members',
      membersEmpty: 'No members configured yet.',
      membersEmptyHint: 'Add config.members entries to model-fleet in the profile cordis.patch.yml.',
      callsTitle: 'Recent delegations',
      callsEmpty: 'No delegation has happened in this process yet.',
      loading: 'Reading…',
      error: 'Could not read',
      retry: 'Retry',
      refresh: 'Refresh',
      ok: 'ok',
      failed: 'failed',
      tokens: 'tokens',
      configHint: 'Members come from cordis.patch.yml; each provider must already be registered by an llm adapter.',
    }

    // ── 样式（只用主题 token，带兜底）────────────────────────────────────
    const S = {
      page: {
        boxSizing: 'border-box',
        height: '100%',
        overflowY: 'auto',
        padding: 'calc(var(--dsh-frame-top-clearance, 0px) + 28px) 32px 48px',
        color: 'var(--dsw-alias-label-primary, #1a1a1a)',
        background: 'var(--dsw-alias-bg-base, transparent)',
      },
      inner: { maxWidth: 760, margin: '0 auto' },
      head: { display: 'flex', alignItems: 'flex-start', gap: 12, marginBottom: 4 },
      title: { fontSize: 20, lineHeight: '28px', fontWeight: 600, margin: 0, flex: '1 1 auto' },
      intro: {
        fontSize: 13,
        lineHeight: '20px',
        margin: '0 0 28px',
        color: 'var(--dsw-alias-label-secondary, #6b6b6b)',
      },
      sectionTitle: {
        fontSize: 12,
        lineHeight: '18px',
        fontWeight: 600,
        letterSpacing: '0.02em',
        textTransform: 'uppercase',
        margin: '0 0 10px',
        color: 'var(--dsw-alias-label-secondary, #6b6b6b)',
      },
      card: {
        border: '1px solid var(--dsw-alias-border-light, rgba(0,0,0,0.10))',
        borderRadius: 10,
        padding: '12px 14px',
        marginBottom: 8,
        background: 'var(--dsw-alias-bg-layer-1, transparent)',
      },
      rowMain: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' },
      name: { fontSize: 14, lineHeight: '22px', fontWeight: 600 },
      mono: {
        fontFamily: 'var(--dsh-font-family-mono, ui-monospace, SFMono-Regular, Menlo, monospace)',
        fontSize: 12,
        lineHeight: '18px',
        color: 'var(--dsw-alias-label-secondary, #6b6b6b)',
      },
      note: {
        fontSize: 12,
        lineHeight: '18px',
        marginTop: 4,
        color: 'var(--dsw-alias-label-secondary, #6b6b6b)',
      },
      dot: {
        width: 6,
        height: 6,
        borderRadius: 3,
        display: 'inline-block',
        background: 'var(--dsw-alias-state-success-primary, #2ea043)',
        flex: '0 0 auto',
      },
      dotBad: { background: 'var(--dsw-alias-state-error-primary, #d1242f)' },
      button: {
        appearance: 'none',
        border: '1px solid var(--dsw-alias-border-light, rgba(0,0,0,0.12))',
        background: 'transparent',
        color: 'inherit',
        borderRadius: 8,
        padding: '5px 12px',
        fontSize: 12,
        lineHeight: '18px',
        cursor: 'pointer',
        flex: '0 0 auto',
      },
      muted: { fontSize: 13, lineHeight: '20px', color: 'var(--dsw-alias-label-secondary, #6b6b6b)', margin: 0 },
      code: {
        fontFamily: 'var(--dsh-font-family-mono, ui-monospace, SFMono-Regular, Menlo, monospace)',
        fontSize: 12,
        background: 'var(--dsw-alias-bg-layer-2, rgba(0,0,0,0.05))',
        borderRadius: 4,
        padding: '1px 5px',
      },
      hint: {
        fontSize: 12,
        lineHeight: '18px',
        marginTop: 24,
        color: 'var(--dsw-alias-label-secondary, #6b6b6b)',
      },
      callRow: {
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '5px 0',
        fontSize: 12,
        lineHeight: '18px',
      },
    }

    function FleetIcon({ size }) {
      const s = size || 16
      return h(
        'svg',
        {
          viewBox: '0 0 24 24',
          width: s,
          height: s,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          'aria-hidden': true,
          style: { display: 'block' },
        },
        h('circle', { cx: 12, cy: 12, r: 3.2 }),
        h('circle', { cx: 5, cy: 6, r: 2 }),
        h('circle', { cx: 19, cy: 6, r: 2 }),
        h('circle', { cx: 5, cy: 18, r: 2 }),
        h('circle', { cx: 19, cy: 18, r: 2 }),
        h('path', { d: 'M6.7 7.3 9.6 10.2M17.3 7.3 14.4 10.2M6.7 16.7 9.6 13.8M17.3 16.7 14.4 13.8' }),
      )
    }

    function FleetPage({ t }) {
      const [state, setState] = React.useState({ status: 'loading', data: null, error: '' })
      const [nonce, setNonce] = React.useState(0)

      React.useEffect(() => {
        let alive = true
        const controller = typeof AbortController === 'function' ? new AbortController() : null
        setState((prev) => (prev.status === 'loading' ? prev : { status: 'loading', data: prev.data, error: '' }))
        fetch(API, {
          method: 'GET',
          credentials: 'same-origin',
          headers: { accept: 'application/json' },
          ...(controller ? { signal: controller.signal } : {}),
        })
          .then(async (response) => {
            if (!response.ok) throw new Error(`HTTP ${response.status}`)
            return response.json()
          })
          .then((data) => {
            if (alive) setState({ status: 'ready', data, error: '' })
          })
          .catch((error) => {
            if (!alive || (error && error.name === 'AbortError')) return
            setState({ status: 'error', data: null, error: String((error && error.message) || error) })
          })
        return () => {
          alive = false
          if (controller) controller.abort()
        }
      }, [nonce])

      const data = state.data || { members: [], calls: [], main: null }
      const members = Array.isArray(data.members) ? data.members : []
      const calls = Array.isArray(data.calls) ? data.calls : []
      const main = data.main || null

      const header = h(
        'div',
        { style: S.head },
        h('h1', { style: S.title }, t('title')),
        h(
          'button',
          {
            type: 'button',
            style: S.button,
            onClick: () => setNonce((n) => n + 1),
            disabled: state.status === 'loading',
          },
          t('refresh'),
        ),
      )

      if (state.status === 'loading' && !state.data) {
        return h('div', { style: S.page }, h('div', { style: S.inner }, header, h('p', { style: S.muted }, t('loading'))))
      }

      if (state.status === 'error') {
        return h(
          'div',
          { style: S.page },
          h(
            'div',
            { style: S.inner },
            header,
            h('p', { style: S.muted }, `${t('error')}: ${state.error}`),
            h('div', { style: { marginTop: 12 } },
              h('button', { type: 'button', style: S.button, onClick: () => setNonce((n) => n + 1) }, t('retry'))),
          ),
        )
      }

      const mainCard = h(
        'div',
        { style: S.card },
        h('div', { style: S.sectionTitle }, t('mainLabel')),
        h(
          'div',
          { style: S.rowMain },
          h('span', { style: S.name }, main ? `${main.provider} / ${main.model}` : t('mainUnknown')),
        ),
      )

      const memberList = members.length
        ? members.map((member) =>
            h(
              'div',
              { key: member.id, style: S.card },
              h(
                'div',
                { style: S.rowMain },
                h('span', { style: S.dot }),
                h('span', { style: S.name }, member.label),
                h('span', { style: S.mono }, member.id),
                h('span', { style: S.mono }, `${member.provider}/${member.model}`),
              ),
              member.note ? h('div', { style: S.note }, member.note) : null,
            ),
          )
        : h(
            'div',
            { style: S.card },
            h('p', { style: { ...S.muted, fontWeight: 600 } }, t('membersEmpty')),
            h('p', { style: S.note }, t('membersEmptyHint')),
          )

      const callList = calls.length
        ? calls
            .slice()
            .reverse()
            .map((call) =>
              h(
                'div',
                { key: call.seq, style: S.callRow },
                h('span', { style: { ...S.dot, ...(call.ok ? {} : S.dotBad) } }),
                h('span', { style: S.name }, call.label || call.member),
                h(
                  'span',
                  { style: S.mono },
                  [
                    call.ok ? t('ok') : t('failed'),
                    call.inputTokens != null || call.outputTokens != null
                      ? `${call.inputTokens ?? 0}→${call.outputTokens ?? 0} ${t('tokens')}`
                      : '',
                    `${call.elapsedMs ?? 0}ms`,
                  ]
                    .filter(Boolean)
                    .join(' · '),
                ),
              ),
            )
        : h('p', { style: S.muted }, t('callsEmpty'))

      return h(
        'div',
        { style: S.page },
        h(
          'div',
          { style: S.inner },
          header,
          h('p', { style: S.intro }, t('intro')),
          h('div', { style: { marginBottom: 24 } }, mainCard),
          h('div', { style: S.sectionTitle }, t('membersTitle')),
          h('div', { style: { marginBottom: 28 } }, memberList),
          h('div', { style: S.sectionTitle }, t('callsTitle')),
          h('div', { style: { marginBottom: 8 } }, callList),
          h('p', { style: S.hint }, t('configHint')),
        ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-model-fleet: dictionaries')
        const t = ctx.locale.bind(NS)
        const Page = () => h(FleetPage, { t })

        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            {
              name: 'sidebar.panellist',
              id: PANEL_ID,
              order: 40,
              label: () => t('panel'),
              locale: NS,
            },
            FleetIcon,
          ),
        )

        ctx.slots.inject('main', () =>
          ctx.slots.register(
            {
              name: 'main',
              key: PANEL_ID,
              locale: NS,
            },
            Page,
          ),
        )
      },
    }
  },
})
