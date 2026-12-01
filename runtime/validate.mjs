// 确定性验证器：gates.json 中每个 hard 门禁对应本文件的一个同名导出（H01…H24）。
// 软门禁（S**）不在此实现；机器只核对评审记录（H18），不冒充语义判断。零依赖。
import { readFileSync } from "node:fs";
import { aspectMatches, costOf, preflightTask, rank, specHashOf } from "./production.mjs";
import { BUILTIN_ADAPTER_IDS, allProfiles } from "./adapters/registry.mjs";

const load = (rel) => JSON.parse(readFileSync(new URL(rel, import.meta.url), "utf8"));
export const SCHEMA = load("../schemas/dci.schema.json");
export const GATES = load("../schemas/gates.json");
export const TIER_RULE = load("../schemas/tier-rule.json");

export const COLLECTIONS = {
  episodes: "EP", characters: "CHAR", locations: "LOC", props: "PROP", assets: "ASSET", locks: "LOCK", facts: "FS", events: "EVENT",
  promises: "PROM", changes: "CHG", decisions: "DEC", scenes: "SC", shots: "SH", dialogue: "DLG", snapshots: "SNAP",
  capabilityProfiles: "CAP", tasks: "TASK", media: "MEDIA", mediaQA: "QA", reviews: "REV",
};
export const SEAM_DIMS = SCHEMA.$defs.Seam.properties.state.propertyNames.enum;
const PHASES = ["起始", "触发", "过程", "接触", "结果", "反应", "出口"];
const PROMISE_ORDER = ["Seeded", "Activated", "Pressured", "Narrowed", "Redefined", "Fulfilled", "Abandoned"];

// ───────── 工具 ─────────
const ne = (v) => typeof v === "string" && v.trim().length > 0;
const arr = (v) => (Array.isArray(v) ? v : []);
const pre = (id) => String(id).split("-")[0];
const NA = (reason) => ({ na: reason });
const fail = (msg, at) => ({ sev: "fail", msg, at });
const warn = (msg, at) => ({ sev: "warn", msg, at });
const unv = (msg, at) => ({ sev: "unverified", msg, at });

export function resolveTier(episodes, scenes, seconds) {
  if (!episodes) return null;
  if (episodes === TIER_RULE.T0.episodes && scenes === TIER_RULE.T0.scenes && seconds <= TIER_RULE.T0.maxSeconds) return "T0";
  if (episodes <= TIER_RULE.T1.maxEpisodes) return "T1";
  return "T2";
}
const tierRank = (t) => ["T0", "T1", "T2"].indexOf(t);

/** 迷你 JSON Schema 校验（本契约用到的子集）。 */
export function schemaCheck(data, schema, path = "$", errs = []) {
  const ref = (s) => (s.$ref ? SCHEMA.$defs[s.$ref.split("/").pop()] : s);
  const s = ref(schema);
  const typeOk = (t) => (t === "integer" ? Number.isInteger(data) : t === "number" ? typeof data === "number" && Number.isFinite(data)
    : t === "array" ? Array.isArray(data) : t === "object" ? data !== null && typeof data === "object" && !Array.isArray(data)
    : t === "null" ? data === null : typeof data === t);
  if ("const" in s && data !== s.const) errs.push({ path, msg: `须为 ${JSON.stringify(s.const)}` });
  if (s.enum && !s.enum.includes(data)) errs.push({ path, msg: `须为 [${s.enum.join("|")}] 之一，实为 ${JSON.stringify(data)}` });
  if (s.type) {
    if (!([].concat(s.type)).some(typeOk)) { errs.push({ path, msg: `类型须为 ${[].concat(s.type).join("|")}` }); return errs; }
  }
  if (typeof data === "string") {
    if (s.minLength !== undefined && data.length < s.minLength) errs.push({ path, msg: "不得为空" });
    if (s.pattern && !new RegExp(s.pattern).test(data)) errs.push({ path, msg: `不匹配 ${s.pattern}` });
  }
  if (typeof data === "number") {
    if (s.minimum !== undefined && data < s.minimum) errs.push({ path, msg: `须 ≥ ${s.minimum}` });
    if (s.exclusiveMinimum !== undefined && data <= s.exclusiveMinimum) errs.push({ path, msg: `须 > ${s.exclusiveMinimum}` });
  }
  if (Array.isArray(data)) {
    if (s.minItems !== undefined && data.length < s.minItems) errs.push({ path, msg: `至少 ${s.minItems} 项` });
    if (s.items) data.forEach((d, i) => schemaCheck(d, s.items, `${path}[${i}]`, errs));
  } else if (data && typeof data === "object") {
    for (const k of s.required ?? []) if (!(k in data)) errs.push({ path: `${path}.${k}`, msg: "缺少必填字段" });
    if (s.propertyNames) for (const k of Object.keys(data)) schemaCheck(k, s.propertyNames, `${path}{${k}}`, errs);
    for (const [k, v] of Object.entries(data)) {
      if (s.properties?.[k]) schemaCheck(v, s.properties[k], `${path}.${k}`, errs);
      else if (s.additionalProperties && typeof s.additionalProperties === "object") schemaCheck(v, s.additionalProperties, `${path}.${k}`, errs);
    }
  }
  return errs;
}

function buildIndex(b) {
  const idx = new Map();
  const dup = [];
  const bad = [];
  const add = (id, expect, kind) => {
    if (typeof id !== "string") return;
    if (pre(id) !== expect) bad.push(`${id} 前缀应为 ${expect}-（${kind}）`);
    if (idx.has(id)) dup.push(id);
    else idx.set(id, kind);
  };
  add(b.contract?.id, "PRJ", "contract");
  for (const [k, p] of Object.entries(COLLECTIONS)) for (const o of arr(b[k])) if (o?.id !== undefined || k !== "reviews") add(o?.id, p, k);
  for (const e of arr(b.graph?.edges)) add(e?.id, "EDGE", "graph.edges");
  if (b.visualDirection) { add(b.visualDirection.id, "VD", "visualDirection"); for (const m of arr(b.visualDirection.motifs)) add(m?.id, "MOT", "motifs"); }
  if (b.originality) add(b.originality.id, "ORI", "originality");
  for (const s of arr(b.scenes)) for (const t of arr(s?.beats)) add(t?.id, "BEAT", "beats");
  return { idx, dup, bad };
}

