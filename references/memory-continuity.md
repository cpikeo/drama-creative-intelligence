# 记忆与连续性协议：存储、读取、传播

SKILL 定义六类真相、档位判据与 DEC 标准；本文件只写怎么存、怎么读、怎么传播。事实只写一次；Context 只加载解决当前决定所需的节点。机器可校验的字段以 `schemas/dci.schema.json` 为准。

## 1｜档位与记录面

档位判据只看集数、场景数、总时长（`schemas/tier-rule.json`）。**缺本档「必存」即未完成；本档「免记」整节省略；「按需模块」在触发条件出现时开启，与档位无关。**

| 档 | 免记（相对 T2） | 必存 |
|---|---|---|
| **T0** | 图谱、承诺账、Snapshot 链、道具持有链、Bibles | 创作契约（含档位与依据）· 事实清单 `FS-nn`（代替图谱）· 身份与关键道具锚点 · 未决（HYPOTHESIS）· 镜头卡（接缝一行式）· QA 与生产追踪 · 对白（含 voiceId）· 变化记录四段简式 |
| **T1** | 各集 Snapshot 链、六段全式 | T0 全部 + Canon · Bible（只写本集消费字段）· 资产与 LOCK · INTENT · 光态与时间 · 图谱（只写本集引用的节点与边）· 上一集出去压力→下一集前因（逐条引用 ID） |
| **T2** | 无 | 全量：契约、Bibles、Canon、承诺账、图谱、各集 Snapshot + Diff、六段全式 CHG |

**按需模块（任何档位）**

| 触发 | 开启 |
|---|---|
| 任一跨集 PROMISE | 承诺账：`PROMISE · 埋设位置 · 计划回收集 · 当前状态` |
| 任一 retcon | DEC + CHG，列出受影响下游 |
| 多媒介交付 | 能力声明 + 分模态生产追踪 |
| 跨会话恢复 | 恢复点：先读追踪表，收集已提交结果，不重投 |

**升档**：仅当集数、场景数或总时长越过判据时发生，只升不降，只补新档必存项，不回填历史，记 DEC。**降档不存在**；项目收缩时保留已有记录。

## 2｜世界、状态与证据

- **World State** 十类节点：时间/时代、地点/空间、势力、规则、资源、事件、关系、角色、道具、环境；只保留会影响行动、风险、信息、画面、声音或后续因果的字段。含**地理与空间拓扑**（入口、出口、遮挡、方位）。
- **空间三档**：visible · inferred · unknown；unknown 不为镜头方便而虚构（schema `asset.space`）。
- **知识状态**：`knows / believes` 区分角色知识与观众认知；行为不得超出人物当前知识。
- **物品**：数量、位置、归属、持有链与变化；跨镜动作阶段、位置、持物、光态是 STATE。
- **证据**：`ID · 类型（USER/CANON/HISTORY/MEDIA/QA/HYPOTHESIS）· 来源定位 · 置信 · 可支持/不可支持的用途`。
- **视点时间**：闪回、梦境、想象是视点，不写 State；其中信息进入相关 knows 边与 PROMISE，除非剧情已确立其真实发生。
- **冲突**：先判类型与来源——状态变化、信息误导、主观画面、retcon 还是错误；不以新 prompt 覆盖旧 Canon。

## 3｜Snapshot 与 Snapshot Diff

**T2** 每集开头读入上集 Snapshot，结尾写出下集的 Snapshot：`前因 · 状态 · 本集变化 · 后果 · 未决`，并附 **Snapshot Diff**（schema `Snapshot.diff = {added, changed, removed}`，只列新增、改变、移除的节点、边与 PROMISE 状态）。**T1** 不维护 Snapshot 链，但下一集的“前因”必须逐条引用上一集出去压力的 ID（即 Snapshot 的前因一栏）。**T0** 用 `FS-nn` 当前事实清单代替。无论哪档，**前因逐条引用上集出去压力的 ID**，接不上即断集。

