# Drama Creative Intelligence · v9.4.2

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

Schema 的 `$id` 指向 Git tag `v9.4.2` 下的版本化路径：`https://raw.githubusercontent.com/cpikeo/drama-creative-intelligence/v9.4.2/schemas/dci.schema.json`。**该 tag 推送之前，此 Raw 地址不可访问，请使用本地文件路径**；tag 推送后（`git ls-remote --tags origin` 可见，Raw 地址返回 200），方可用该 URL 引用。不得用旧版本（如 `v9.3.0`）的地址承载本版 Schema。Schema 只验证字段、格式、条件必填与数量下限，不证明引用存在、来源真实、因果成立或原创性。

复杂度模块开启后，对应记录数组不得为空，场景须写 `timelineId` / `locationId`（由 Schema 强制）；但这些 ID **是否指向已声明记录**、时间线是否有场景归属、群像成员 `characterId` 是否重复，JSON Schema 无法验证，由 H03 的确定性验证执行。

**多空间验证边界**（定义只在 `references/memory-continuity.md` §4–§5，此处不重述）：Schema 管字段与数量；H02 管 LOC ID 唯一；H03 管空间归属与拓扑的跨对象一致；H17 管图谱边自身合法；S04 管空间叙事与镜头调度语义。**包内没有任何可执行验证器**。多空间不要求 `graph`，也不要求 SC/SH 的 `locatedIn` 边。

跨对象规则（ID 唯一、引用完整、状态转换、因果图、镜头接缝、验证者独立）由宿主验证器或独立开发侧验证器执行；语义质量须独立审查；媒体须真实观看、聆听或测量。**任何未实际执行的检查都应报告 UNVERIFIED，而不是 PASS。** 详见 `references/quality-gates.md`。

## 生产能力

宿主是否具备图像、视频、声音、剪辑能力，由宿主决定。没有连接器时，技能包输出可交接的任务规格并报告 BLOCK，不虚构任务 ID 或生成结果。详见 `references/production-orchestration.md`。

## 9.4.2 兼容性

数据版本仍为 `dci/9.3`：`dci.schema.json` 的字段、枚举、结构与条件**均未改变**（只补说明性 `description`），属补丁升级。

- **撤销一项自相矛盾的约束**：9.4.1 的 H03 要求“每个已声明地点均有场景归属”，会阻断按 `memory-continuity.md` §4 登记的未呈现/未知空间，以及仅作拓扑邻接的地点。现仅要求至少两个不同 LOC 被场景引用，已声明但暂无场景的 LOC 合法。**只放宽：9.4.1 已通过的数据不会因此失败。**
- 明示（非新规则）：SC/SH 的 `locatedIn` 边，`scope` 不豁免与 `scenes[].locationId` 的一致；实体（CHAR/PROP/AST）的 `locatedIn` 按各自 scope 与事件判断。
- 明示：`entries` / `exits` 无信息时省略字段，不写空数组（Schema 的 `minItems: 1` 未变）。
- `tier-rule.json` 的 `schemaFields` 补齐与 Schema 条件一致的 `scenes`；multiSpace 说明补写“至少两个场景”。
- 门禁 ID 与数量不变（24 硬 + 9 软）。

迁移：无需改动任何数据。

## 9.4.1 兼容性

数据版本仍为 `dci/9.3`（**字段形态未变，不新增字段**），只收紧条件并统一契约表述，属补丁升级。

- `locations[].adjacentTo` 含重复项的数据不再通过 Schema（`uniqueItems`）。
- `locations[].regions[]` 中 `status: "inferred"` 的区域必须写 `note`（推断依据）；`visible` / `unknown` 不要求。
- H03 的 `adjacentTo` 校验（引用存在、无自指、无重复、双向一致）与 `locationId` 引用校验，在数据存在时即适用，不再只在 multiSpace 开启后适用；仍**不要求**未开启 multiSpace 的项目填写任何空间字段。
- 不变：multiSpace 开启不要求 `graph`，SC/SH 的 `locatedIn` 边仍是合法的可选写法，不存在不判失败；已存在时必须与 `scenes[].locationId`（SH 经 `sceneId`）一致。
- 门禁 ID 与数量不变（24 硬 + 9 软）：H03 边界改正（空间语义归 S04，不归 S03）；H02 明确承担 LOC ID 唯一；H11 明确位置类资产的空间判据；H17 明确无图谱或空图谱时不适用，并不重复 H03 的 SC/SH 一致性；S04 扩展为镜头职责与空间语义（语义审查，非硬门禁）。

迁移：9.4.0 数据只需去除 `adjacentTo` 重复项，并为 `inferred` 区域补写依据；其余无需改动。

## 9.4.0 兼容性

数据版本仍为 `dci/9.3`（字段形态未变），**只收紧通过条件**。下列 9.3 数据在 9.4 下不再通过：

- 模块已在 `project.complexity` 开启，但对应数组为空：`timelines`（需 ≥ 2）、`holdings`、`perspectives`、`promises`、`changes`、`decisions`、`capabilities`、`knowledge`（群像）各需 ≥ 1。
- 开启多时间线 / 多空间，但场景缺 `timelineId` / `locationId`，或场景数 < 2。
- 开启群像，但没有 `scenes`。
- T1/T2 的 `episodes`、`events` 为空数组；T2 的 `snapshots`、`facts`、`graph.edges` 为空数组。
- H03：引用不存在的时间线或地点、时间线无场景归属（9.4.2 起，“地点无场景归属”不再是失败条件）、`adjacentTo` 单向、群像成员 `characterId` 重复或议程重复。
- H22 的 `addOns` 不再含 `semantic`；来源真实性与独立核验归 S01（门禁 ID 与数量不变，仍为 24 硬 + 9 软）。

模块关闭的项目不受上述模块约束影响。v9.3 已修复的 A 级人物关系、`pressure.drives` 五项、原创性 `comparisons` 与反事实结构保持不变。

## 许可

Apache-2.0，见 `LICENSE`。
