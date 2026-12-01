# drama-creative-intelligence v9.1.0

导演级与作者级的影视创作智能。从一句话、授权原著、剧本、分镜或成片出发，创作、续写、改编、修复或生产 AI 漫剧、动画、短剧、剧集、广告与电影；以统一数据契约、24 个确定性硬门禁和可执行的适配器运行时，把导演决策完整传递、执行并验收。

## 这是什么

入口是 `SKILL.md`（常驻）。`references/` 五份手册按任务按需加载；`schemas/` 是数据契约、门禁目录与档位判据的唯一事实来源；`runtime/` 是零依赖（Node ≥ 18）的最小运行实现：验证器与生产适配器。

| 文件 | 作用 |
|---|---|
| `SKILL.md` | 判断的宪法 + 记忆档位 + 生产/验收原则（常驻） |
| `references/creative-direction.md` | 故事因果、原创性证据、人物弧线、视觉概念体系、电影语言、规格与剪辑（按需） |
| `references/memory-continuity.md` | 档位表、六类真相、Snapshot、连续性图谱、变化传播（按需） |
| `references/production-adapters.md` | 能力档案、八步生命周期、内置适配器与恢复规则（按需） |
| `references/quality-gates.md` | 软硬门禁、四态、质量链与独立审查（按需） |
| `references/presentation.md` | 派生展示：提案、Lookbook、deck（按需） |
| `schemas/dci.schema.json` | 数据契约（dci/9.1，契约方言 dci-schema-subset）：Project → … → Snapshot 全实体 |
| `schemas/gates.json` | 门禁目录：每个硬门禁指向同名验证器 |
| `schemas/tier-rule.json` | 档位判据（T0/T1/T2）与按需模块 |
| `runtime/dci.mjs` | 命令行：validate · tier · gates · profiles · task |
| `runtime/validate.mjs` | 24 个硬门禁验证器与迷你 Schema 校验（仅支持方言内关键字，其余在加载阶段报错） |
| `runtime/production.mjs` | 生产生命周期：预检、预览、授权、执行、收集、检查 |
| `runtime/profiles.json` | 内置 Capability Profile（Adapter Registry 的数据入口） |
| `runtime/adapters/registry.mjs` | 适配器注册表与档案合并 |
| `runtime/adapters/common.mjs` | 错误分类、图像头解析、ffmpeg 探测 |
| `runtime/adapters/openai-image.mjs` | OpenAI 兼容图像适配器 |
| `runtime/adapters/ffmpeg-render.mjs` | 本机 ffmpeg 拼接渲染适配器 |
| `runtime/adapters/handoff.mjs` | manual-handoff 与 dry-run |
| `package.json` | 运行时入口与 Node 版本要求 |
| `.env.example` | 凭据与二进制路径的环境变量名（不含任何密钥） |
| `LICENSE` | Apache-2.0 |

本包不含测试、样本与审计材料；它们在单独的开发验证包中，正式包不依赖它们。

## 记录面分级

创作契约里定一次档：`T0 单条 · T1 短系列 · T2 连续`，判据只有集数、场景数、总时长三个数（`schemas/tier-rule.json`，由 `dci tier` 与门禁 H04 执行）。T0 不建图谱、承诺账、Snapshot 链与全字段镜头卡；T1 要求全字段镜头卡、视觉概念体系与原创性档案；T2 全量记录。任何档位都不省略：身份锚点 · 当前 STATE · 已声明的变化 · 未检查媒体的 UNVERIFIED 标记。

## 快速使用

```
node runtime/dci.mjs validate project.json
node runtime/dci.mjs capabilities        # 各模态的设计/执行/验证真实状态
node runtime/dci.mjs task preflight project.json TASK-1
node runtime/dci.mjs task preview project.json TASK-1
node runtime/dci.mjs task authorize project.json TASK-1 --by 导演 --cost-cap 0.04   # 成本未知另加 --accept-unknown-cost
node runtime/dci.mjs task execute project.json TASK-1
node runtime/dci.mjs task inspect project.json TASK-1
```

## 许可

Apache-2.0，见 `LICENSE`。
