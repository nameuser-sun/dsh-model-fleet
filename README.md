# dsh-model-fleet

一个 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 插件：**一主多副**。

你只跟主模型说话。主模型能自己做的事自己做；只有它确实办不到的那一步，才会交给副模型，
然后**由主模型把结果整合成自己的话汇报给你**——不是转述「另一个模型说……」。

## 它解决什么

一个模型不可能什么都会：有的看不了图，有的便宜适合干粗活，有的写代码更好。
换模型要重开会话、丢上下文；让主模型「假装」能做只会得到幻觉。

这个插件把「换一个模型」变成主模型手里的一个工具调用：单点、可取消、有记账。

## 装

```sh
dsh plugin --profile <你的 profile> add dsh-model-fleet
```

或者在 Web GUI：**设置 → 插件 → 添加插件 → npm 包**，填 `dsh-model-fleet`。

装好后左侧导航出现「模型编队」，里面能看到主模型、成员表、最近的委派记录——**并且可以在这里
直接加、改、删副模型**。

## 配

两种方式，改的是同一份东西。

**1. 面板里点**：「模型编队」→「添加成员」，填 provider / model，保存。写回的是 profile 的
Cordis patch，跟手改 YAML 完全等价。

**2. 手改 profile 的 `cordis.patch.yml`**：加一个副模型 = 加一行 `provider`/`model`，不改代码。

```yaml
- id: model-fleet
  config:
    members:
      - id: glm                 # 主模型调用时用的名字，不填则由 provider/model 生成
        label: GLM 视觉副手      # 面板和名册里显示的名字
        provider: zhipu         # 必须已经由某个 llm 适配器注册好
        model: glm-5.3-flash
        note: 看图、读长文档、把杂乱信息整理成结构化结论
      - id: cheap
        provider: zhipu-free
        model: glm-4.7-flash
        note: 便宜的粗活：格式转换、批量改写
        maxTokens: 2048
        temperature: 0.3
```

> 覆盖时 `members` 要**整个重写**：匹配到同一个 id 的配置是整体替换，不是逐字段合并。

`provider` 从哪来？就是 `llm-pi-ai` 那类适配器插件里配的那些，例如：

```yaml
- id: llm-pi-ai
  config:
    providers:
      zhipu:
        apiKeyEnv: ZHIPU_API_KEY
        api: openai-completions
        baseURL: https://open.bigmodel.cn/api/coding/paas/v4
        models:
          - id: glm-5.3-flash
```

## API key 在哪

**不在成员表里，也不该在。** key 属于 provider（一个 endpoint 一把钥匙），不属于成员：

```yaml
zhipu:                        # ← 一个 provider
  apiKeyEnv: ZHIPU_API_KEY    # ← 只是引用名，不是密钥本身
  models:
    - id: glm-5.3-flash       # ← 两个模型共用上面那一把 key
    - id: glm-5.3-flashx
```

密钥值存在 DSH 的凭据存储里，配置文件里只有引用名。所以：

- **配 provider（含 key）**：设置里的模型页，或者直接编辑 `llm-pi-ai` 的 `providers`。
- **在编队里加人**：只填 provider 的名字。面板会把它做成候选列表，不用背。
- **成员卡标红「这个 provider 没有注册」**：说明你填的名字没有对应的 provider，调用会失败——
  不是 key 错了，是 provider 没配。

如果每个成员各带一个 key 字段，同一把 key 会在 patch 里出现 N 份明文，改一次要改 N 处。
这也是为什么插件自己没有密钥输入框。

### 成员字段

