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
      membersEmptyHint: '点「添加成员」加一个，或者直接改 profile 的 cordis.patch.yml。',
      callsTitle: '最近委派',
      callsEmpty: '本进程还没有发生过委派。',
      loading: '正在读取…',
      error: '读取失败',
      retry: '重试',
      refresh: '刷新',
      ok: '成功',
      failed: '失败',
      tokens: 'tokens',
      add: '添加成员',
      addTitle: '新成员',
      edit: '编辑',
      remove: '删除',
      save: '保存',
      saving: '保存中…',
      cancel: '取消',
      confirm: '确认删除',
      confirmPrompt: '删掉这个成员？',
      saveFailed: '保存失败',
      fId: 'id',
      fLabel: '名称',
      fProvider: 'provider',
      fModel: 'model',
      fNote: '说明',
      fIdHint: '主模型调用时用的名字，留空自动生成',
      fNoteHint: '一行能力说明，会进系统提示词里的名册',
      needProviderModel: 'provider 和 model 必填',
      idAuto: 'id 留空就用「{derived}」——它只是主模型调用时怎么称呼这个成员，之后改 label 不影响引用。',
      idInvalid: 'id 只能用英文字母、数字、点、下划线、短横线，最多 40 个字符。',
      providerUnknown: '这个 provider 没有注册，调用会失败',
      keyHint: 'api key 不在成员表里：它属于 provider（一个 endpoint 一把钥匙），在「设置 → 模型」里配一次，同一 provider 下的所有模型共用。这里只填 provider 的名字。',
      providerOptions: '已注册的 provider',
      modelOptions: '这个 provider 下已知的模型',
      hint: '这里改的就是 profile 的 Cordis patch：写盘后 loader 会重新组合这个条目，工具和名册一起换新。provider 必须在「设置 → 模型」里先配好。',
    }

    const en = {
      panel: 'Model fleet',
      title: 'Model fleet',
      intro: 'You only talk to the main model. What it cannot do, it hands to a member, and it reports the result.',
      mainLabel: 'Main model',
      mainUnknown: 'not detected',
      membersTitle: 'Members',
      membersEmpty: 'No members configured yet.',
      membersEmptyHint: 'Hit "Add member", or edit config.members in the profile cordis.patch.yml.',
      callsTitle: 'Recent delegations',
      callsEmpty: 'No delegation has happened in this process yet.',
      loading: 'Reading…',
      error: 'Could not read',
      retry: 'Retry',
      refresh: 'Refresh',
      ok: 'ok',
      failed: 'failed',
      tokens: 'tokens',
      add: 'Add member',
      addTitle: 'New member',
      edit: 'Edit',
      remove: 'Remove',
      save: 'Save',
      saving: 'Saving…',
      cancel: 'Cancel',
      confirm: 'Delete it',
      confirmPrompt: 'Delete this member?',
      saveFailed: 'Could not save',
      fId: 'id',
      fLabel: 'Label',
      fProvider: 'provider',
      fModel: 'model',
      fNote: 'Note',
      fIdHint: 'Name the main model calls it by; auto-generated when empty',
      fNoteHint: 'One line about what it is good at; goes into the roster in the system prompt',
      needProviderModel: 'provider and model are required',
      idAuto: 'Leave the id empty to use "{derived}" — it is only how the main model names this member, so renaming the label later does not break references.',
      idInvalid: 'The id may only contain letters, digits, dot, underscore, and dash, up to 40 characters.',
      providerUnknown: 'This provider is not registered; calls will fail',
      keyHint: 'The api key is not part of a member: it belongs to the provider (one key per endpoint). Set it once under Settings → Models; every model on that provider shares it. Fill in the provider name here.',
      providerOptions: 'Registered providers',
      modelOptions: 'Known models on this provider',
      hint: 'Edits land in the profile Cordis patch: the loader recomposes this entry, so the tool and the roster change with it. The provider must already be configured under Settings → Models.',
    }

    // ── 样式（只用主题 token，带兜底）────────────────────────────────────
    const BORDER = '1px solid var(--dsw-alias-border-light, rgba(0,0,0,0.10))'
    const SECONDARY = 'var(--dsw-alias-label-secondary, #6b6b6b)'
    const MONO = 'var(--dsh-font-family-mono, ui-monospace, SFMono-Regular, Menlo, monospace)'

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
      intro: { fontSize: 13, lineHeight: '20px', margin: '0 0 28px', color: SECONDARY },
      sectionHead: { display: 'flex', alignItems: 'center', gap: 8, margin: '0 0 10px' },
      sectionTitle: {
        fontSize: 12,
        lineHeight: '18px',
        fontWeight: 600,
        letterSpacing: '0.02em',
        textTransform: 'uppercase',
        margin: 0,
        color: SECONDARY,
        flex: '1 1 auto',
      },
      card: {
        border: BORDER,
        borderRadius: 10,
        padding: '12px 14px',
        marginBottom: 8,
        background: 'var(--dsw-alias-bg-layer-1, transparent)',
      },
      cardEditing: { background: 'var(--dsw-alias-bg-layer-2, rgba(0,0,0,0.03))' },
      rowMain: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' },
      name: { fontSize: 14, lineHeight: '22px', fontWeight: 600 },
      mono: { fontFamily: MONO, fontSize: 12, lineHeight: '18px', color: SECONDARY },
      note: { fontSize: 12, lineHeight: '18px', marginTop: 4, color: SECONDARY },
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
        border: BORDER,
        background: 'transparent',
        color: 'inherit',
        borderRadius: 8,
        padding: '4px 10px',
        fontSize: 12,
        lineHeight: '18px',
        cursor: 'pointer',
        flex: '0 0 auto',
        font: 'inherit',
      },
      buttonPrimary: {
        appearance: 'none',
        border: '1px solid transparent',
        background: 'var(--dsw-alias-brand-primary, #247bbf)',
        color: '#fff',
        borderRadius: 8,
        padding: '4px 12px',
        fontSize: 12,
        lineHeight: '18px',
        cursor: 'pointer',
        flex: '0 0 auto',
        font: 'inherit',
      },
      buttonDisabled: { opacity: 0.5, cursor: 'default' },
      actions: { display: 'flex', gap: 6, marginTop: 10, flexWrap: 'wrap' },
      field: {
        display: 'grid',
        gridTemplateColumns: '92px 1fr',
        gap: 8,
        alignItems: 'center',
        marginBottom: 6,
      },
      fieldLabel: { fontSize: 12, lineHeight: '18px', color: SECONDARY },
      input: {
        boxSizing: 'border-box',
        width: '100%',
        padding: '5px 8px',
        fontSize: 12,
        lineHeight: '18px',
        borderRadius: 6,
        border: BORDER,
        background: 'var(--dsw-alias-bg-base, transparent)',
        color: 'inherit',
        font: 'inherit',
      },
      muted: { fontSize: 13, lineHeight: '20px', color: SECONDARY, margin: 0 },
      hint: { fontSize: 12, lineHeight: '18px', marginTop: 24, color: SECONDARY },
      callRow: {
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '5px 0',
        fontSize: 12,
        lineHeight: '18px',
      },
      errorLine: {
        fontSize: 12,
        lineHeight: '18px',
        marginTop: 8,
        color: 'var(--dsw-alias-state-error-primary, #d1242f)',
      },
      warnLine: {
        fontSize: 12,
        lineHeight: '18px',
        marginTop: 4,
        color: 'var(--dsw-alias-state-warn-primary, #9a6700)',
      },
      hintLine: {
        fontSize: 12,
        lineHeight: '18px',
        marginTop: 6,
        color: SECONDARY,
      },
      emptyDraft: {
        fontSize: 12,
        lineHeight: '18px',
        marginTop: 2,
        color: SECONDARY,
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

    // ── 编辑表单 ─────────────────────────────────────────────────────────
    // 和宿主那边同一套规则：由 provider/model 推一个合法 id，抢先把占位符显示出来。
    function slugId(source) {
      const slug = String(source == null ? '' : source)
        .replace(/[^a-zA-Z0-9._-]/g, '-')
        .replace(/-{2,}/g, '-')
        .replace(/^[-.]+|[-.]+$/g, '')
        .slice(0, 40)
      return /[a-z0-9]/i.test(slug) ? slug : 'member'
    }

    // 顺序按「人怎么想」来：先起名、再挑 provider/model、最后才轮到 id。
    // 把 id 放第一格是有代价的——用户会把想好的名字填进第一个框，然后被 id 规则拒绝。
    const FIELDS = [
      { key: 'label', label: 'fLabel' },
      { key: 'provider', label: 'fProvider', required: true },
      { key: 'model', label: 'fModel', required: true },
      { key: 'note', label: 'fNote', hint: 'fNoteHint' },
      { key: 'id', label: 'fId', hint: 'fIdHint' },
    ]

    function MemberForm({ t, draft, providers, onChange, onSave, onCancel, saving, error }) {
      const idRaw = String(draft.id || '').trim()
      const derivedId = slugId(`${draft.provider}-${draft.model}`)
      const idBad = Boolean(idRaw) && !/^[a-zA-Z0-9._-]{1,40}$/.test(idRaw)
      const ready = Boolean(draft.provider.trim() && draft.model.trim()) && !idBad
      const known = providers.map((provider) => provider.id)
      const chosen = providers.find((provider) => provider.id === draft.provider)
      const models = chosen ? chosen.models || [] : []

      return h(
        'div',
        { style: { ...S.card, ...S.cardEditing } },
        ...FIELDS.map((field) =>
          h(
            'label',
            { key: field.key, style: S.field },
            h('span', { style: S.fieldLabel }, t(field.label) + (field.required ? ' *' : '')),
            h('input', {
              style: S.input,
              name: field.key,
              value: draft[field.key],
              spellCheck: false,
              // id 的占位符直接用「留空时会被采用的 id」，比一句说明有用。
              placeholder: field.key === 'id' ? derivedId : field.hint ? t(field.hint) : '',
              // provider / model 用 datalist：既能从已知项里挑，也不挡手填（新 provider 还没列进来时）。
              ...(field.key === 'provider' && known.length ? { list: 'fleet-providers', autoComplete: 'off' } : {}),
              ...(field.key === 'model' && models.length ? { list: 'fleet-models', autoComplete: 'off' } : {}),
              onChange: (event) => onChange(field.key, event.target.value),
            }),
          ),
        ),
        known.length
          ? h('datalist', { id: 'fleet-providers' }, ...providers.map((provider) => h('option', { key: provider.id, value: provider.id })))
          : null,
        models.length
          ? h('datalist', { id: 'fleet-models' }, ...models.map((model) => h('option', { key: model, value: model })))
          : null,
        idBad ? h('div', { style: S.errorLine }, t('idInvalid')) : h('div', { style: S.hintLine }, t('idAuto').replace('{derived}', derivedId)),
        !ready && !idBad ? h('div', { style: S.emptyDraft }, t('needProviderModel')) : null,
        h('div', { style: S.hintLine }, t('keyHint')),
        error ? h('div', { style: S.errorLine }, `${t('saveFailed')}: ${error}`) : null,
        h(
          'div',
          { style: S.actions },
          h(
            'button',
            {
              type: 'button',
              style: { ...S.buttonPrimary, ...(ready && !saving ? {} : S.buttonDisabled) },
              disabled: !ready || saving,
              onClick: onSave,
            },
            saving ? t('saving') : t('save'),
          ),
          h('button', { type: 'button', style: S.button, onClick: onCancel }, t('cancel')),
        ),
      )
    }

    // ── 页面 ─────────────────────────────────────────────────────────────
    function FleetPage({ t }) {
      const [state, setState] = React.useState({ status: 'loading', data: null, error: '' })
      const [nonce, setNonce] = React.useState(0)
      const [editing, setEditing] = React.useState(null)
      const [draft, setDraft] = React.useState({ id: '', label: '', provider: '', model: '', note: '' })
      const [saving, setSaving] = React.useState(false)
      const [saveError, setSaveError] = React.useState('')
      const [confirmId, setConfirmId] = React.useState(null)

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
      const providers = Array.isArray(data.providers) ? data.providers : []
      const knownProviders = new Set(providers.map((provider) => provider.id))
      // 目录读不到时不要乱扣帽子：空目录只是「不知道」，不是「没注册」。
      const canJudge = providers.length > 0

      // 保存：整表 POST。成功后就地更新，不等重挂——写盘会触发 loader 重新组合，
      // 这时候再发一个 GET 有可能撞上重挂的窗口期。
      const save = async (next) => {
        setSaving(true)
        setSaveError('')
        try {
          const response = await fetch(API, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ members: next }),
          })
          const payload = await response.json().catch(() => ({}))
          if (!response.ok || payload.ok === false) {
            throw new Error(payload.error || `HTTP ${response.status}`)
          }
          setState((prev) => ({
            status: 'ready',
            data: { ...(prev.data || {}), members: payload.members || [] },
            error: '',
          }))
          setEditing(null)
          setConfirmId(null)
          setDraft({ id: '', label: '', provider: '', model: '', note: '' })
        } catch (error) {
          setSaveError(String((error && error.message) || error))
        } finally {
          setSaving(false)
        }
      }

      const startNew = () => {
        setSaveError('')
        setConfirmId(null)
        setEditing('__new__')
        setDraft({ id: '', label: '', provider: '', model: '', note: '' })
      }

      const startEdit = (member) => {
        setSaveError('')
        setConfirmId(null)
        setEditing(member.id)
        setDraft({
          id: member.id || '',
          label: member.label || '',
          provider: member.provider || '',
          model: member.model || '',
          note: member.note || '',
        })
      }

      const commitDraft = () => {
        if (editing === '__new__') {
          save([...members, draft])
          return
        }
        save(members.map((member) => (member.id === editing ? { ...member, ...draft } : member)))
      }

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
        h('div', { style: S.rowMain }, h('span', { style: S.name }, main ? `${main.provider} / ${main.model}` : t('mainUnknown'))),
      )

      const cards = []
      for (const member of members) {
        if (editing === member.id) {
          cards.push(
            h(MemberForm, {
              key: member.id,
              t,
              draft,
              providers,
              saving,
              error: saveError,
              onChange: (key, value) => setDraft((prev) => ({ ...prev, [key]: value })),
              onSave: commitDraft,
              onCancel: () => {
                setEditing(null)
                setSaveError('')
              },
            }),
          )
          continue
        }

        const actions = []
        if (confirmId === member.id) {
          actions.push(h('span', { key: 'q', style: S.emptyDraft }, t('confirmPrompt')))
          actions.push(
            h(
              'button',
              {
                key: 'y',
                type: 'button',
                style: { ...S.button, color: 'var(--dsw-alias-state-error-primary, #d1242f)' },
                onClick: () => save(members.filter((row) => row.id !== member.id)),
              },
              t('confirm'),
            ),
          )
          actions.push(
            h('button', { key: 'n', type: 'button', style: S.button, onClick: () => setConfirmId(null) }, t('cancel')),
          )
        } else {
          actions.push(
            h('button', { key: 'e', type: 'button', style: S.button, onClick: () => startEdit(member) }, t('edit')),
          )
          actions.push(
            h('button', { key: 'r', type: 'button', style: S.button, onClick: () => setConfirmId(member.id) }, t('remove')),
          )
        }

        const known = knownProviders.has(member.provider)
        cards.push(
          h(
            'div',
            { key: member.id, style: S.card },
            h(
              'div',
              { style: S.rowMain },
              h('span', { style: { ...S.dot, ...(canJudge && !known ? S.dotBad : {}) } }),
              h('span', { style: S.name }, member.label),
              h('span', { style: S.mono }, member.id),
              h('span', { style: S.mono }, `${member.provider}/${member.model}`),
            ),
            member.note ? h('div', { style: S.note }, member.note) : null,
            canJudge && !known ? h('div', { style: S.warnLine }, t('providerUnknown')) : null,
            h('div', { style: S.actions }, ...actions),
          ),
        )
      }

      if (editing === '__new__') {
        cards.push(
          h(MemberForm, {
            key: '__new__',
            t,
            draft,
            providers,
            saving,
            error: saveError,
            onChange: (key, value) => setDraft((prev) => ({ ...prev, [key]: value })),
            onSave: commitDraft,
            onCancel: () => {
              setEditing(null)
              setSaveError('')
            },
          }),
        )
      }

      if (members.length === 0 && editing !== '__new__') {
        cards.push(
          h(
            'div',
            { key: '__empty__', style: S.card },
            h('p', { style: { ...S.muted, fontWeight: 600 } }, t('membersEmpty')),
            h('p', { style: S.note }, t('membersEmptyHint')),
          ),
        )
      }

      const memberSection = h(
        'div',
        { style: { marginBottom: 28 } },
        h(
          'div',
          { style: S.sectionHead },
          h('div', { style: S.sectionTitle }, t('membersTitle')),
          editing === '__new__'
            ? null
            : h('button', { type: 'button', style: S.button, onClick: startNew }, t('add')),
        ),
        ...cards,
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
          memberSection,
          h('div', { style: S.sectionTitle }, t('callsTitle')),
          h('div', { style: { marginBottom: 8 } }, callList),
          h('p', { style: S.hint }, t('hint')),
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