const REF_TYPES = {
  speakerId: ["CHAR"], characterId: ["CHAR"], pressureOn: ["CHAR"], characters: ["CHAR"], sceneId: ["SC"], episodeId: ["EP"], shotId: ["SH"],
  taskId: ["TASK"], adapterId: ["CAP"], locationId: ["LOC"], assetId: ["ASSET"], lockId: ["LOCK"], lockIds: ["LOCK"], lookdevAnchorIds: ["ASSET"],
  motifIds: ["MOT"], eventId: ["EVENT"], basisEventId: ["EVENT"], triggerId: ["EVENT", "DEC", "FS"], decId: ["DEC"], promotedBy: ["DEC"],
  holder: ["CHAR", "LOC"], location: ["LOC"], fromId: ["EVENT", "FS", "DEC"], retryOf: ["TASK"], outputMediaIds: ["MEDIA"], dialogueIds: ["DLG"],
};

function walkRefs(data, schema, key, path, cb) {
  const s = schema.$ref ? SCHEMA.$defs[schema.$ref.split("/").pop()] : schema;
  if (schema.$ref?.endsWith("/Id")) { if (typeof data === "string" && key !== "id") cb(data, key, path); return; }
  if (Array.isArray(data) && s.items) data.forEach((d, i) => walkRefs(d, s.items, key, `${path}[${i}]`, cb));
  else if (data && typeof data === "object" && !Array.isArray(data) && s.properties) for (const [k, v] of Object.entries(data)) if (s.properties[k]) walkRefs(v, s.properties[k], k, `${path}.${k}`, cb);
}

// ───────── 上下文 ─────────
function ctxOf(b) {
  const { idx } = buildIndex(b);
  const by = (k) => new Map(arr(b[k]).map((o) => [o.id, o]));
  const sceneOrder = new Map();
  let n = 0;
  const epOrder = new Map(arr(b.episodes).map((e, i) => [e.id, i]));
  [...arr(b.scenes)].sort((x, y) => (epOrder.get(x.episodeId) ?? 0) - (epOrder.get(y.episodeId) ?? 0)).forEach((s) => sceneOrder.set(s.id, n++));
  return {
    b, idx, profiles: allProfiles(b), sceneOrder,
    tier: b.contract?.tier, asset: by("assets"), shot: by("shots"), scene: by("scenes"), event: by("events"), char: by("characters"),
    task: by("tasks"), media: by("media"), lock: by("locks"), dec: by("decisions"), fact: by("facts"), qa: arr(b.mediaQA),
  };
}