| 字段 | 默认 | 含义 |
|---|---|---|
| `id` | 由 provider/model 生成 | 主模型调用时用的名字，只用 ASCII（`a-z 0-9 . _ -`，≤40）；留空自动生成 |
| `label` | `provider/model` | 展示名 |
| `provider` | 必填 | 已注册的 llm provider |
| `model` | 必填 | 该 provider 下的模型 id |
| `note` | `''` | 一行能力说明，进名册也进面板 |
| `maxTokens` | `4096` | 单次委派的输出上限 |
| `timeoutMs` | `180000` | 超时后取消 |
| `temperature` | 不传 | 该请求的温度 |
| `reasoningEffort` | 不传 | 该 provider 支持的思考档位 |

## 主模型怎么用它

插件会往系统提示词里注入一段名册，告诉主模型：**能自己做的别委派**；
真要委派时用 `ask_member`：

| 参数 | 必填 | 含义 |
|---|---|---|
| `member` | 是 | 成员 id |
| `task` | 是 | 这一步要什么，一句话，别塞整个计划 |
| `context` | 否 | 这一步需要读的材料 |

返回 `text` 加 token 用量与耗时。失败会带上成员 id 和原因。

## 设计取舍（为什么是这样）

- **不用 `llm/stream` 拦路改道。** 那种做法能让「换模型」对会话完全透明，但会破坏
  「模型可见 ⟺ 已记录」这条不变式，KV cache 和审计都跟着坏。这里走的是显式工具调用：
  模型知道自己委派了，日志里有这一笔。
- **委派不进会话 token 记账。** `ctx.llm.stream` 是直接调用，绕过了会话计量，所以插件
  自己记一份调用台账（只在内存里）。会话日志才是真相来源，插件不往里写新事件类型。
- **成员表在配置里，不在插件自己的 JSON 文件里。** 面板写入走 DSH 的 `configEditor` 服务，
  落到 profile 的 Cordis patch——和手改 YAML 是同一份数据，所以永远只有一个真相来源。
  插件没有自己的存储文件。
- **面板写盘后靠 loader 重新组合。** 没有「插件内存里的设置覆盖配置文件」这种双轨制。
- **不改工具集就能扩展。** 加模型是加配置；真要接绘图/语音这种非聊天能力，才需要写
  driver（见下）。

## 边界

- **只管文本输入输出。** 图像生成、TTS 走不到 `ctx.llm.stream` 上——它没有 image 输出
  块。这类能力需要单独的 driver，属于后续版本。
- **不做自动降级。** 主模型不会因为调用失败就默默换一个模型重试；失败会作为错误返回，
  由主模型决定怎么办。
- **台账是进程内的。** 重启清空，面板上的「最近委派」只是本进程发生过什么。
- **面板不能改 `maxTokens` / `temperature` 这些高级字段。** 表单只管 id、名称、provider、
  model、说明；其余字段编辑时会原样保留，想改就手写 YAML。

## 兼容性

`engines.dsh: >=0.2.1-rc.1 <0.3.0-0`

这个范围是**故意窄**的。DSH 0.3 会有破坏性改动，让它明确装不上，比装上再崩好。
注意 `^0.2.0-rc.1` 这类写法**不匹配** `0.2.1-rc.3`——预发布版本的 semver 规则里，
range 里的预发布标识只在同一 `major.minor.patch` 上生效。

## 开发

不需要构建。`lib/client.js` 是手写的 `window.__ModuleLoader__.load` 工厂，宿主直接读它。

```sh
npm test        # 两套不依赖 DSH 的冒烟测试
```

`test/host.test.mjs` 用假的 ctx 跑 `apply()`：配置规整、工具 schema 落在 harness 支持的
子集里、委派循环、名册文本、路由鉴权、写入校验、缺服务/集成抛错时不外溢。
`test/client.test.mjs` 用迷你 React 跑 client bundle：bundle id、中英字典键对齐、
两个 slot 注册、图标尺寸、页面正常/空/错误三态、以及加改删的整条交互。

本地装了之后，改 `lib/` 里的文件需要重启 DSH 才会加载新的 JS 模块代——**改配置不用**，
profile 的 patch 层是热生效的。

## License

MIT
