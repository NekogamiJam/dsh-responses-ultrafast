# dsh-responses-ultrafast

在 DSH 普通会话中选择受支持的 GPT HTTP Responses 模型，打开**推理档位**，点击闪电。原版界面的闪电在推理列表右上角，`dsh-claude-style` 的闪电在滑块标题右侧。

**空心闪电**是标准，**实心单折闪电**是 Fast，**实心多一折闪电**是 UltraFast。轮次运行中也可以点击闪电，每次切到下一档，跳过当前规则未启用的档位。保存期间可继续点，图标立即显示目标档位。已经提交的写入可能先完成，尚未提交的切换只保留最后一个目标。保存失败时恢复到最后确认的档位。

| 档位 | HTTP Responses 请求 |
| --- | --- |
| 标准 | 按原请求发送，保留原有 `service_tier` 设置 |
| Fast | 默认发送 `service_tier: "fast"` |
| UltraFast | 默认发送 `service_tier: "ultrafast"` |

每次模型调用开始时读取已生效的档位。比如在模型执行工具时切到 Fast，保存成功后开始的下一次模型调用会使用 Fast，无论它属于本轮还是下一轮；已经开始的调用保持原档位。

新建会话或切换模型、渠道后，从 Standard 开始；切回之前用过的模型也一样。继续使用同一模型、修改推理档位或重新打开原会话时，保留已确认的速度选择。若原档位已不可用或渠道请求值已变，显示 Standard。插件最多保留最近 256 条提速选择。升级后，无法确认仍属于当前模型选择的旧记录会回到 Standard。

在 **DSH 桌面或 Web 的普通会话**中，也可输入 `/fast` 或 `/ultrafast` 开启对应档位；同一个命令再输入一次就回到 Standard。从 Fast 输入 `/ultrafast` 直接切到 UltraFast。命令和闪电共用同一选择，且只改变当前会话。目标档位不可用时，命令会提示并保留原档位。命令本身不会发出模型请求。

在插件设置页开启并保存**允许父代理指定子代理速度**（默认关闭）后，支持模型选择的本地 `subagent` 工具可在显式指定 `provider` 和 `model` 时传入 `speed: "standard"`、`"fast"` 或 `"ultrafast"`。原有模型授权仍然生效。省略 `speed` 或传 `""` 都按原生方式派发；指定 `standard` 则沿用渠道原有请求行为。Fast 或 UltraFast 只作用于这次启动的子代理，从首个请求起生效；子代理切换模型、结束本次运行或关闭开关后不再应用该选择。`subagent_fork` 保持原样。

提速前请核对渠道计费；若渠道拒绝所选档位，请切回标准并核对模型和渠道权限。

## 安装与兼容

在 DSH 插件管理器中输入 `dsh-responses-ultrafast` 安装，或运行 `dsh plugin add dsh-responses-ultrafast`。刚发布的版本可用 `dsh-responses-ultrafast@<版本号>` 指定，也可使用 [GitHub Release](https://github.com/NekogamiJam/dsh-responses-ultrafast/releases) 的 `.tgz` 安装包。

DSH 版本要求为 `>=0.3.0-0 <0.5.0-0`，包含 0.3 和 0.4 系列的预发布版。发布流程对 npm 上所有符合此范围的 DSH 版本运行兼容测试。插件适用于通过 pi-ai 使用 OpenAI Responses 接口和 HTTP/SSE 传输的渠道。

## 官方目录与渠道覆盖

插件从 [OpenAI 公开定价页](https://developers.openai.com/api/docs/pricing)同步提速模型目录。同步请求只访问公开文档，不携带渠道密钥或会话内容。正常每 6 小时刷新，失败后每 15 分钟重试；失败时沿用最近可用的目录，没有可用缓存时使用随插件附带的快照。设置页显示目录来源和核对时间。

官方匹配忽略大小写和开头的 `openai/`，其余部分按完整模型 ID 匹配。第三方渠道的支持情况和费用以渠道为准。

打开 **插件 → Responses 提速模式 → 模型速度档位**，选择渠道，为其当前 Responses 地址设置覆盖，再点**保存**。列表里没有目标模型时，可以输入完整的 GPT 模型 ID，将它加入列表后选择档位并保存；模型本身仍在 DSH 的模型设置里配置。

- **跟随官方目录**：保存时移除此模型在当前渠道和地址的覆盖。目录列出至少一个提速档时才显示闪电。
- **关闭插件提速**：隐藏闪电，请求沿用渠道设置。
- **启用 Fast**、**启用 UltraFast**或**启用 Fast 和 UltraFast**：闪电在标准和已启用的档位之间切换。
- **恢复官方默认**：清除全部渠道和地址的覆盖规则，并丢弃未保存的更改。会话档位记录会保留；恢复后的目录仍支持原档位且请求值一致时，原选择可再次生效。

如果渠道使用自定义 `service_tier` 值，可在插件配置的 `routes` 中用 `provider`、`model` 和 `baseURL` 指定覆盖目标，例如用 `fast: priority` 设置 Fast 的请求值。页面会显示启用档位的自定义请求值。取消启用某个提速档时，可能一并移除该档的自定义请求值。

## 主题接入与开发

使用 DSH 原生推理弹层的主题可直接显示闪电。自绘推理弹层的主题可将推理按钮的 `aria-controls` 指向带 `data-dsh-reasoning-surface` 的弹层，再用 `data-dsh-reasoning-actions` 标记标题操作区。闪电继承操作区文字颜色，不增加标题高度。`dsh-claude-style` 已有专用定位，闪电跟随推理标题的文字颜色。

修改客户端源码后，运行 `npm run build` 生成客户端，再重载插件。`npm run check` 检查构建产物和语法，`npm test` 运行离线测试。