状态表（每集一张，关键帧与视频规格的唯一光态源）：`SC/SH · 故事时间 · 距上场 · LOC · 光态 · 备注`。光态变化即 STATE 变化；规格按行引用，不另写自由文本光态。

## 4｜Continuity Graph（可追溯关系图）

- **节点**：`CHAR · LOC · PROP · EVENT · REL · PROM · ASSET · SC · SH · MEDIA`；**操作 ID**：`LOCK · GEN · CUT · DEC · CHG · TASK · QA · EDGE · FS · DLG`（不入图谱节点）。ID 指同一实体，润色不换 ID；拆并时记录替代关系。
- **边**：`causes · changes · limits · enables · knows · believes · holds · owes · promises · fulfills · contradicts · precedes · correlates`。`causes` 必须写 `mechanism`；`precedes`（仅时间先后）与 `correlates`（仅相关）不得冒充因果。端点类型受约束（如 `knows` 起点必为 CHAR，`owes` 两端必为 CHAR，`holds` 终点为 PROP/ASSET），由 H17 检查；T2 中每个声明了前因的 EVENT 必须有对应 `causes` 边（H23）。每边带来源、前后状态、生效范围与观众是否已知：`EDGE-ID: 起点 — 动词 → 终点 | 来源 | 前后状态 | 生效范围 | 观众已知？`
- **可追溯**：角色、场景、道具、资产、事件、镜头、媒体之间的关系必须可由 ID 反查（shot→asset、task→shot、media→task、QA→media）。
- **剧本定稿同步写图谱增量；写场前反查**：① 角色 knows/believes；② holds/owes；③ 相关 PROMISE；④ LOC/PROP 当前状态。结论写入镜头卡“连续性依据”。镜头依据须覆盖该镜全部对白的依据。

## 5｜变化与传播

变化记录：T2 六段全式 `CHG · 变化前 · 触发事件 · 代价或结果 · 变化后 · 生效范围 · 下游影响`；T0/T1 四段简式 `变化前 · 触发 · 变化后 · 生效范围`。无触发与生效范围的变化不成立。

**切片加载**：当前任务 → 相关 CANON 与 INTENT → 上集 Snapshot → 相关角色与资产 → 图谱邻接 → 未兑现 PROMISE → 当前媒体。证据足以判断时即停止扩展。

| 变化源 | 至少重查 |
|---|---|
| CANON、规则、动机/关系、信息权限 | Snapshot、剧本与状态、信息释放、声音、媒体 |
| 美学锚点或 INTENT | 按旧锚点比对过的全部媒体、规格、QA |
| DNA、资产身份、LOCK、环境状态 | 相关变体、关键帧、prompt、参考、TTS、后续镜与媒体 |
| 场景行动、对白、画内文字、声音 | 分镜、关键帧、视频、TTS、字幕、剪辑 |
| 镜头边界、时长、构图 | 关键帧、视频规格、参考、剪辑续接 |
| prompt、模型、参考、参数 | 预览、未运行任务（授权失效）、相关媒体 |

**范围计算**：沿图谱与引用从变化 ID 向下游遍历得到**候选**；每个候选判为 `Re-read / Edit / Regenerate / 无需动作`，不按类别整批标记；枢纽节点（PROM、人物名）不沿其扩展，除非状态或回收条件变化。执行按 `Re-read → Re-plan → Reuse → Edit → Regenerate` 逐级处理。

## 6｜项目版本与跨会话恢复

- 每次保存产生不可变版本（内容 SHA-256 + 说明）；历史追溯即版本间的 Snapshot Diff（按 ID 的新增/改变/移除）。
- 恢复顺序：能力声明 → 最新版本 → 生产追踪（已提交任务先收集）→ 未决 HYPOTHESIS → 待刷新清单。
- 记忆只写增量；不复述整卡。