// ───────── 硬门禁 ─────────
export const VALIDATORS = {
  H01(c) {
    const e = schemaCheck(c.b, SCHEMA);
    return e.map((x) => fail(x.msg, x.path));
  },

  H02(c) {
    const { dup, bad } = buildIndex(c.b);
    return [...dup.map((id) => fail(`ID 重复：${id}`, id)), ...bad.map((m) => fail(m))];
  },

  H03(c) {
    const out = [];
    walkRefs(c.b, SCHEMA, "", "$", (id, key, path) => {
      if (!c.idx.has(id)) out.push(fail(`悬空引用 ${id}`, path));
      else if (REF_TYPES[key] && !REF_TYPES[key].includes(pre(id))) out.push(fail(`${key} 须引用 ${REF_TYPES[key].join("/")}，实为 ${id}`, path));
    });
    return out;
  },

  H04(c) {
    const b = c.b;
    if (!arr(b.episodes).length) return [unv("无 episodes 数据，无法解析档位")];
    const t = resolveTier(arr(b.episodes).length, arr(b.scenes).length, b.contract.totalSeconds);
    return t === b.contract.tier ? [] : [fail(`声明 ${b.contract.tier}，按 集数=${b.episodes.length} 场景数=${arr(b.scenes).length} 总时长=${b.contract.totalSeconds}s 应为 ${t}`)];
  },

  H05(c) {
    const b = c.b, out = [], eps = 1e-3;
    if (!arr(b.shots).length) return NA("无镜头");
    const sumBy = (list, key) => { const m = new Map(); for (const x of list) m.set(x[key], (m.get(x[key]) ?? 0) + x.durationSeconds); return m; };
    const shotSum = sumBy(arr(b.shots), "sceneId");
    for (const s of arr(b.scenes)) if (shotSum.has(s.id) && Math.abs(shotSum.get(s.id) - s.durationSeconds) > eps) out.push(fail(`场 ${s.id} 时长 ${s.durationSeconds}s ≠ 镜头合计 ${shotSum.get(s.id)}s`, s.id));
    const sceneSum = sumBy(arr(b.scenes), "episodeId");
    for (const e of arr(b.episodes)) if (sceneSum.has(e.id) && Math.abs(sceneSum.get(e.id) - e.targetSeconds) > eps) out.push(fail(`集 ${e.id} 目标 ${e.targetSeconds}s ≠ 场合计 ${sceneSum.get(e.id)}s`, e.id));
    const total = arr(b.episodes).reduce((a, e) => a + e.targetSeconds, 0);
    if (arr(b.episodes).length && Math.abs(total - b.contract.totalSeconds) > eps) out.push(fail(`契约总时长 ${b.contract.totalSeconds}s ≠ 各集合计 ${total}s`));
    return out;
  },

  H06(c) {
    const b = c.b, out = [];
    if (!arr(b.shots).length) return NA("无镜头");
    const byScene = new Map();
    for (const s of arr(b.shots)) (byScene.get(s.sceneId) ?? byScene.set(s.sceneId, []).get(s.sceneId)).push(s);
    for (const s of arr(b.shots)) {
      for (const side of ["in", "out"]) for (const k of Object.keys(s[side]?.state ?? {})) if (!SEAM_DIMS.includes(k)) out.push(fail(`${s.id}.${side}.state 含非法维度 ${k}`, s.id));
      const i = s.in, o = s.out;
      if (i.from?.startsWith("SH-")) {
        const p = c.shot.get(i.from);
        if (!p) out.push(fail(`${s.id} 入点承接不存在的 ${i.from}`, s.id));
        else if (p.out.to !== s.id) out.push(fail(`${s.id} 入点承接 ${p.id}，但 ${p.id} 的出点为 ${p.out.to ?? "空"}（须互指）`, s.id));
        else {
          if (p.out.phase !== "无" && i.phase !== "无" && p.out.phase !== i.phase && !arr(i.changes).length && !arr(p.out.changes).length) out.push(fail(`${p.id}→${s.id} 动作阶段不承接：${p.out.phase} → ${i.phase}`, s.id));
          const pa = p.out.state ?? {}, ia = i.state ?? {};
          const declared = arr(i.changes).length || arr(p.out.changes).length;
          for (const d of SEAM_DIMS) {
            if (d in pa && d in ia) { if (pa[d] !== ia[d] && !declared) out.push(fail(`${p.id}→${s.id} 维度「${d}」不一致（${pa[d]} ≠ ${ia[d]}）且无 EVENT/CHG 说明`, s.id)); }
            else if (d in pa || d in ia) out.push(warn(`${p.id}→${s.id} 维度「${d}」仅一侧声明，记为未验证`, s.id));
          }
        }
      } else if (i.from === "断裂") { if (!i.break) out.push(fail(`${s.id} 有意断裂须写 break.nature 与回归锚点`, s.id)); }
      else if (i.from === "首镜") { if ([...c.shot.values()].some((p) => p.out.to === s.id)) out.push(fail(`${s.id} 标为首镜，却被其他镜头出点指向`, s.id)); }
      else if (!i.from) out.push(fail(`${s.id} 入点缺少 from（首镜 | SH-xxx | 断裂）`, s.id));
      if (o.to?.startsWith("SH-")) {
        const n = c.shot.get(o.to);
        if (!n) out.push(fail(`${s.id} 出点指向不存在的 ${o.to}`, s.id));
        else if (n.in.from !== s.id) out.push(fail(`${s.id} 出点交 ${n.id}，但 ${n.id} 入点为 ${n.in.from ?? "空"}（须互指）`, s.id));
      } else if (o.to && o.to !== "剪辑") out.push(fail(`${s.id} 出点须为 SH-xxx 或「剪辑」`, s.id));
      else if (!o.to) out.push(fail(`${s.id} 出点缺少 to`, s.id));
    }
    return out;
  },

  H07(c) {
    const out = [];
    if (!arr(c.b.promises).length) return NA("无 PROMISE");
    for (const p of c.b.promises) {
      const h = arr(p.history);
      if (!h.length) continue;
      if (h[0].state !== "Seeded") out.push(fail(`${p.id} 历史须从 Seeded 开始`, p.id));
      if (h[h.length - 1].state !== p.state) out.push(fail(`${p.id} 当前状态 ${p.state} ≠ 历史末态 ${h[h.length - 1].state}`, p.id));
      for (let i = 1; i < h.length; i++) {
        const a = PROMISE_ORDER.indexOf(h[i - 1].state), z = PROMISE_ORDER.indexOf(h[i].state);
        if (a >= 5) { out.push(fail(`${p.id} 终态 ${h[i - 1].state} 之后不得再有状态`, p.id)); break; }
        if (h[i].state === "Abandoned") {
          if (!ne(h[i].reason)) out.push(fail(`${p.id} 放弃须写 reason`, p.id));
          if (!Array.isArray(h[i].affected)) out.push(fail(`${p.id} 放弃须写 affected（受影响的其他 PROM，可为空数组）`, p.id));
        } else if (z <= a) out.push(fail(`${p.id} 状态回退或停滞：${h[i - 1].state} → ${h[i].state}`, p.id));
        else if (z - a > 1 && !ne(h[i].middle)) out.push(fail(`${p.id} 跨阶 ${h[i - 1].state} → ${h[i].state} 须写 middle`, p.id));
      }
    }
    return out;
  },

  H08(c) {
    const out = [], b = c.b;
    if (!arr(b.changes).length && !arr(b.facts).length) return NA("无变化与事实");
    for (const ch of arr(b.changes)) {
      for (const k of ["before", "after", "scope"]) if (!ne(ch[k])) out.push(fail(`${ch.id}.${k} 为空`, ch.id));
      if (c.tier === "T2") { if (!ne(ch.cost)) out.push(fail(`${ch.id} T2 六段全式须写 cost`, ch.id)); if (!arr(ch.downstream).length) out.push(fail(`${ch.id} T2 六段全式须写 downstream`, ch.id)); }
    }
    for (const f of arr(b.facts)) {
      if ((f.truth === "CANON" || f.truth === "STATE") && !f.source?.type) out.push(fail(`${f.id} ${f.truth} 缺少来源`, f.id));
      if (f.truth === "CANON" && f.confidence === "Unverified") out.push(fail(`${f.id} CANON 不得为 Unverified`, f.id));
      if (f.truth === "HYPOTHESIS") {
        if (!ne(f.verifyAt)) out.push(fail(`${f.id} HYPOTHESIS 须有 verifyAt`, f.id));
        if (f.confidence === "Confirmed") out.push(fail(`${f.id} HYPOTHESIS 不得为 Confirmed`, f.id));
      }
      if (f.source?.type === "MEDIA" && (f.truth === "CANON" || f.truth === "STATE")) {
        const q = c.qa.find((x) => x.targetId === f.source.ref);
        if (!f.promotedBy) out.push(fail(`${f.id} 由媒体导出，须有 DEC 晋升（promotedBy）`, f.id));
        if (!q || q.verdict !== "PASS" || !(q.inspected?.viewed || q.inspected?.listened)) out.push(fail(`${f.id} 媒体晋升门：${f.source.ref} 无「真实观看/聆听 + PASS」的 MEDIA QA`, f.id));
      }
    }
    return out;
  },

  H09(c) {
    const b = c.b, out = [];
    if (!arr(b.scenes).length && !arr(b.events).length) return NA("无场景与事件");
    for (const e of arr(b.events)) {
      for (const k of ["choice", "event", "stateDelta", "consequence", "newConstraint", "futurePressure"]) if (!ne(e[k])) out.push(fail(`${e.id} 因果链「${k}」为空`, e.id));
      if (e.keyAction) {
        for (const k of ["want", "know", "leverage", "pressure", "choice", "cost", "action"]) if (!ne(e.gate?.[k])) out.push(fail(`${e.id} 行动门「${k}」为空`, e.id));
        if (!arr(e.pressureOn).length) out.push(fail(`${e.id} 未来压力须指名对象（pressureOn）`, e.id));
        if (!e.fromId && !e.origin) out.push(fail(`${e.id} 关键行动须有前因 fromId，或标 origin`, e.id));
      }
    }
    const byScene = new Map();
    for (const e of arr(b.events)) if (e.sceneId) (byScene.get(e.sceneId) ?? byScene.set(e.sceneId, []).get(e.sceneId)).push(e);
    for (const s of arr(b.scenes)) if (!byScene.has(s.id)) out.push(fail(`场 ${s.id} 没有任何 EVENT：每场必须产生真实变化`, s.id));
    const perEp = new Map();
    for (const s of arr(b.scenes)) (perEp.get(s.episodeId) ?? perEp.set(s.episodeId, []).get(s.episodeId)).push(s);
    for (const list of perEp.values()) for (let i = 1; i < list.length; i++) {
      const prev = new Set((byScene.get(list[i - 1].id) ?? []).map((e) => e.id));
      const cur = byScene.get(list[i].id) ?? [];
      if (cur.length && !cur.some((e) => e.fromId && prev.has(e.fromId))) out.push(warn(`场 ${list[i].id} 没有承接上一场 ${list[i - 1].id} 事件的前因（下一场测试）`, list[i].id));
    }
    return out;
  },

  H10(c) {
    const b = c.b, out = [];
    if (!arr(b.dialogue).length) return NA("无对白");
    const perShot = new Map();
    for (const d of arr(b.dialogue)) {
      if (!ne(d.voiceId)) out.push(fail(`${d.id} 缺少 voiceId`, d.id));
      else if (d.voiceId.startsWith("LOCK-")) {
        const l = c.lock.get(d.voiceId);
        if (!l || l.kind !== "voice") out.push(fail(`${d.id} voiceId ${d.voiceId} 不是 voice 类 LOCK`, d.id));
      } else if (d.voiceId === "无锁") out.push(warn(`${d.id} 无配音锁，须在 QA 记风险`, d.id));
      else out.push(fail(`${d.id} voiceId 须为 LOCK-xxx 或「无锁」`, d.id));
      const lock = c.char.get(d.speakerId)?.voice?.lockId;
      if (lock && d.voiceId !== lock) out.push(fail(`${d.id} voiceId ${d.voiceId} ≠ 角色配音锁 ${lock}（配音漂移）`, d.id));
      if (!arr(d.basis).length) out.push(fail(`${d.id} 缺少连续性依据 basis`, d.id));
      (perShot.get(d.shotId) ?? perShot.set(d.shotId, []).get(d.shotId)).push(d);
    }
    for (const [sid, ds] of perShot) {
      const sh = c.shot.get(sid);
      if (!sh) continue;
      for (const d of ds) for (const x of arr(d.basis)) if (!arr(sh.basis).includes(x)) out.push(fail(`镜头 ${sid} 的依据未覆盖对白 ${d.id} 的依据 ${x}`, sid));
    }
    return out;
  },

  H11(c) {
    const out = [], b = c.b;
    const ROLE_KIND = { identity: ["character"], state: ["character", "prop"], style: ["style"], space: ["scene"], prop: ["prop"], product: ["product"], "anchor-frame": ["keyframe"] };
    let any = false;
    for (const s of arr(b.shots)) for (const r of arr(s.assetRefs)) {
      any = true;
      const a = c.asset.get(r.assetId);
      if (!a) continue;
      if (!ROLE_KIND[r.role].includes(a.kind)) out.push(fail(`${s.id} 参考 ${a.id}：role=${r.role} 与资产类型 ${a.kind} 不符`, s.id));
      if (r.role === "space") for (const u of arr(r.uses)) {
        if (arr(a.space?.unknown).includes(u)) out.push(fail(`${s.id} 使用了 ${a.id} 的 unknown 空间区域「${u}」`, s.id));
        else if (!arr(a.space?.visible).includes(u) && !arr(a.space?.inferred).includes(u)) out.push(warn(`${s.id} 使用的空间区域「${u}」未在 ${a.id}.space 登记`, s.id));
      }
    }
    for (const t of arr(b.tasks)) if (rank(t.status) >= rank("preflighted")) for (const id of arr(t.spec.refs)) {
      const a = c.asset.get(id);
      if (a && a.status !== "REF" && a.status !== "MEDIA") out.push(fail(`${t.id} 参考 ${id} 状态 ${a.status}：规格/计划不是真实素材`, t.id));
    }
    return any || arr(b.tasks).length ? out : NA("无参考绑定");
  },

  H12(c) {
    const out = [], tasks = arr(c.b.tasks);
    if (!tasks.length) return NA("无任务");
    const keys = new Map();
    for (const t of tasks) {
      if (ne(t.idempotencyKey)) { if (keys.has(t.idempotencyKey)) out.push(fail(`幂等键重复：${t.idempotencyKey}（${keys.get(t.idempotencyKey)} 与 ${t.id}）`, t.id)); else keys.set(t.idempotencyKey, t.id); }
      else out.push(fail(`${t.id} 缺少 idempotencyKey`, t.id));
      if (t.status === "cancelled" || t.status === "failed") continue;
      const r = rank(t.status);
      if (t.specHash !== specHashOf(t)) out.push(fail(`${t.id} specHash 与规格不一致（规格已变更而哈希/授权未刷新）`, t.id));
      if (r >= rank("authorized")) {
        const a = t.authorization;
        if (!a) out.push(fail(`${t.id} 状态 ${t.status} 但没有授权记录`, t.id));
        else {
          if (a.specHash !== t.specHash) out.push(fail(`${t.id} 授权 specHash 与当前规格不一致，授权已失效`, t.id));
          if (!ne(a.by) || !ne(a.at) || !ne(a.batchId)) out.push(fail(`${t.id} 授权须含 by/at/batchId`, t.id));
          if (typeof a.costCeiling !== "number") out.push(fail(`${t.id} 授权缺少 costCeiling`, t.id));
          else if (t.cost.estimate > a.costCeiling + 1e-9) out.push(fail(`${t.id} 预估成本 ${t.cost.estimate} 超过授权上限 ${a.costCeiling}`, t.id));
        }
      } else if (t.authorization) out.push(fail(`${t.id} 状态 ${t.status} 不应保留授权（内容变化须清除授权）`, t.id));
      if (r >= rank("submitted")) {
        const sync = c.profiles.get(t.adapterId)?.async?.polling === false;
        if (!t.submittedAt) out.push(fail(`${t.id} 已提交但缺少 submittedAt`, t.id));
        if (!sync && !t.externalTaskId) out.push(fail(`${t.id} 异步任务已提交但缺少外部任务 ID`, t.id));
      }
    }
    return out;
  },

  H13(c) {
    const out = [], tasks = arr(c.b.tasks).filter((t) => rank(t.status) >= rank("preflighted"));
    if (!tasks.length) return NA("无已预检任务");
    for (const t of tasks) for (const f of preflightTask(c.b, t, c.profiles.get(t.adapterId))) {
      if (f.sev === "warn") out.push(warn(`${t.id} ${f.msg}`, t.id));
      else if (f.sev === "unverified") out.push(unv(`${t.id} ${f.msg}`, t.id));
      else out.push(fail(`${t.id} ${f.msg}`, t.id));
    }
    return out;
  },

  H14(c) {
    const out = [], tasks = arr(c.b.tasks);
    if (!tasks.length) return NA("无任务");
    const qaOf = (taskId) => c.qa.filter((q) => (c.media.get(q.targetId)?.taskId ?? q.targetId) === taskId);
    for (const t of tasks) {
      if (t.attempt > 1 && !t.retryOf) out.push(fail(`${t.id} attempt=${t.attempt} 但没有 retryOf`, t.id));
      if (!t.retryOf) continue;
      const o = c.task.get(t.retryOf);
      if (!o) continue;
      if (t.attempt !== o.attempt + 1) out.push(fail(`${t.id} attempt 须为 ${o.attempt + 1}`, t.id));
      if (t.idempotencyKey === o.idempotencyKey) out.push(fail(`${t.id} 重试须使用新的幂等键`, t.id));
      const prof = c.profiles.get(t.adapterId);
      const qaFailed = qaOf(o.id).some((q) => q.verdict === "FAIL" || q.verdict === "WARN");
      if (o.status !== "failed" && !qaFailed) out.push(fail(`${t.id} 重试的原任务 ${o.id} 既未失败也无 QA 未过记录`, t.id));
      let policy = "manual";
      if (o.status === "failed" && o.error?.class) {
        policy = prof?.errors.find((e) => e.class === o.error.class)?.retry ?? "never";
        if (policy === "never") out.push(fail(`${t.id} 原任务错误类型 ${o.error.class} 的重试策略为 never`, t.id));
      }
      if (rank(t.status) >= rank("authorized") && (t.cost.estimate > 0 || policy !== "auto") && !t.retryAuthorization) out.push(fail(`${t.id} 重试须有独立的 retryAuthorization`, t.id));
    }
    const groups = new Map();
    for (const t of tasks) if (t.shotId) { const k = `${t.shotId}@${t.specHash}`; (groups.get(k) ?? groups.set(k, []).get(k)).push(t); }
    for (const [k, g] of groups) {
      g.sort((a, z) => a.attempt - z.attempt);
      if (g.length > 2 && g.slice(0, 2).every((t) => qaOf(t.id).some((q) => q.verdict === "FAIL"))) out.push(fail(`${k.split("@")[0]} 同规格连续两次 MEDIA QA 未过后仍被重投（${g[2].id}），须回到 Direct 改规格并记 DEC`, g[2].id));
    }
    return out;
  },

  H15(c) {
    const out = [], b = c.b;
    if (!arr(b.media).length && !c.qa.length) return NA("无媒体与 QA");
    const NEED = { image: "viewed", keyframe: "viewed", storyboard: "viewed", video: "viewed", motion: "viewed", composite: "viewed", subtitle: "viewed", render: "viewed", edit: "viewed", tts: "listened", music: "listened", sound: "listened" };
    for (const q of c.qa) {
      const target = c.media.get(q.targetId);
      if (q.verdict === "PASS") {
        if (!arr(q.evidence).length) out.push(fail(`${q.id} PASS 缺少证据`, q.id));
        if (q.method === "design-check" || q.method === "simulation") out.push(fail(`${q.id} 设计/模拟检查不得对媒体给出 PASS`, q.id));
        if (target) {
          const need = NEED[c.task.get(target.taskId)?.modality] ?? "viewed";
          if (!q.inspected?.[need]) out.push(fail(`${q.id} PASS 但未真实${need === "viewed" ? "观看" : "聆听"}（inspected.${need}≠true）`, q.id));
        }
      }
      if (q.verdict === "FAIL" && !arr(q.issues).length) out.push(fail(`${q.id} FAIL 须写问题（位置→证据→影响→最小修复→责任层→保留项）`, q.id));
      if (q.verdict === "WARN" && !arr(q.evidence).length) out.push(fail(`${q.id} WARN 须写证据与风险`, q.id));
    }
    let missing = 0;
    for (const m of arr(b.media)) {
      const covered = c.qa.filter((q) => q.targetId === m.id);
      if (!covered.length) { missing++; out.push(unv(`${m.id} 尚无 MEDIA QA（未检查 = UNVERIFIED）`, m.id)); }
      if (m.format?.aspect && b.contract.aspect && !aspectMatches(m.format.aspect, b.contract.aspect)) out.push(fail(`${m.id} 输出画幅 ${m.format.aspect} ≠ 契约 ${b.contract.aspect}`, m.id));
    }
    for (const m of arr(b.media)) {
      const qs = c.qa.filter((q) => q.targetId === m.id);
      if (qs.length && qs.every((q) => q.verdict === "UNVERIFIED")) out.push(unv(`${m.id} 仅有测量，尚未观看/聆听`, m.id));
    }
    void missing;
    return out;
  },

  H16(c) {
    const out = [], tasks = arr(c.b.tasks);
    if (!tasks.length) return NA("无任务");
    for (const t of tasks) {
      const declared = c.b.contract.capability.execution[t.modality] === true;
      if (!declared) out.push((rank(t.status) >= rank("authorized") ? fail : warn)(`${t.id} BLOCK：契约未声明 ${t.modality} 可执行`, t.id));
      const p = c.profiles.get(t.adapterId);
      if (!p) { out.push(fail(`${t.id} 适配器档案 ${t.adapterId} 不存在`, t.id)); continue; }
      if (p.mode === "dry-run" && rank(t.status) >= rank("submitted")) out.push(fail(`${t.id} dry-run 任务不得进入 ${t.status}`, t.id));
    }
    return out;
  },

  H17(c) {
    const edges = arr(c.b.graph?.edges), out = [];
    if (!edges.length) return c.tier === "T2" ? [fail("T2 必须维护连续性图谱（至少一条边）")] : NA("无图谱");
    const T = {
      knows: { from: ["CHAR"] }, believes: { from: ["CHAR"] }, holds: { from: ["CHAR", "LOC"], to: ["PROP", "ASSET"] }, owes: { from: ["CHAR"], to: ["CHAR"] },
      promises: { to: ["PROM"] }, fulfills: { from: ["EVENT", "SC", "SH"], to: ["PROM"] }, causes: { from: ["EVENT", "CHG", "FS", "DEC"], to: ["EVENT", "CHG", "FS"] },
    };
    for (const e of edges) {
      for (const end of ["from", "to"]) if (!c.idx.has(e[end])) out.push(fail(`${e.id} 端点 ${e[end]} 不存在`, e.id));
      if (!ne(e.source)) out.push(fail(`${e.id} 缺少来源`, e.id));
      if (!ne(e.scope)) out.push(fail(`${e.id} 缺少生效范围`, e.id));
      const t = T[e.verb];
      if (t?.from && !t.from.includes(pre(e.from))) out.push(fail(`${e.id} ${e.verb} 的起点须为 ${t.from.join("/")}`, e.id));
      if (t?.to && !t.to.includes(pre(e.to))) out.push(fail(`${e.id} ${e.verb} 的终点须为 ${t.to.join("/")}`, e.id));
    }
    return out;
  },

  H18(c) {
    const out = [], b = c.b;
    const soft = new Map(GATES.gates.filter((g) => g.kind === "soft").map((g) => [g.id, g]));
    for (const r of arr(b.reviews)) {
      if (!soft.has(r.gateId)) out.push(fail(`评审引用了不存在的软门禁 ${r.gateId}`, r.gateId));
      if (r.reviewer.trim().toLowerCase() === r.author.trim().toLowerCase()) out.push(fail(`${r.gateId} 评审者与作者相同（reviewer ≠ author）`, r.gateId));
      if (r.verdict === "PASS" && !arr(r.evidence).length) out.push(fail(`${r.gateId} PASS 须附证据，否则按 UNVERIFIED`, r.gateId));
    }
    for (const id of arr(b.contract.requiredReviews)) {
      const r = arr(b.reviews).filter((x) => x.gateId === id);
      if (!r.length) out.push(unv(`必需软门禁 ${id} 尚无独立评审记录`, id));
      else if (r.some((x) => x.verdict === "FAIL")) out.push(fail(`软门禁 ${id} 评审结论 FAIL`, id));
      else if (r.every((x) => x.verdict === "UNVERIFIED")) out.push(unv(`软门禁 ${id} 评审为 UNVERIFIED`, id));
      else if (r.some((x) => x.verdict === "WARN")) out.push(warn(`软门禁 ${id} 评审为 WARN`, id));
    }
    return arr(b.reviews).length || arr(b.contract.requiredReviews).length ? out : NA("无评审要求");
  },

  H19(c) {
    const out = [], shots = arr(c.b.shots);
    if (!shots.length) return NA("无镜头");
    const full = tierRank(c.tier) >= 1;
    const order = new Map();
    shots.forEach((s, i) => order.set(s.id, i));
    for (let i = 0; i < shots.length; i++) {
      const s = shots[i];
      if (!ne(s.audience)) out.push(fail(`${s.id} 缺少观众接收（audience）`, s.id));
      const cam = s.camera;
      if (!cam) { out.push(fail(`${s.id} 缺少 camera`, s.id)); continue; }
      const mv = cam.movement;
      if (mv && mv.type !== "固定") for (const k of ["relativeTo", "motivation", "endsAt"]) if (!ne(mv[k])) out.push(fail(`${s.id} 摄影机运动「${mv.type}」缺少 ${k}（相对于谁、为何、停在哪）`, s.id));
      if (mv?.type === "固定" && full && !ne(mv.motivation)) out.push(fail(`${s.id} 固定镜头也是选择：须写 motivation`, s.id));
      if ((cam.size === "特写" || cam.size === "大特写") && !ne(s.infoValue)) out.push(fail(`${s.id} 特写须说明信息价值（infoValue）：改变了观众的什么理解`, s.id));
      if (full) {
        if (!ne(cam.lens)) out.push(fail(`${s.id} 缺少焦段 lens`, s.id));
        if (!cam.depthOfField) out.push(fail(`${s.id} 缺少景深 depthOfField`, s.id));
        if (!ne(cam.exposure)) out.push(fail(`${s.id} 缺少曝光 exposure`, s.id));
        if (!ne(cam.height)) out.push(fail(`${s.id} 缺少机位视高 height`, s.id));
        if (!ne(cam.composition?.focus)) out.push(fail(`${s.id} 缺少构图焦点 composition.focus`, s.id));
        if (typeof s.objectMotion !== "string" || !s.objectMotion.trim()) out.push(fail(`${s.id} 须单列画面内物体运动 objectMotion（无运动写「无」），与摄影机运动分离`, s.id));
        if (!ne(s.blocking?.axis)) out.push(fail(`${s.id} 缺少调度动作轴 blocking.axis`, s.id));
        if (!ne(s.lightState)) out.push(fail(`${s.id} 缺少光态 lightState`, s.id));
        if (!s.sound || !(ne(s.sound.ambience) || ne(s.sound.silence) || arr(s.sound.dialogueIds).length)) out.push(fail(`${s.id} 缺少声音设计（环境/静默/对白至少其一）`, s.id));
        if (!arr(s.basis).length) out.push(fail(`${s.id} 缺少连续性依据 basis`, s.id));
      }
      const ph = arr(s.action?.phases).map((p) => PHASES.indexOf(p.phase));
      if (ph.some((v, k) => k > 0 && v <= ph[k - 1])) out.push(fail(`${s.id} 动作阶段顺序须为 起始→触发→过程→接触→结果→反应→出口`, s.id));
      if (full && s.function === "行动") {
        const names = arr(s.action?.phases).map((p) => p.phase);
        if (!names.includes("过程") || !names.includes("结果")) out.push(fail(`${s.id} 行动镜头须写出「过程」与「结果」（写不出过程就是瞬移）`, s.id));
      }
      const prev = shots[i - 1];
      if (prev && prev.sceneId === s.sceneId && prev.function === s.function && prev.camera?.size === cam.size && !ne(s.doNotRepeat)) out.push(warn(`${s.id} 与上一镜功能、景别相同且未写 doNotRepeat`, s.id));
    }
    return out;
  },

  H20(c) {
    const chars = arr(c.b.characters);
    if (!chars.length) return NA("无人物");
    const out = [];
    for (const ch of chars) {
      if (ch.grade === "C") continue;
      if (!ne(ch.visual?.anchor)) out.push(fail(`${ch.id} 缺少 Visual 身份锚点`, ch.id));
      if (!ne(ch.voice?.fingerprint)) out.push(fail(`${ch.id} 缺少 Voice 声纹描述`, ch.id));
      if (ch.grade !== "A") continue;
      const p = ch.psychology ?? {};
      for (const k of ["want", "fear", "belief", "secret", "contradiction", "bottomLine", "blindSpot", "defense", "actionStrategy", "strategyChangeCondition"]) if (!ne(p[k])) out.push(fail(`${ch.id} A 级人物 Psychology.${k} 为空`, ch.id));
      if (!ch.voice?.lockId) out.push(fail(`${ch.id} A 级人物须有配音锁 voice.lockId`, ch.id));
      if (!arr(ch.relationships).length && chars.filter((x) => x.grade === "A").length > 1) out.push(fail(`${ch.id} A 级人物须有 Relationship（信任/债务/权力/信息）`, ch.id));
      for (const r of arr(ch.relationships)) if (c.idx.has(r.targetId) && pre(r.targetId) !== "CHAR") out.push(fail(`${ch.id} 关系对象 ${r.targetId} 须为 CHAR`, ch.id));
      const a = ch.arcState;
      if (!a?.stage) out.push(fail(`${ch.id} A 级人物须有 Arc State`, ch.id));
      else {
        if (!a.basisEventId) out.push(fail(`${ch.id} 弧线阶段「${a.stage}」缺少事件依据 basisEventId`, ch.id));
        if (["付价", "重组", "新策略"].includes(a.stage)) {
          if (!ne(a.cost)) out.push(fail(`${ch.id} 弧线阶段「${a.stage}」须写实际代价 cost`, ch.id));
          if (!ne(a.observableChange)) out.push(fail(`${ch.id} 弧线阶段「${a.stage}」须写可观察的行为变化 observableChange`, ch.id));
        }
      }
    }
    return out;
  },

  H21(c) {
    const v = c.b.visualDirection, out = [];
    if (!v) return tierRank(c.tier) >= 1 ? [fail("T1/T2 项目必须有 visualDirection（视觉概念体系）")] : NA("T0 未提供视觉概念体系");
    if (!ne(v.thesis)) out.push(fail("视觉主张 thesis 为空"));
    for (const k of ["theme", "world", "character", "emotionalThesis"]) if (!ne(v.derivedFrom?.[k])) out.push(fail(`视觉方向未从「${k}」推导（derivedFrom.${k}）`));
    if (!ne(v.concept)) out.push(fail("视觉概念 concept 为空"));
    if (!arr(v.rejects).length) out.push(fail("须写明拒绝的通用风格与陈词滥调（rejects）"));
    for (const k of ["color", "form", "material", "light", "space", "composition"]) if (!ne(v.grammar?.[k])) out.push(fail(`视觉语法缺少 ${k}`));
    const anchors = arr(v.lookdev?.anchors);
    if (anchors.length < 3 || anchors.length > 6) out.push(fail(`Lookdev 锚点须 3–6 张，实为 ${anchors.length}`));
    if (!ne(v.lookdev?.version)) out.push(fail("Lookdev 须有版本号以便追踪"));
    for (const a of anchors) {
      const as = c.asset.get(a.assetId);
      if (as && as.status !== "REF" && as.status !== "MEDIA") out.push(unv(`锚点 ${a.assetId} 状态 ${as.status}：尚非真实素材`, a.assetId));
    }
    const seen = new Map();
    for (const m of arr(v.motifs)) {
      const k = m.meaning.trim();
      if (!k) out.push(fail(`母题 ${m.id} 意义为空`, m.id));
      else if (seen.has(k)) out.push(fail(`母题 ${m.id} 与 ${seen.get(k)} 意义相同（母题意义全作品唯一）`, m.id));
      else seen.set(k, m.id);
    }
    const motifIds = new Set(arr(v.motifs).map((m) => m.id)), anchorIds = new Set(anchors.map((a) => a.assetId));
    for (const s of arr(c.b.shots)) {
      for (const id of arr(s.visual?.motifIds)) if (!motifIds.has(id)) out.push(fail(`${s.id} 使用了未在视觉方向登记的母题 ${id}`, s.id));
      for (const id of arr(s.visual?.lookdevAnchorIds)) if (!anchorIds.has(id)) out.push(fail(`${s.id} 引用的锚点 ${id} 不在 Lookdev 锚点中`, s.id));
    }
    if (!arr(v.acceptance).length) out.push(fail("缺少媒体验收标准 acceptance（方法：real-media/human/measurement）"));
    for (const e of arr(v.evolution)) if (!ne(e.keeps)) out.push(fail(`视觉演化「${e.stage}」须写明保持不变的辨识度`));
    return out;
  },

  H22(c) {
    const o = c.b.originality, out = [];
    if (!o) return tierRank(c.tier) >= 1 ? [fail("T1/T2 项目必须有 originality（原创性档案）")] : NA("T0 未提供原创性档案");
    if (!ne(o.hypothesis)) out.push(fail("缺少原创性假设（本作与类型惯例的差异在于 X）"));
    if (arr(o.genreConventions).length < 3) out.push(fail("类型惯例对照至少列出 3 项"));
    if (!arr(o.genreConventions).some((g) => g.adopted === false)) out.push(warn("没有任何一项惯例被明确放弃：差异假设缺少依据"));
    for (const x of arr(o.isomorphismChecks)) if (x.verdict === "isomorphic") out.push(fail(`与「${x.against}」同构且无新的因果断言，视为重复创意`));
    if (!arr(o.isomorphismChecks).length) out.push(unv("尚未做同构识别（结构对照已知作品）"));
    const cf = arr(o.counterfactuals);
    if (!cf.length) out.push(fail("缺少反事实检验"));
    const mech = cf.find((x) => /机制|mechanism/i.test(x.removed));
    if (!mech) out.push(fail("反事实检验必须包含「去掉独特机制」一项"));
    else if (mech.storyStillWorks) out.push(fail("去掉独特机制后故事仍成立：机制不是必要的，发动机不成立"));
    const alt = o.alternatives;
    if (alt && alt.aDiffersFromB === false && !(ne(alt.C) && ne(alt.sharedPremise))) out.push(fail("A/B 无实质差异时须写共享前提并给出打破它的 C 方案"));
    for (const cl of arr(o.claims)) {
      if (cl.level === "verified") {
        if (!cl.evidence || cl.evidence.type === "self-assessment" || !ne(cl.evidence.ref)) out.push(fail(`原创性主张「${cl.statement?.slice(0, 20)}」标为 verified，但没有外部证据（模型自我评价不是证据）`));
      }
    }
    if (!arr(o.claims).some((cl) => cl.level === "verified")) out.push(unv("没有任何已验证的原创性主张：原创性仅为推断/未经验证"));
    return out;
  },

  H23(c) {
    const out = [], b = c.b;
    if (!arr(b.events).length) return NA("无事件");
    const edges = arr(b.graph?.edges).filter((e) => e.verb === "causes");
    for (const e of edges) {
      if (!ne(e.mechanism)) out.push(fail(`${e.id} causes 边缺少 mechanism：时间顺序（precedes）或相关（correlates）不是因果`, e.id));
    }
    const so = (e) => c.sceneOrder.get(e.sceneId);
    for (const e of arr(b.events)) {
      if (!e.fromId || pre(e.fromId) !== "EVENT") continue;
      const cause = c.event.get(e.fromId);
      if (!cause) continue;
      if (so(cause) !== undefined && so(e) !== undefined && so(cause) > so(e)) out.push(fail(`${e.id} 的前因 ${cause.id} 发生在更晚的场景：因果倒置`, e.id));
      if (c.tier === "T2" && !edges.some((g) => g.from === cause.id && g.to === e.id)) out.push(fail(`T2：${e.id} 声明前因 ${cause.id}，但图谱缺少对应的 causes 边`, e.id));
    }
    const state = new Map();
    const visit = (id, trail) => {
      if (state.get(id) === 2) return false;
      if (state.get(id) === 1) { out.push(fail(`因果环：${[...trail, id].join(" → ")}`, id)); return true; }
      state.set(id, 1);
      const e = c.event.get(id);
      const hit = e?.fromId && c.event.has(e.fromId) ? visit(e.fromId, [...trail, id]) : false;
      state.set(id, 2);
      return hit;
    };
    for (const e of arr(b.events)) if (visit(e.id, [])) break;
    return out;
  },

  H24(c) {
    const out = [];
    const profiles = [...c.profiles.values()];
    const usedIds = new Set(arr(c.b.tasks).map((t) => t.adapterId));
    const own = arr(c.b.capabilityProfiles);
    const seen = new Set();
    for (const p of own) { if (seen.has(p.id)) out.push(fail(`档案 ID 重复 ${p.id}`, p.id)); seen.add(p.id); }
    for (const p of profiles) {
      if (!own.some((x) => x.id === p.id) && !usedIds.has(p.id)) continue; // 只校验项目自带与实际使用的内置档案
      const costly = p.cost.unit !== "free";
      for (const e of p.errors) if (e.retry === "auto" && costly) out.push(fail(`${p.id} 有成本却声明 ${e.class}=auto 重试（档案自相矛盾）`, p.id));
      const classes = new Set(p.errors.map((e) => e.class));
      for (const k of ["transient", "permanent", "content-policy", "quota", "input-invalid"]) if (!classes.has(k)) out.push(fail(`${p.id} 未声明错误类型 ${k} 的重试策略`, p.id));
      if (p.mode === "api" && ["none", "manual"].includes(p.connector.kind)) out.push(fail(`${p.id} api 模式须有连接器（builtin/mcp/host-tool/http）`, p.id));
      if (p.connector.kind === "builtin" && !BUILTIN_ADAPTER_IDS.includes(p.connector.ref)) out.push(fail(`${p.id} builtin 连接器 ${p.connector.ref} 不存在于运行时`, p.id));
      if (p.mode === "manual-handoff" && p.connector.kind !== "manual") out.push(fail(`${p.id} manual-handoff 模式的连接器须为 manual`, p.id));
      if (p.mode === "dry-run" && p.outputs.length) out.push(fail(`${p.id} dry-run 不产媒体，outputs 须为空`, p.id));
      if (p.async.polling && !ne(p.async.taskIdField)) out.push(fail(`${p.id} 异步档案须声明 taskIdField`, p.id));
      if (!p.source?.verifiedAt) out.push(unv(`${p.id} 未核实（verifiedAt 为空）：模型限制不得当作事实`, p.id));
    }
    for (const m of arr(c.b.media)) {
      const p = c.profiles.get(c.task.get(m.taskId)?.adapterId);
      if (p?.mode === "dry-run") out.push(fail(`${m.id} 来自 dry-run 档案：dry-run 不得产出媒体`, m.id));
    }
    return profiles.length ? out : NA("无档案");
  },
};

