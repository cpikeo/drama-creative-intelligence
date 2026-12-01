# 生产手册：能力档案与适配器契约

吸收可视化工作流（节点、资产引用、Agent、MCP/A2A、模型接入）的思想，但不绑定任何宿主或供应商。优先复用宿主已有的工具、MCP 与标准接口。数据契约见 `schemas/dci.schema.json`（`CapabilityProfile`、`ProductionTask`）。

## 1｜可组合的生产能力

`text · script · image · keyframe · storyboard · video · motion · tts · music · sound · edit · composite · subtitle · render`（schema `Modality`，14 种）。每种能力是否可用，在创作总控的**能力声明**中各记“有/无”（设计 · 执行 · 验证）。执行为“无”的模态停在 GEN；规格不是媒体，模拟检查也不是观看。

## 2｜八步生命周期

`Capability Profile → Task Specification → Preflight → Preview → Authorization → Execute → Collect → Inspect`

| 步 | 产物 | 硬规则 |
|---|---|---|
| Capability Profile | 适配器声明的能力 | 所有模型限制只存这里；`source.verifiedAt` 为空 = UNVERIFIED |
| Task Specification | 模态、镜头/规格 ID、参考（含 role）、参数、输出、数量 | 参考只能引用已有 REF/MEDIA 素材 |
| Preflight | 对照档案逐项检查（时长、画幅、参考数与种类、必填参数、成本算术） | 失败不得进入 Preview |
| Preview | 精确任务清单 + 成本 + `specHash` | 展示给创作者的内容 = 将执行的内容 |
| Authorization | 授权人、时间、批次、成本上限、`specHash` | 规格改变 → `specHash` 变 → 授权失效；一次授权只覆盖明确列出的批次 |
| Execute | 外部任务 ID | 幂等：已提交不重复提交；**禁止自动重试付费任务** |
| Collect | 真实输出文件及其格式 | 先收集已提交结果，再决定是否重投 |
| Inspect | MEDIA QA 记录 | 看了/听了/测了什么；未检查 = UNVERIFIED |

## 3｜Capability Profile 必须声明

输入与输出类型 · 参考能力（是否支持、上限、种类）· 画幅 · 时长（范围或枚举）· 参数（名、类型、是否必填、取值）· 成本（单位、单价、币种，或 `unknown`）· 任务 ID 字段与异步状态集合 · 错误分类（`transient / permanent / content-policy / quota / input-invalid`）及各自**重试策略**（`auto / manual / never`）· 运行模式（`api / local-tool / manual-handoff / dry-run`）· 连接器（`builtin / mcp / host-tool / http / manual / none`）· 取消能力 · 来源与核实日期。档案集合在项目根 `capabilityProfiles`，与内置档案（`runtime/profiles.json`）合并为 Adapter Registry，项目同 ID 档案覆盖内置。

- 有成本的适配器不得声明 `auto` 重试（档案自相矛盾，预检失败）。
- `api` 模式只有在宿主确有对应连接器时才可执行；没有连接器时报告 `capability-missing`，不得伪造任务 ID 或结果。
- `manual-handoff`：产出可复制的任务包，由人在外部工具执行，再登记结果文件。
- `dry-run`：只验证流程，**不产生媒体**，结果恒为 UNVERIFIED。

## 4｜状态机与幂等

`draft → preflighted → previewed → authorized → submitted → running → collected → inspected`，另有 `failed`、`cancelled`。≥ `authorized` 必须有授权记录；≥ `submitted` 必须有外部任务 ID 与 idempotencyKey；任务内容变化回到 `draft` 并清除授权。重试必须是新任务，指向 `retryOf`，且带独立的重试授权。

同镜同规格连续两次 MEDIA QA 未过：停止重投，回到 Direct 改规格（记 DEC）。批内共同原因（同一张脸、服装或光态多镜同错）先修共同原因，重验 1 镜通过再继续。

## 5｜分模态检查要点（Inspect）

- 图像：IDENTITY 与参考一致 · 状态一致 · 同 LOC 陈设一致 · 画内文字 · 美学锚点。
- 视频：首帧 = 已验收关键帧 · 主事件唯一 · 运动无跳变穿模 · 口型 · 物件持久 · 光影连续 · 出点对齐下一镜 · 时长闭合。
- TTS：音色锁逐句一致 · 专名发音 · 表演意图 · 无朗读感；缺 voiceId 的行记 UNVERIFIED。
- 音乐：动机锁 · 入出点 · 不盖对白 · 授权。
- 成片：输出规格与契约一致；响度以测量值验收，不以滤镜设定值代替。

## 6｜密钥与授权边界

API 密钥只存在于宿主/服务端环境变量，不写入项目文件、版本或日志。生产授权记录属于项目，密钥不属于。未经授权的付费任务一律阻断；`costCap` 必须是有限非负数（NaN / Infinity / 缺失均拒绝）；批次总成本、单任务成本（`--task-cap`）、授权上限各自独立检查；成本未知（档案无法推算）时 estimate=0 不代表免费，须显式 `--accept-unknown-cost`；`execute` 前重新核对规格哈希、批次成员与总额、预检与幂等键，任何一项不符即阻断。结果下载只允许公网 https，档案之外的 spec 字段与参数被预检拒绝。

## 7｜内置运行时与适配器（`runtime/`）

| 适配器 | 模态 | 模式 | 行为 | 核实状态 |
|---|---|---|---|---|
| `openai-image` | image | api（同步） | OpenAI 兼容 `POST {DCI_IMAGE_BASE_URL}/images/generations`；b64 或 url 结果落盘；错误按 HTTP/错误码归入五类 | 协议对本地 mock 端点验证；**真实供应商 UNVERIFIED**（档案 `verifiedAt` 为空） |
| `ffmpeg-render` | render / edit | local-tool（同步，零成本） | 本机 ffmpeg 拼接已登记 MEDIA，统一尺寸/帧率，实测时长、尺寸与响度 | 对真实 ffmpeg 二进制端到端验证（见验证套件） |
| `manual-handoff` | 任意 | manual-handoff | 写 `handoff/<TASK>.json` 任务包；`register` 登记外部工具产出的真实文件 | 流程已验证；外部工具产出的质量由 MEDIA QA 判定 |
| `dry-run` | 任意 | dry-run | 只验证流程，不产媒体，恒为 UNVERIFIED | 流程已验证 |

- **没有内置视频/TTS/音乐 API 适配器**：这些模态用 `manual-handoff`，或由宿主提供 mcp / host-tool / http 连接器并附带带核实日期的档案；没有连接器即 `capability-missing`（BLOCK）。不为凑数量制造空壳。
- **生命周期命令**：`task preflight → preview → authorize --by --cost-cap [--task-cap] [--accept-unknown-cost] → execute → collect → inspect`；`register` 用于交接结果。授权按 `specHash` 绑定，规格任一字段变化即回到 draft 并清除授权；成本上限低于批次预估即阻断；成本未知或档案未核实且有费用的任务，须 `--accept-unverified-profile` 显式接受。
- **断点恢复**：`execute` 先把状态落盘为 `submitted` 再调用外部服务；崩溃后 `collect` 只收集结果，同步任务无结果则返回 `needs-manual-resolution`，不自动重投；重投必须新建 `retryOf` 任务并重新授权。
- **Inspect 的边界**：运行时只记录**测得**的事实（字节、哈希、像素/时长/画幅、响度）。测量不等于观看：未观看/未聆听的 MEDIA QA 恒为 UNVERIFIED，画幅与契约不符则 FAIL；PASS 只能由真实观看/聆听（`viewed/listened`）与证据产生。
