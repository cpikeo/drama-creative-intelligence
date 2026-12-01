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
export const ISO_DIMS = SCHEMA.$defs.OriginalityDossier.properties.isomorphismChecks.items.properties.dimensions.propertyNames.enum;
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

// ───────── Schema 方言（契约方言：dci-schema-subset，非完整 JSON Schema）─────────
export const SCHEMA_ANNOTATIONS = ["$schema", "$id", "$comment", "title", "description", "$defs"];
export const SCHEMA_KEYWORDS = ["$ref", "type", "enum", "const", "properties", "required", "items", "additionalProperties", "propertyNames",
  "minLength", "maxLength", "pattern", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minItems", "maxItems", "uniqueItems"];
const KNOWN = new Set([...SCHEMA_ANNOTATIONS, ...SCHEMA_KEYWORDS]);
const deref = (s) => (s.$ref ? SCHEMA.$defs[s.$ref.split("/").pop()] : s);

/** 找出 schema 中方言不支持的关键字与无法解析的 $ref；返回路径列表。 */
export function assertDialect(schema, root = schema) {
  const errs = [];
  const walk = (s, p) => {
    if (!s || typeof s !== "object") return;
    for (const [k, v] of Object.entries(s)) {
      if (!KNOWN.has(k)) errs.push(`${p}.${k}：关键字不在契约方言内`);
      if (k === "properties" || k === "$defs") for (const [n, sub] of Object.entries(v)) walk(sub, `${p}.${k}.${n}`);
      else if (k === "items" || k === "propertyNames" || (k === "additionalProperties" && typeof v === "object")) walk(v, `${p}.${k}`);
    }
    if (s.$ref !== undefined && !(/^#\/\$defs\/[A-Za-z0-9_]+$/.test(s.$ref) && root.$defs?.[s.$ref.split("/").pop()])) errs.push(`${p}.$ref：无法解析 ${s.$ref}`);
  };
  walk(schema, "$");
  return errs;
}

const RX = new Map();
const rx = (p) => RX.get(p) ?? RX.set(p, new RegExp(p)).get(p);

/** 迷你校验器：实现且仅实现 SCHEMA_KEYWORDS 列出的关键字。 */
export function schemaCheck(data, schema, path = "$", errs = []) {
  const s = deref(schema);
  if (!s) { errs.push({ path, msg: `无法解析 ${schema.$ref}` }); return errs; }
  const typeOk = (t) => (t === "integer" ? Number.isInteger(data) : t === "number" ? typeof data === "number" && Number.isFinite(data)
    : t === "array" ? Array.isArray(data) : t === "object" ? data !== null && typeof data === "object" && !Array.isArray(data)
    : t === "null" ? data === null : typeof data === t);
  if ("const" in s && JSON.stringify(data) !== JSON.stringify(s.const)) errs.push({ path, msg: `须为 ${JSON.stringify(s.const)}` });
  if (s.enum && !s.enum.some((x) => JSON.stringify(x) === JSON.stringify(data))) errs.push({ path, msg: `须为 [${s.enum.join("|")}] 之一，实为 ${JSON.stringify(data)}` });
  if (s.type && !([].concat(s.type)).some(typeOk)) { errs.push({ path, msg: `类型须为 ${[].concat(s.type).join("|")}` }); return errs; }
  if (typeof data === "string") {
    if (s.minLength !== undefined && data.length < s.minLength) errs.push({ path, msg: s.minLength === 1 ? "不得为空" : `长度须 ≥ ${s.minLength}` });
    if (s.maxLength !== undefined && data.length > s.maxLength) errs.push({ path, msg: `长度须 ≤ ${s.maxLength}` });
    if (s.pattern && !rx(s.pattern).test(data)) errs.push({ path, msg: `不匹配 ${s.pattern}` });
  }
  if (typeof data === "number") {
    if (s.minimum !== undefined && data < s.minimum) errs.push({ path, msg: `须 ≥ ${s.minimum}` });
    if (s.maximum !== undefined && data > s.maximum) errs.push({ path, msg: `须 ≤ ${s.maximum}` });
    if (s.exclusiveMinimum !== undefined && data <= s.exclusiveMinimum) errs.push({ path, msg: `须 > ${s.exclusiveMinimum}` });
    if (s.exclusiveMaximum !== undefined && data >= s.exclusiveMaximum) errs.push({ path, msg: `须 < ${s.exclusiveMaximum}` });
  }
  if (Array.isArray(data)) {
    if (s.minItems !== undefined && data.length < s.minItems) errs.push({ path, msg: `至少 ${s.minItems} 项` });
    if (s.maxItems !== undefined && data.length > s.maxItems) errs.push({ path, msg: `至多 ${s.maxItems} 项` });
    if (s.uniqueItems && new Set(data.map((x) => JSON.stringify(x))).size !== data.length) errs.push({ path, msg: "项不得重复" });
    if (s.items) data.forEach((d, i) => schemaCheck(d, s.items, `${path}[${i}]`, errs));
  } else if (data && typeof data === "object") {
    for (const k of s.required ?? []) if (!(k in data)) errs.push({ path: `${path}.${k}`, msg: "缺少必填字段" });
    if (s.propertyNames) for (const k of Object.keys(data)) schemaCheck(k, s.propertyNames, `${path}{${k}}`, errs);
    for (const [k, v] of Object.entries(data)) {
      if (s.properties?.[k]) schemaCheck(v, s.properties[k], `${path}.${k}`, errs);
      else if (s.additionalProperties === false) errs.push({ path: `${path}.${k}`, msg: "不允许的额外字段" });
      else if (s.additionalProperties && typeof s.additionalProperties === "object") schemaCheck(v, s.additionalProperties, `${path}.${k}`, errs);
    }
  }
  return errs;
}

const dialectErrors = assertDialect(SCHEMA);
if (dialectErrors.length) throw new Error(`dci.schema.json 超出契约方言：\n${dialectErrors.join("\n")}`);

// ───────── ID 索引：由 schema 驱动，覆盖全部嵌套实体 ─────────
const NESTED_PREFIX = { contract: "PRJ", "graph.edges[]": "EDGE", visualDirection: "VD", "visualDirection.motifs[]": "MOT", originality: "ORI", "scenes[].beats[]": "BEAT" };
export const ID_PATHS = { ...NESTED_PREFIX, ...Object.fromEntries(Object.entries(COLLECTIONS).map(([k, p]) => [`${k}[]`, p])) };

function walkIds(data, schema, tpl, path, cb) {
  const s = deref(schema);
  if (Array.isArray(data) && s.items) data.forEach((d, i) => walkIds(d, s.items, `${tpl}[]`, `${path}[${i}]`, cb));
  else if (data && typeof data === "object" && !Array.isArray(data) && s.properties) {
    for (const [k, v] of Object.entries(data)) {
      if (!s.properties[k]) continue;
      if (k === "id" && s.properties.id.$ref?.endsWith("/Id")) cb(v, tpl, path);
      else walkIds(v, s.properties[k], tpl ? `${tpl}.${k}` : k, `${path}.${k}`, cb);
    }
  }
}

function buildIndex(b) {
  const idx = new Map(), dup = [], bad = [], unmapped = [];
  walkIds(b, SCHEMA, "", "$", (id, tpl, path) => {
    if (typeof id !== "string") return;
    const expect = ID_PATHS[tpl];
    if (!expect) unmapped.push(`${path}：ID 路径 ${tpl} 未登记前缀（schema 新增实体须同步 ID_PATHS）`);
    else if (pre(id) !== expect) bad.push(`${id} 前缀应为 ${expect}-（${tpl}）`);
    if (idx.has(id)) dup.push(id);
    else idx.set(id, tpl);
  });
  return { idx, dup, bad, unmapped };
}

/** 引用键 → 允许的实体前缀。ANY_REF 中的键只检查存在性（可指向任意实体）。 */
export const REF_TYPES = {
  speakerId: ["CHAR"], characterId: ["CHAR"], pressureOn: ["CHAR"], characters: ["CHAR"], sceneId: ["SC"], episodeId: ["EP"], shotId: ["SH"],
  taskId: ["TASK"], adapterId: ["CAP"], locationId: ["LOC"], assetId: ["ASSET"], lockId: ["LOCK"], lockIds: ["LOCK"], lookdevAnchorIds: ["ASSET"],
  motifIds: ["MOT"], eventId: ["EVENT"], basisEventId: ["EVENT"], triggerId: ["EVENT", "DEC", "FS"], decId: ["DEC"], promotedBy: ["DEC"],
  holder: ["CHAR", "LOC"], location: ["LOC"], fromId: ["EVENT", "FS", "DEC"], alsoFrom: ["EVENT", "FS", "DEC"], setupIds: ["EVENT", "FS"],
  explains: ["EVENT", "CHG"], retryOf: ["TASK"], outputMediaIds: ["MEDIA"], dialogueIds: ["DLG"],
  changes: ["EVENT", "CHG"], refs: ["ASSET", "MEDIA"], 
};
export const ANY_REF = new Set(["plannedPayoff", "targetId", "subject", "ownerId", "causes", "consequences", "unresolved", "added", "changed", "removed", "downstream", "affected", "at", "basis", "from", "to", "targetIds"]);

function walkRefs(data, schema, key, path, cb) {
  const s = deref(schema);
  if (schema.$ref?.endsWith("/Id")) { if (typeof data === "string" && key !== "id") cb(data, key, path); return; }
  if (Array.isArray(data) && s.items) data.forEach((d, i) => walkRefs(d, s.items, key, `${path}[${i}]`, cb));
  else if (data && typeof data === "object" && !Array.isArray(data)) {
    for (const [k, v] of Object.entries(data)) {
      if (s.properties?.[k]) walkRefs(v, s.properties[k], k, `${path}.${k}`, cb);
      else if (s.additionalProperties && typeof s.additionalProperties === "object") walkRefs(v, s.additionalProperties, key, `${path}.${k}`, cb);
    }
  }
}

/** 因果图时间序：同场按数组序，跨场按场序；任一侧无场景信息返回 null（不猜测）。 */
const earlier = (c, a, z) => {
  const pa = c.evPos.get(a), pz = c.evPos.get(z);
  if (!pa || !pz || pa[0] === undefined || pz[0] === undefined) return null;
  return pa[0] !== pz[0] ? pa[0] < pz[0] : pa[1] < pz[1];
};

// ───────── 上下文 ─────────
function ctxOf(b) {
  const ids = buildIndex(b);
  const by = (k) => new Map(arr(b[k]).map((o) => [o.id, o]));
  const sceneOrder = new Map();
  let n = 0;
  const epOrder = new Map(arr(b.episodes).map((e, i) => [e.id, i]));
  [...arr(b.scenes)].sort((x, y) => (epOrder.get(x.episodeId) ?? 0) - (epOrder.get(y.episodeId) ?? 0)).forEach((s) => sceneOrder.set(s.id, n++));
  const evPos = new Map(arr(b.events).map((e, i) => [e.id, [sceneOrder.get(e.sceneId), i]]));
  return {
    b, ids, idx: ids.idx, profiles: allProfiles(b), sceneOrder, epOrder, evPos,
    tier: b.contract?.tier, asset: by("assets"), shot: by("shots"), scene: by("scenes"), event: by("events"), char: by("characters"),
    task: by("tasks"), media: by("media"), lock: by("locks"), dec: by("decisions"), fact: by("facts"), qa: arr(b.mediaQA),
  };
}


/** H06 的逐维接缝比较：十维逐一比较；缺失=UNVERIFIED；差异须由 explains 指向的 EVENT/CHG 解释，且该变化已列入 changes。 */
function compareSeam(c, p, s, out) {
  const po = p.out ?? {}, si = s.in ?? {}, pa = po.state ?? {}, ia = si.state ?? {};
  const listed = new Set([...arr(po.changes), ...arr(si.changes)]), used = new Set(), unverified = [], tag = `${p.id}→${s.id}`;
  const val = (seam, st, d) => (ne(st[d]) ? st[d].trim() : d === "动作阶段" && seam.phase && seam.phase !== "无" ? seam.phase : undefined);
  for (const d of SEAM_DIMS) {
    const x = val(po, pa, d), y = val(si, ia, d);
    if (x === undefined && y === undefined) { unverified.push(`${d}（双方缺失）`); continue; }
    if (x === undefined || y === undefined) { unverified.push(`${d}（仅${x === undefined ? "后镜入点" : "前镜出点"}有值）`); continue; }
    if (x === y) continue;
    const ref = si.explains?.[d] ?? po.explains?.[d];
    if (!ref) out.push(fail(`${tag} 维度「${d}」不一致（${x} ≠ ${y}）且无对应 EVENT/CHG 解释（explains.${d}）`, s.id));
    else if (!["EVENT", "CHG"].includes(pre(ref))) out.push(fail(`${tag} 维度「${d}」的解释 ${ref} 须为 EVENT/CHG`, s.id));
    else if (!c.idx.has(ref)) out.push(fail(`${tag} 维度「${d}」的解释 ${ref} 不存在`, s.id));
    else if (!listed.has(ref)) out.push(fail(`${tag} 维度「${d}」的解释 ${ref} 未列入 changes（无关或未登记的变化记录不能豁免差异）`, s.id));
    else used.add(ref);
  }
  for (const id of listed) if (!used.has(id)) out.push(warn(`${tag} changes 中的 ${id} 没有解释任何维度差异`, s.id));
  if (unverified.length) out.push(unv(`${tag} 接缝维度未验证：${unverified.join("；")}`, s.id));
}

// ───────── 硬门禁 ─────────
export const VALIDATORS = {
  H01(c) {
    const e = schemaCheck(c.b, SCHEMA);
    return e.map((x) => fail(x.msg, x.path));
  },

  H02(c) {
    const { dup, bad, unmapped } = c.ids;
    return [...dup.map((id) => fail(`ID 重复：${id}`, id)), ...bad.map((m) => fail(m)), ...unmapped.map((m) => fail(m))];
  },

  H03(c) {
    const out = [];
    walkRefs(c.b, SCHEMA, "", "$", (id, key, path) => {
      if (key === "adapterId" ? !c.profiles.has(id) : !c.idx.has(id)) out.push(fail(`悬空引用 ${id}`, path)); // adapterId 同时可指向内置档案
      else if (key === "adapterId") { if (pre(id) !== "CAP") out.push(fail(`adapterId 须引用 CAP-，实为 ${id}`, path)); }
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
    for (const s of arr(b.shots)) {
      const i = s.in ?? {}, o = s.out ?? {};
      for (const side of ["in", "out"]) for (const k of [...Object.keys(s[side]?.state ?? {}), ...Object.keys(s[side]?.explains ?? {})]) if (!SEAM_DIMS.includes(k)) out.push(fail(`${s.id}.${side} 含非法维度 ${k}`, s.id));
      if (i.from?.startsWith("SH-")) {
        const p = c.shot.get(i.from);
        if (!p) out.push(fail(`${s.id} 入点承接不存在的 ${i.from}`, s.id));
        else if (p.out?.to !== s.id) out.push(fail(`${s.id} 入点承接 ${p.id}，但 ${p.id} 的出点为 ${p.out?.to ?? "空"}（须互指）`, s.id));
        else compareSeam(c, p, s, out);
      } else if (i.from === "断裂") { if (!i.break) out.push(fail(`${s.id} 有意断裂须写 break.nature 与回归锚点`, s.id)); }
      else if (i.from === "首镜") { if ([...c.shot.values()].some((p) => p.out?.to === s.id)) out.push(fail(`${s.id} 标为首镜，却被其他镜头出点指向`, s.id)); }
      else if (!i.from) out.push(fail(`${s.id} 入点缺少 from（首镜 | SH-xxx | 断裂）`, s.id));
      if (o.to?.startsWith("SH-")) {
        const n = c.shot.get(o.to);
        if (!n) out.push(fail(`${s.id} 出点指向不存在的 ${o.to}`, s.id));
        else if (n.in?.from !== s.id) out.push(fail(`${s.id} 出点交 ${n.id}，但 ${n.id} 入点为 ${n.in?.from ?? "空"}（须互指）`, s.id));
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
        for (const k of ["source", "constraint", "forcedAction"]) if (!ne(e.pressureDetail?.[k])) out.push(fail(`${e.id} 未来压力须写明 ${k}（来源/约束/被迫采取的行动）`, e.id));
        if (!e.fromId && !e.origin) out.push(fail(`${e.id} 关键行动须有前因 fromId，或标 origin`, e.id));
      }
      if (e.origin && e.fromId) out.push(fail(`${e.id} 既标 origin 又声明 fromId`, e.id));
      if (e.reversal) {
        for (const k of ["infoAccess", "trigger", "hindsight"]) if (!ne(e.reversal[k])) out.push(fail(`${e.id} 反转缺少 ${k}（信息权限/触发机制/回看必然性）`, e.id));
        if (!arr(e.reversal.setupIds).length) out.push(fail(`${e.id} 反转须列出前置事实 setupIds`, e.id));
        for (const id of arr(e.reversal.setupIds)) if (c.event.has(id) && earlier(c, e.id, id) === true) out.push(fail(`${e.id} 反转的前置事实 ${id} 晚于反转本身`, e.id));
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
      if (cur.length && !cur.some((e) => [e.fromId, ...arr(e.alsoFrom)].some((x) => x && prev.has(x)))) out.push(warn(`场 ${list[i].id} 没有承接上一场 ${list[i - 1].id} 事件的前因（下一场测试）`, list[i].id));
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
    const keys = new Map(), batches = new Map();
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
          if (!Number.isFinite(a.costCeiling) || a.costCeiling < 0) out.push(fail(`${t.id} 授权缺少有效（有限、非负）的 costCeiling`, t.id));
          else if (t.cost.estimate > a.costCeiling + 1e-9) out.push(fail(`${t.id} 预估成本 ${t.cost.estimate} 超过授权上限 ${a.costCeiling}`, t.id));
          if (!Number.isFinite(a.batchCap) || a.batchCap < 0) out.push(fail(`${t.id} 授权缺少有效（有限、非负）的 batchCap`, t.id));
          const prof = c.profiles.get(t.adapterId);
          if (prof && costOf(prof, t) === null && a.acceptedUnknownCost !== true) out.push(fail(`${t.id} 成本未知，授权须显式 acceptedUnknownCost（estimate=0 不代表免费）`, t.id));
          if (prof && t.cost.estimate > 0 && !prof.source?.verifiedAt && a.acceptedUnverifiedProfile !== true) out.push(fail(`${t.id} 付费任务使用未核实档案，授权须显式 acceptedUnverifiedProfile`, t.id));
          if (ne(a.batchId)) (batches.get(a.batchId) ?? batches.set(a.batchId, []).get(a.batchId)).push(t);
        }
      } else if (t.authorization) out.push(fail(`${t.id} 状态 ${t.status} 不应保留授权（内容变化须清除授权）`, t.id));
      if (r >= rank("submitted")) {
        const sync = c.profiles.get(t.adapterId)?.async?.polling === false;
        if (!t.submittedAt) out.push(fail(`${t.id} 已提交但缺少 submittedAt`, t.id));
        if (!sync && !t.externalTaskId) out.push(fail(`${t.id} 异步任务已提交但缺少外部任务 ID`, t.id));
      }
    }
    for (const [bid, list] of batches) {
      const caps = new Set(list.map((t) => t.authorization.batchCap));
      if (caps.size > 1) out.push(fail(`批次 ${bid} 内成员的 batchCap 不一致`, bid));
      const cap = Math.min(...caps), total = list.reduce((a, t) => a + t.cost.estimate, 0);
      if (Number.isFinite(cap) && total > cap + 1e-9) out.push(fail(`批次 ${bid} 成本合计 ${total} 超过批次上限 ${cap}`, bid));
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
      if (e.from === e.to) out.push(fail(`${e.id} 自环：起点与终点相同`, e.id));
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
    const out = [], aCount = chars.filter((x) => x.grade === "A").length;
    for (const ch of chars) {
      if (ch.grade === "C") continue; // C 级：轻量记录，不强制建立持久档案
      if (!ne(ch.identity)) out.push(fail(`${ch.id} ${ch.grade} 级人物缺少 Identity`, ch.id));
      if (!ne(ch.visual?.anchor)) out.push(fail(`${ch.id} 缺少 Visual 身份锚点`, ch.id));
      if (!ne(ch.voice?.fingerprint)) out.push(fail(`${ch.id} 缺少 Voice 声纹描述`, ch.id));
      if (ch.grade === "B") {
        if (!ne(ch.psychology?.summary)) out.push(fail(`${ch.id} B 级人物须有一句话 Psychology（psychology.summary）`, ch.id));
        continue;
      }
      const p = ch.psychology ?? {};
      for (const k of ["want", "fear", "belief", "secret", "contradiction", "bottomLine", "blindSpot", "defense", "actionStrategy", "strategyChangeCondition"]) if (!ne(p[k])) out.push(fail(`${ch.id} A 级人物 Psychology.${k} 为空`, ch.id));
      const dp = arr(ch.decisionPolicy);
      if (!ne(p.decisionMechanism) && !dp.length) out.push(fail(`${ch.id} A 级人物须有 Decision Policy（decisionPolicy 或 psychology.decisionMechanism）`, ch.id));
      for (const [k, x] of dp.entries()) if (!ne(x.pressure) || !ne(x.judgement)) out.push(fail(`${ch.id}.decisionPolicy[${k}] 须写明压力与判断`, ch.id));
      if (!ch.voice?.lockId) out.push(fail(`${ch.id} A 级人物须有配音锁 voice.lockId`, ch.id));
      else if (c.lock.has(ch.voice.lockId) && c.lock.get(ch.voice.lockId).kind !== "voice") out.push(fail(`${ch.id} voice.lockId ${ch.voice.lockId} 不是 voice 类 LOCK`, ch.id));
      if (!arr(ch.relationships).length && aCount > 1) out.push(fail(`${ch.id} A 级人物须有 Relationship（信任/债务/权力/信息）`, ch.id));
      for (const r of arr(ch.relationships)) {
        if (c.idx.has(r.targetId) && pre(r.targetId) !== "CHAR") out.push(fail(`${ch.id} 关系对象 ${r.targetId} 须为 CHAR`, ch.id));
        if (r.targetId === ch.id) out.push(fail(`${ch.id} 关系对象不能是自己`, ch.id));
        if (!["stance", "debt", "leverage", "trust", "knows"].some((k) => ne(r[k]))) out.push(fail(`${ch.id}→${r.targetId} 关系须至少写明立场/债务/筹码/信任/信息之一`, ch.id));
      }
      const a = ch.arcState;
      if (!a?.stage) { out.push(fail(`${ch.id} A 级人物须有 Arc State`, ch.id)); continue; }
      if (!a.basisEventId) out.push(fail(`${ch.id} 弧线阶段「${a.stage}」缺少事件依据 basisEventId`, ch.id));
      if (["选择", "付价", "重组", "新策略"].includes(a.stage) && !a.changeKind) out.push(fail(`${ch.id} 弧线阶段「${a.stage}」须标明变化类型 changeKind（情绪/策略/信念/身份）`, ch.id));
      if (["付价", "重组", "新策略"].includes(a.stage)) {
        if (!ne(a.cost)) out.push(fail(`${ch.id} 弧线阶段「${a.stage}」须写实际代价 cost`, ch.id));
        if (!ne(a.observableChange)) out.push(fail(`${ch.id} 弧线阶段「${a.stage}」须写可观察的行为变化 observableChange`, ch.id));
        const ev = c.event.get(a.basisEventId);
        if (ev) {
          if (!ev.keyAction || !ne(ev.gate?.cost)) out.push(fail(`${ch.id} 弧线依据 ${ev.id} 须是带七环行动门代价（gate.cost）的关键行动`, ch.id));
          if (![...arr(ev.characters), ...arr(ev.pressureOn)].includes(ch.id)) out.push(fail(`${ch.id} 弧线依据 ${ev.id} 与该人物无关（characters/pressureOn 未含）`, ch.id));
        }
      }
      if (a.changeKind === "identity" && !ne(a.cost)) out.push(fail(`${ch.id} 身份变化必须写实际代价 cost`, ch.id));
    }
    return out;
  },

  H21(c) {
    const v = c.b.visualDirection, out = [];
    if (!v) return tierRank(c.tier) >= 1 ? [fail("T1/T2 项目必须有 visualDirection（视觉概念体系）")] : NA("T0 未提供视觉概念体系");
    // 结构性必填/数量/非空由 schema 负责（H01）；此处只做跨对象与适用性判断。
    if (!ne(v.thesis)) out.push(fail("视觉主张 thesis 为空"));
    if (!ne(v.concept)) out.push(fail("视觉概念 concept 为空"));
    for (const k of ["theme", "world", "character", "emotionalThesis"]) if (!ne(v.derivedFrom?.[k])) out.push(fail(`视觉方向未从「${k}」推导（derivedFrom.${k}）`));
    for (const k of ["color", "form", "material", "light", "space", "composition"]) if (!ne(v.grammar?.[k])) out.push(fail(`视觉语法缺少 ${k}`));
    const moving = c.b.contract.medium !== "static-comic" && arr(c.b.shots).some((s) => s.camera?.movement?.type && s.camera.movement.type !== "固定");
    if (moving && !ne(v.grammar?.cameraMovement)) out.push(fail("含摄影机运动的动态媒介须写视觉语法 cameraMovement"));
    const anchors = arr(v.lookdev?.anchors);
    for (const a of anchors) {
      const as = c.asset.get(a.assetId);
      if (as && as.status !== "REF" && as.status !== "MEDIA") out.push(unv(`锚点 ${a.assetId} 状态 ${as.status}：尚非真实素材`, a.assetId));
    }
    const seen = new Map();
    for (const m of arr(v.motifs)) {
      const k = String(m.meaning ?? "").trim();
      if (!k) out.push(fail(`母题 ${m.id} 意义为空`, m.id));
      else if (seen.has(k)) out.push(fail(`母题 ${m.id} 与 ${seen.get(k)} 意义相同（母题意义全作品唯一）`, m.id));
      else seen.set(k, m.id);
    }
    const motifIds = new Set(arr(v.motifs).map((m) => m.id)), anchorIds = new Set(anchors.map((a) => a.assetId));
    for (const s of arr(c.b.shots)) {
      for (const id of arr(s.visual?.motifIds)) if (!motifIds.has(id)) out.push(fail(`${s.id} 使用了未在视觉方向登记的母题 ${id}`, s.id));
      for (const id of arr(s.visual?.lookdevAnchorIds)) if (!anchorIds.has(id)) out.push(fail(`${s.id} 引用的锚点 ${id} 不在 Lookdev 锚点中`, s.id));
    }
    if (arr(v.acceptance).some((x) => x.method === "real-media") && !c.qa.some((q) => (q.stage === "visual" || q.stage === "media") && q.verdict === "PASS" && q.inspected?.viewed)) out.push(unv("视觉验收（real-media）尚无基于真实画面观看的 PASS MEDIA QA：设计说明不能替代验收"));
    return out;
  },

  H22(c) {
    const o = c.b.originality, out = [], t1 = tierRank(c.tier) >= 1, author = String(c.b.contract.author ?? "").trim().toLowerCase();
    if (!o) return t1 ? [fail("T1/T2 项目必须有 originality（原创性档案）")] : NA("T0 未提供原创性档案");
    if (!ne(o.hypothesis)) out.push(fail("缺少原创性假设（本作与类型惯例的差异在于 X）"));
    if (arr(o.genreConventions).filter((g) => ne(g.choice)).length < 3) out.push(fail("类型惯例对照至少列出 3 项（choice 非空）"));
    if (!arr(o.genreConventions).some((g) => g.adopted === false)) out.push(warn("没有任何一项惯例被明确放弃：差异假设缺少依据"));
    // 结构同构：逐维比较，结论必须与维度一致
    const checks = arr(o.isomorphismChecks);
    for (const x of checks) {
      if (x.verdict === "isomorphic") out.push(fail(`与「${x.against}」同构且无新的因果断言，视为重复创意`));
      if (x.verdict === "isomorphic-with-new-causality" && !ne(x.newCausality)) out.push(fail(`与「${x.against}」同构但未写明新的因果断言（newCausality）`));
      if (!x.dimensions) out.push(unv(`与「${x.against}」只有结论，没有逐维结构比较（dimensions）`));
      else {
        const miss = ISO_DIMS.filter((d) => !x.dimensions[d]);
        if (miss.length) out.push(unv(`与「${x.against}」的结构比较缺少维度：${miss.join("、")}`));
        else if (x.verdict === "distinct" && ISO_DIMS.every((d) => x.dimensions[d] === "same")) out.push(fail(`与「${x.against}」六维全同，不得判 distinct`));
        else if (x.verdict === "distinct" && x.dimensions.mechanism === "same" && x.dimensions.causalStructure === "same") out.push(fail(`与「${x.against}」机制与因果结构均相同，不得判 distinct`));
      }
      if (!ne(x.reference?.ref) || !ne(x.reference?.locator)) out.push(unv(`对照作品「${x.against}」缺少外部来源与定位（reference.ref/locator）`));
    }
    if (!checks.length) out.push(unv("尚未做同构识别（结构对照已知作品）"));
    // 反事实
    const cf = arr(o.counterfactuals);
    if (!cf.length) out.push(fail("缺少反事实检验"));
    const mech = cf.find((x) => x.kind === "remove-mechanism" || (!x.kind && /机制|mechanism/i.test(x.removed)));
    if (!mech) out.push(fail("反事实检验必须包含「去掉独特机制」一项（kind=remove-mechanism）"));
    else if (mech.storyStillWorks) out.push(fail("去掉独特机制后故事仍成立：机制不是必要的，发动机不成立"));
    if (cf.length && new Set(cf.map((x) => x.kind).filter(Boolean)).size < 3) out.push(warn("反事实检验宜覆盖去机制/替主角/替选择/改条件中的至少 3 类"));
    if (cf.some((x) => x.kind === "replace-protagonist" && x.storyStillWorks === true)) out.push(warn("替换主角后故事仍成立：人物选择可能不具不可替代性"));
    const alt = o.alternatives;
    if (alt && alt.aDiffersFromB === false && !(ne(alt.C) && ne(alt.sharedPremise))) out.push(fail("A/B 无实质差异时须写共享前提并给出打破它的 C 方案"));
    // 独特机制必须落到具体事件
    if (t1) {
      const eff = arr(c.b.contract.engine?.mechanismEffects);
      if (!eff.length) out.push(fail("独特机制未落到任何改变选择/进程/升级/结局的 EVENT（contract.engine.mechanismEffects）"));
    }
    // 证据链：Claim → Reference → Evidence → Review
    const PLACEHOLDER = /example\.(com|org)|\bTODO\b|\bTBD\b|待补|待定|占位|lorem/i;
    for (const cl of arr(o.claims)) {
      if (cl.level !== "verified") continue;
      const tag = `原创性主张「${String(cl.statement ?? "").slice(0, 20)}」`, ev = cl.evidence;
      if (!ev || ev.type === "self-assessment" || !ne(ev.ref)) { out.push(fail(`${tag} 标为 verified，但没有外部证据（模型自我评价不是证据）`)); continue; }
      if (PLACEHOLDER.test(ev.ref) || PLACEHOLDER.test(ev.locator ?? "")) out.push(fail(`${tag} 的证据引用是占位内容`));
      if (ev.type !== "human-review" && !/^(https?:\/\/|doi:|isbn:)/i.test(ev.ref.trim())) out.push(fail(`${tag} 的外部来源须为 URL/doi:/isbn: 引用`));
      if (!ne(ev.locator)) out.push(fail(`${tag} 缺少准确定位（evidence.locator）`));
      if (ev.type !== "human-review" && !ne(ev.retrievedAt)) out.push(fail(`${tag} 缺少检索日期（evidence.retrievedAt）`));
      if (!ne(ev.verifiedBy)) out.push(fail(`${tag} 缺少独立核验者（evidence.verifiedBy）`));
      else if (ev.verifiedBy.trim().toLowerCase() === author) out.push(fail(`${tag} 核验者与作者相同：须独立核验`));
    }
    if (!arr(o.claims).some((cl) => cl.level === "verified")) out.push(unv("没有任何已验证的原创性主张：原创性仅为推断/未经验证"));
    return out;
  },

  H23(c) {
    const out = [], b = c.b;
    if (!arr(b.events).length) return NA("无事件");
    const edges = arr(b.graph?.edges).filter((e) => e.verb === "causes");
    const adj = new Map();
    const link = (from, to) => { if (!adj.has(from)) adj.set(from, new Set()); adj.get(from).add(to); };
    for (const e of edges) {
      if (!ne(e.mechanism)) out.push(fail(`${e.id} causes 边缺少 mechanism：时间顺序（precedes）或相关（correlates）不是因果`, e.id));
      else if (e.mechanism.trim().length < 6) out.push(warn(`${e.id} mechanism 过短，难以构成因果解释`, e.id));
      for (const end of ["from", "to"]) if (!c.idx.has(e[end])) out.push(fail(`${e.id} causes 边端点 ${e[end]} 悬空`, e.id));
      if (e.from === e.to) { out.push(fail(`${e.id} causes 自环`, e.id)); continue; }
      link(e.from, e.to);
      if (c.event.has(e.from) && c.event.has(e.to)) {
        if (earlier(c, e.to, e.from) === true) out.push(fail(`${e.id} ${e.from}→${e.to}：结果早于原因，时间倒置`, e.id));
        const eff = c.event.get(e.to);
        if (eff.fromId !== e.from && !arr(eff.alsoFrom).includes(e.from)) out.push(fail(`${e.id} 声明 ${e.from}→${e.to}，但 ${e.to} 未在 fromId/alsoFrom 声明该前因（声明不一致）`, e.id));
      }
    }
    for (const e of arr(b.events)) {
      for (const from of [e.fromId, ...arr(e.alsoFrom)].filter(Boolean)) {
        if (from === e.id) { out.push(fail(`${e.id} 以自身为前因`, e.id)); continue; }
        link(from, e.id);
        if (pre(from) !== "EVENT") continue;
        const cause = c.event.get(from);
        if (!cause) continue; // 悬空由 H03 报告
        if (earlier(c, e.id, cause.id) === true) out.push(fail(`${e.id} 的前因 ${cause.id} 发生在更晚的位置：因果倒置`, e.id));
        if (!edges.some((g) => g.from === cause.id && g.to === e.id)) {
          if (c.tier === "T2") out.push(fail(`T2：${e.id} 声明前因 ${cause.id}，但图谱缺少对应的 causes 边`, e.id));
          else if (edges.length) out.push(warn(`${e.id} 声明前因 ${cause.id}，图谱无对应 causes 边`, e.id));
        }
      }
    }
    // 完整 causes 子图（fromId/alsoFrom + 图谱边）环检测
    const nxt = new Map([...adj].map(([k, v]) => [k, [...v]]));
    const color = new Map(), cycles = [];
    for (const start of nxt.keys()) {
      if (color.has(start)) continue;
      const stack = [[start, 0]], trail = [start];
      color.set(start, 1);
      while (stack.length) {
        const top = stack[stack.length - 1], list = nxt.get(top[0]) ?? [];
        if (top[1] >= list.length) { color.set(top[0], 2); stack.pop(); trail.pop(); continue; }
        const n = list[top[1]++];
        if (color.get(n) === 1) cycles.push([...trail.slice(trail.indexOf(n)), n]);
        else if (!color.has(n)) { color.set(n, 1); stack.push([n, 0]); trail.push(n); }
      }
    }
    for (const cy of cycles) out.push(fail(`因果环：${cy.join(" → ")}`, cy[0]));
    // 跨集前因：Snapshot.causes 须指向更早集的真实出去压力
    for (const sn of arr(b.snapshots)) {
      const at = c.epOrder.get(sn.episodeId);
      for (const id of arr(sn.causes)) {
        const ev = c.event.get(id), ep = arr(b.episodes).find((x) => x.id === id);
        let epIdx, hasPressure;
        if (ev) { epIdx = c.epOrder.get(c.scene.get(ev.sceneId)?.episodeId); hasPressure = ne(ev.futurePressure); }
        else if (ep) { epIdx = c.epOrder.get(ep.id); hasPressure = ne(ep.exitPressure); }
        else if (c.idx.has(id)) { out.push(fail(`${sn.id} 的跨集前因 ${id} 须为 EVENT 或 EP（上集的真实事件/出去压力）`, sn.id)); continue; }
        else continue;
        if (!hasPressure) out.push(fail(`${sn.id} 的前因 ${id} 没有出去压力（futurePressure/exitPressure）`, sn.id));
        if (epIdx !== undefined && at !== undefined && epIdx >= at) out.push(fail(`${sn.id} 的前因 ${id} 不在更早的集`, sn.id));
      }
    }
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
      if (p.mode === "dry-run" && arr(p.outputs).length) out.push(fail(`${p.id} dry-run 不产媒体，outputs 须为空`, p.id));
      if (p.async.polling && !ne(p.async.taskIdField)) out.push(fail(`${p.id} 异步档案须声明 taskIdField`, p.id));
      if (p.cost.unit === "unknown") out.push(unv(`${p.id} 成本未知：任务须显式 acceptedUnknownCost 授权后才能执行`, p.id));
      if ((p.cost.unit === "per-item" || p.cost.unit === "per-second") && !(Number.isFinite(p.cost.rate) && ne(p.cost.currency))) out.push(fail(`${p.id} ${p.cost.unit} 计价须有有限的 rate 与 currency`, p.id));
      if (p.mode === "dry-run" && p.cost.unit !== "free") out.push(fail(`${p.id} dry-run 不产生费用，cost.unit 须为 free`, p.id));
      for (const e of p.errors) if (e.retry !== "never" && !Number.isInteger(e.maxRetries)) out.push(fail(`${p.id} ${e.class} 允许重试（${e.retry}）须声明 maxRetries`, p.id));
      if (["mcp", "host-tool", "http"].includes(p.connector.kind) && !ne(p.connector.ref)) out.push(fail(`${p.id} ${p.connector.kind} 连接器须声明 ref`, p.id));
      if ((p.mode === "api" || p.mode === "local-tool") && !arr(p.outputs).length) out.push(fail(`${p.id} ${p.mode} 档案须声明 outputs`, p.id));
      if (p.source?.verifiedAt && (!ne(p.source.doc) || Number.isNaN(Date.parse(p.source.verifiedAt)) || Date.parse(p.source.verifiedAt) > Date.now())) out.push(fail(`${p.id} 核实日期须为有效的过去日期并附来源文档`, p.id));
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