// ───────── 运行器 ─────────
const WORST = ["PASS", "WARN", "UNVERIFIED", "FAIL"];
const statusOf = (fs) => (fs.some((f) => f.sev === "fail") ? "FAIL" : fs.some((f) => f.sev === "unverified") ? "UNVERIFIED" : fs.some((f) => f.sev === "warn") ? "WARN" : "PASS");
export const worst = (list) => list.reduce((a, s) => (WORST.indexOf(s) > WORST.indexOf(a) ? s : a), "PASS");

/** 验证整个项目 bundle。只运行 gates.json 中声明的硬门禁。 */
export function validateBundle(bundle, { only } = {}) {
  const hard = GATES.gates.filter((g) => g.kind === "hard" && (!only || only.includes(g.id)));
  const c = ctxOf(bundle);
  const gates = hard.map((g) => {
    const fn = VALIDATORS[g.validator];
    let res;
    try { res = fn ? fn(c) : [fail(`门禁 ${g.id} 无对应验证器实现`)]; } catch (e) { res = [fail(`验证器 ${g.id} 异常：${e.message}`)]; }
    if (res && !Array.isArray(res) && res.na) return { id: g.id, title: g.title, layer: g.layer, status: "N/A", note: res.na, findings: [] };
    return { id: g.id, title: g.title, layer: g.layer, status: statusOf(res), findings: res };
  });
  const applicable = gates.filter((g) => g.status !== "N/A");
  return {
    version: GATES.version, tier: bundle.contract?.tier ?? null,
    overall: applicable.length ? worst(applicable.map((g) => g.status)) : "UNVERIFIED",
    gates,
    soft: GATES.gates.filter((g) => g.kind === "soft").map((g) => {
      const r = arr(bundle.reviews).filter((x) => x.gateId === g.id);
      return { id: g.id, title: g.title, status: r.length ? worst(r.map((x) => x.verdict)) : "UNVERIFIED", reviews: r.length };
    }),
  };
}
