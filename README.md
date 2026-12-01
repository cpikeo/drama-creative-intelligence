# Drama Creative Intelligence · v9.3.0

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

Schema 的 `$id` 指向 Git tag `v9.3.0` 下的版本化路径；该 tag 发布前，请使用本地文件路径，不要依赖该地址可访问。Schema 只验证字段与格式，不证明来源真实、因果成立或原创性。

跨对象规则（ID 唯一、引用完整、状态转换、因果图、镜头接缝、验证者独立）由宿主验证器或独立开发侧验证器执行；语义质量须独立审查；媒体须真实观看、聆听或测量。**任何未实际执行的检查都应报告 UNVERIFIED，而不是 PASS。** 详见 `references/quality-gates.md`。

## 生产能力

宿主是否具备图像、视频、声音、剪辑能力，由宿主决定。没有连接器时，技能包输出可交接的任务规格并报告 BLOCK，不虚构任务 ID 或生成结果。详见 `references/production-orchestration.md`。

## 许可

Apache-2.0，见 `LICENSE`。
