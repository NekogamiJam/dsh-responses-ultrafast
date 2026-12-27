# dsh-responses-ultrafast

在 DSH 的普通会话中选择受支持的 GPT Responses 模型，再打开**推理档位**：原版界面的闪电在推理列表右上角；`dsh-claude-style` 的闪电在滑块标题右侧。底栏和模型根菜单不加入口。

**空心闪电**是标准，**实心单折闪电**是 Fast，**实心多一折闪电**是 UltraFast。每点一次，按 **标准 → Fast → UltraFast → 标准** 循环，不弹出速度菜单，也不切换推理档位。渠道只支持其中一个提速档时，跳过不可用的档位。图标会先显示目标档位，保存期间不能连续跳档；保存失败会恢复已确认的档位。

| 选择 | HTTP Responses 请求 |
| --- | --- |
| 标准 | 不覆盖渠道原有值；实际速度沿用渠道或项目默认值 |
| Fast | 默认发送 `service_tier: "fast"` |
| UltraFast | 默认发送 `service_tier: "ultrafast"` |

仅作用于所选普通会话和精确的提供商、模型 ID、Responses 地址；不替换模型、不改推理档位，也不影响标题、摘要和其他辅助流。会话在返回同一模型和渠道时恢复已选档位。设置最多保留最近 256 条非标准选择。选择只对后续请求生效，使用前请核对渠道计费；插件不为探测可用性而发送请求，也不发起自动降级重试。

## 安装

在 DSH 插件管理器中搜索 `dsh-responses-ultrafast`，或使用 `dsh plugin add dsh-responses-ultrafast`（刚发布时可以指定 `dsh-responses-ultrafast@0.2.4`）。也可添加 [GitHub Release](https://github.com/NekogamiJam/dsh-responses-ultrafast/releases) 的 `.tgz` 或本源码目录。正常会话选中已配置的 GPT Responses 路线后，打开推理档位弹层。源码安装不必运行构建；若修改 Client 源码须执行 `npm run build`，再重载插件。

本插件不属于 npm 上已有的同名近似包。如果你装过本项目的旧版工作区链接，请先停用旧链接，再安装公开版本；不要同时启用两份。

`engines.dsh` 允许 `0.3.x` 和 `0.4.x`（含预发布版），不放行 `0.5.0` 及以后的版本，也不放行 `0.5.0` 的预发布版。已在本机 DSH `0.3.0-rc.5` 和官方 `0.4.0-rc.1` 发行包上验证版本判定、Host 加载、官方目录资源及 HTTP Responses 请求；`0.4.0-rc.1` 的设置页与推理弹层已核对接口，未运行桌面界面。仅支持 pi-ai HTTP Responses 流（非 Chat Completions、Codex 登录模式、Azure 或 WebSocket）。

保留 DSH 原生推理弹层的主题使用同一个入口。重绘弹层的主题需要提供可识别的挂载点：推理按钮的 `aria-controls` 指向带 `data-dsh-reasoning-surface` 的弹层，弹层内用 `data-dsh-reasoning-actions` 标记其标题操作区。闪电继承操作区的文字颜色，不增加标题高度。现有 `dsh-claude-style` 用一小段定位兼容共用同一控件，并沿用推理标题的文字颜色，无需改主题。其余无法确认归属的弹层不显示闪电。

## 官方默认与渠道覆盖

插件启用后即从 [OpenAI 官方定价页](https://developers.openai.com/api/docs/pricing)同步 Fast / UltraFast 的 GPT 模型 ID；正常每 6 小时刷新，失败后每 15 分钟重试。读取失败时保留最近一次成功目录；从未同步成功时使用随包附带的官方快照。页面显示来源和核对时间。同步只请求公开文档，不向 OpenAI 发送模型请求、密钥、模型选择或渠道信息。

官方档位按完整模型 ID 应用于所有已配置的 GPT HTTP Responses 渠道，包括 Muze 和其他兼容端点。识别 `openai/` 命名空间，不会模糊匹配别名、日期后缀或自定义后缀。官方目录只说明 OpenAI 提供的能力，不能证明中转渠道支持同样的档位或计费。渠道自行命名的 GPT 模型可以手动加入其覆盖规则。

打开 **插件 → Responses 提速模式 → 模型速度档位**，选择渠道和模型，设为 **跟随官方 / 仅标准 / 仅 Fast / 仅 UltraFast / Fast + UltraFast**，再点 **保存**。**恢复默认**经确认后清除全部渠道覆盖和未保存草稿；没有覆盖的模型重新跟随最新可用目录。恢复默认是档位规则重置，不会删除会话的历史速度选择。若渠道地址变了，旧地址的覆盖不会自动用到新地址。

已有覆盖继续生效。若渠道使用不同的线上值，可在插件 Config 的 `routes` 中为 `provider`、`model`、`baseURL` 填指定值，例如 `fast: priority`；页面保留原有的非默认线上值，但不修改它们。配置中不应放密钥。

如果请求报档位不可用，请切回标准并核对模型与渠道权限，不要用重复计费请求来排查。

## 开发与交互依据

`npm run check` 检查 Client 构建与语法；`npm test` 运行离线测试。DSH 当前 pi-ai 适配层不下传 `samplingParams`，本插件在已匹配的推理流内仅补写 HTTP JSON `service_tier`，不读取凭据或记录请求正文。图标为独立 SVG，继承周围文字颜色。
