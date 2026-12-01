# Drama Creative Intelligence · v9.4.0

导演级与作者级的影视创作智能 Skill：强化原创机制、戏剧因果、人物弧线、电影语言、视觉艺术指导、世界连续性与跨集记忆。

这是**创作智能技能包**，不是影视制作系统、Agent 平台或运行时框架。包内**没有可执行代码**。

## 包结构

```
drama-creative-intelligence/
├── SKILL.md                          常驻：核心行为、判断宪法、加载路由
├── README.md                         本文件：使用方法与结构
├── LICENSE                           Apache-2.0
├── references/                       按任务按需读取
│   ├── creative-direction.md         原创、故事因果、人物、电影语言、视觉艺术指导
│   ├── memory-continuity.md          档位与复杂度模块、六类真相、Snapshot、图谱、变化传播
│   ├── production-orchestration.md   生产编排方法与能力契约（非执行实现）
│   ├── quality-gates.md              四种检查能力、四态、门禁读法、独立审查
│   └── presentation.md               派生展示：提案、Lookbook、deck
└── schemas/
    ├── dci.schema.json               数据契约（JSON Schema Draft 2020-12）
    ├── gates.json                    门禁目录（24 硬 + 9 软）
    └── tier-rule.json                档位判据与复杂度触发模块
```

## 安装与使用

1. 将整个目录放入宿主的 Skill 目录。宿主加载 `SKILL.md`；`references/` 按任务读取。
2. 直接向 AI 提出创作任务：一句话创意、反套路改写、多集因果设计、人物弧线、分镜与动作设计、视觉概念与 Lookdev、跨集连续性与局部修改。
3. 需要结构化记录时，让 AI 按 `schemas/dci.schema.json` 输出项目数据。

## 验证你的项目数据

包内不含验证器。结构校验请使用任一支持 Draft 2020-12 的标准工具，**并启用 `format` 断言**，例如：

```
npx ajv-cli validate --spec=draft2020 -c ajv-formats -s schemas/dci.schema.json -d project.json
```

Schema 的 `$id` 指向 Git tag `v9.4.0` 下的版本化路径：`https://raw.githubusercontent.com/cpikeo/drama-creative-intelligence/v9.4.0/schemas/dci.schema.json`。**该 tag 推送之前，此 Raw 地址不可访问，请使用本地文件路径**；tag 推送后（`git ls-remote --tags origin` 可见，Raw 地址返回 200），方可用该 URL 引用。不得用旧版本（如 `v9.3.0`）的地址承载本版 Schema。Schema 只验证字段、格式、条件必填与数量下限，不证明引用存在、来源真实、因果成立或原创性。

复杂度模块开启后，对应记录数组不得为空，场景须写 `timelineId` / `locationId`（由 Schema 强制）；但这些 ID **是否指向已声明记录**、时间线与地点是否有场景归属、群像成员 `characterId` 是否重复，JSON Schema 无法验证，由 H03 的确定性验证执行。

跨对象规则（ID 唯一、引用完整、状态转换、因果图、镜头接缝、验证者独立）由宿主验证器或独立开发侧验证器执行；语义质量须独立审查；媒体须真实观看、聆听或测量。**任何未实际执行的检查都应报告 UNVERIFIED，而不是 PASS。** 详见 `references/quality-gates.md`。

## 生产能力

宿主是否具备图像、视频、声音、剪辑能力，由宿主决定。没有连接器时，技能包输出可交接的任务规格并报告 BLOCK，不虚构任务 ID 或生成结果。详见 `references/production-orchestration.md`。

## 9.4.0 兼容性

数据版本仍为 `dci/9.3`（字段形态未变），**只收紧通过条件**。下列 9.3 数据在 9.4 下不再通过：

- 模块已在 `project.complexity` 开启，但对应数组为空：`timelines`（需 ≥ 2）、`holdings`、`perspectives`、`promises`、`changes`、`decisions`、`capabilities`、`knowledge`（群像）各需 ≥ 1。
- 开启多时间线 / 多空间，但场景缺 `timelineId` / `locationId`，或场景数 < 2。
- 开启群像，但没有 `scenes`。
- T1/T2 的 `episodes`、`events` 为空数组；T2 的 `snapshots`、`facts`、`graph.edges` 为空数组。
- H03：引用不存在的时间线或地点、时间线或地点无场景归属、`adjacentTo` 单向、群像成员 `characterId` 重复或议程重复。
- H22 的 `addOns` 不再含 `semantic`；来源真实性与独立核验归 S01（门禁 ID 与数量不变，仍为 24 硬 + 9 软）。

模块关闭的项目不受上述模块约束影响。v9.3 已修复的 A 级人物关系、`pressure.drives` 五项、原创性 `comparisons` 与反事实结构保持不变。

## 许可

Apache-2.0，见 `LICENSE`。
