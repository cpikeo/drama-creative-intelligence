// 生产生命周期：Capability Profile → Task Spec → Preflight → Preview → Authorization → Execute → Collect → Inspect
// 状态写回 bundle（单一事实）。写前日志：提交前先落盘 submitted，崩溃后只收集、不盲目重投。
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { AdapterError, imageSize, measureLoudness, probeMedia, ratioString, sniff } from "./adapters/common.mjs";
import { adapterFor, allProfiles } from "./adapters/registry.mjs";

export const STATUS_ORDER = ["draft", "preflighted", "previewed", "authorized", "submitted", "running", "collected", "inspected"];
export const rank = (s) => STATUS_ORDER.indexOf(s);

export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  return JSON.stringify(v === undefined ? null : v);
}
export const sha256 = (x) => createHash("sha256").update(x).digest("hex");
/** 规格哈希：任何影响产物的字段改变都会改变它，使原授权失效。 */
export const specHashOf = (t) => `sha256:${sha256(canonical({ modality: t.modality, adapterId: t.adapterId, shotId: t.shotId ?? null, spec: t.spec }))}`;

export function aspectMatches(a, b, tol = 0.02) {
  const p = (s) => { const m = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(String(s)); return m ? +m[1] / +m[2] : null; };
  const x = p(a), y = p(b);
  return x !== null && y !== null && Math.abs(x - y) / y <= tol;
}

/** 成本算术：返回有限 number；未知（含任何非有限输入）返回 null。 */
export function costOf(profile, task) {
  const q = task.spec?.quantity ?? 1;
  const rate = profile?.cost?.rate;
  if (!Number.isFinite(q)) return null;
  switch (profile?.cost?.unit) {
    case "free": return 0;
    case "per-item": return Number.isFinite(rate) ? rate * q : null;
    case "per-second": return Number.isFinite(rate) && Number.isFinite(task.spec?.durationSeconds) ? rate * task.spec.durationSeconds * q : null;
    default: return null;
  }
}

function refInfo(bundle, id) {
  if (id.startsWith("MEDIA-")) return bundle.media?.some((m) => m.id === id) ? { kind: "media", real: true } : null;
  const a = bundle.assets?.find((x) => x.id === id);
  return a ? { kind: a.kind, real: a.status === "REF" || a.status === "MEDIA" } : null;
}

/**
 * 对照 Profile 逐项预检。返回 [{sev:'fail'|'unverified'|'warn', msg}]。
 * opts.env：执行环境；提供时按 profile.params[].env 解析环境变量回退，缺失即 fail；未提供（静态检查）则记 unverified。
 */
export function preflightTask(bundle, task, profile, { env } = {}) {
  const out = [];
  const add = (sev, msg) => out.push({ sev, msg });
  if (!profile) { add("fail", `适配器档案 ${task.adapterId} 不存在`); return out; }
  if (profile.modality !== task.modality) add("fail", `模态 ${task.modality} 与档案 ${profile.modality} 不符`);
  const s = task.spec ?? {};
  for (const k of profile.requiredSpec ?? []) {
    const v = s[k];
    const ok = k === "prompt" ? typeof v === "string" && v.trim().length > 0 : k === "refs" ? Array.isArray(v) && v.length > 0 : v !== undefined && v !== null && v !== "";
    if (!ok) add("fail", `缺少必填 spec.${k}`);
  }
  if (s.quantity !== undefined && !(Number.isInteger(s.quantity) && s.quantity >= 1)) add("fail", "spec.quantity 须为 ≥1 的整数");
  if (profile.aspects.length) {
    if (!s.aspect) add("fail", "缺少 spec.aspect");
    else if (!profile.aspects.includes(s.aspect)) add("fail", `画幅 ${s.aspect} 不在档案支持范围 [${profile.aspects}]`);
  }
  if (bundle.contract?.aspect && s.aspect && s.aspect !== bundle.contract.aspect) add("warn", `任务画幅 ${s.aspect} 与契约 ${bundle.contract.aspect} 不同`);
  if (profile.duration) {
    const d = s.durationSeconds;
    if (d === undefined) add("fail", "缺少 spec.durationSeconds");
    else if (!Number.isFinite(d) || d <= 0) add("fail", `时长 ${d} 非法`);
    else if (profile.duration.allowed && !profile.duration.allowed.includes(d)) add("fail", `时长 ${d}s 不在允许值 [${profile.duration.allowed}]`);
    else if ((profile.duration.min !== undefined && d < profile.duration.min) || (profile.duration.max !== undefined && d > profile.duration.max)) add("fail", `时长 ${d}s 超出 [${profile.duration.min ?? "-"}, ${profile.duration.max ?? "-"}]`);
  }
  const refs = s.refs ?? [];
  if (refs.length && !profile.references.supported) add("fail", "档案不支持参考输入");
  if (refs.length > profile.references.max && profile.references.supported) add("fail", `参考数 ${refs.length} 超过上限 ${profile.references.max}`);
  for (const id of refs) {
    const info = refInfo(bundle, id);
    if (!info) add("fail", `参考 ${id} 不存在`);
    else {
      if (!info.real) add("fail", `参考 ${id} 不是真实素材（status 须为 REF/MEDIA）`);
      if (profile.references.kinds.length && !profile.references.kinds.includes(info.kind)) add("fail", `参考 ${id} 类型 ${info.kind} 不在 [${profile.references.kinds}]`);
    }
  }
  const declared = new Set((profile.params ?? []).map((p) => p.name));
  for (const k of Object.keys(s.params ?? {})) if (!declared.has(k)) add("fail", `参数 ${k} 未在档案 params 中声明（适配器不会使用它）`);
  for (const p of profile.params ?? []) {
    let v = s.params?.[p.name];
    if ((v === undefined || v === "") && p.env) {
      if (env) v = env[p.env] || undefined;
      else if (p.required) { add("unverified", `参数 ${p.name} 须由环境变量 ${p.env} 在执行时提供，静态检查无法验证`); continue; }
    }
    if (p.required && (v === undefined || v === "")) add("fail", `缺少必填参数 ${p.name}${p.env ? `（或设置环境变量 ${p.env}）` : ""}`);
    if (v !== undefined && v !== "") {
      if (p.type === "number" && !(typeof v === "number" && Number.isFinite(v))) add("fail", `参数 ${p.name} 须为有限数字`);
      if (p.type === "string" && typeof v !== "string") add("fail", `参数 ${p.name} 须为字符串`);
      if (p.values && !p.values.includes(String(v))) add("fail", `参数 ${p.name}=${v} 不在 [${p.values}]`);
    }
  }
  const est = task.cost?.estimate;
  if (!Number.isFinite(est) || est < 0) add("fail", "cost.estimate 须为有限的非负数");
  else {
    const c = costOf(profile, task);
    if (c === null) add("unverified", "成本未知：无法校验成本上限；授权须显式 acceptUnknownCost（estimate=0 不代表免费）");
    else if (Math.abs(c - est) > 1e-6) add("fail", `成本算术不符：档案推算 ${c}，任务写 ${est}`);
  }
  if (profile.cost.currency && task.cost?.currency !== profile.cost.currency) add("fail", `币种 ${task.cost?.currency} ≠ 档案 ${profile.cost.currency}`);
  if (!profile.source?.verifiedAt) add("unverified", `档案 ${profile.id} 未核实（verifiedAt 为空）`);
  return out;
}

export const loadBundle = (path) => JSON.parse(readFileSync(path, "utf8"));
export function saveBundle(path, b) {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(b, null, 2)}\n`);
  renameSync(tmp, path);
}

export function makeCtx(bundle, bundlePath, opts = {}) {
  const rootDir = dirname(resolve(bundlePath));
  return {
    env: opts.env ?? process.env,
    fetch: opts.fetch ?? globalThis.fetch,
    timeoutMs: opts.timeoutMs,
    rootDir,
    now: opts.now ?? (() => new Date().toISOString()),
    /** 只解析项目根目录内的文件；越界路径（.. / 绝对路径指向根外）视为不存在。 */
    mediaPath(id) {
      const m = bundle.media?.find((x) => x.id === id);
      if (!m || typeof m.path !== "string") return null;
      const p = resolve(rootDir, m.path);
      if (p !== rootDir && !p.startsWith(rootDir + sep)) return null;
      return existsSync(p) ? p : null;
    },
  };
}

const getTask = (bundle, id) => {
  const t = bundle.tasks?.find((x) => x.id === id);
  if (!t) throw new Error(`任务 ${id} 不存在`);
  return t;
};

/** 规格变化 → 哈希变化 → 清除授权并回到 draft。 */
export function refreshHash(task) {
  const h = specHashOf(task);
  if (task.specHash !== h) {
    task.specHash = h;
    task.authorization = null;
    if (rank(task.status) > 0 && rank(task.status) < rank("submitted")) task.status = "draft";
  }
  return task;
}

export function preflight(bundle, ids, { env } = {}) {
  const profiles = allProfiles(bundle);
  return ids.map((id) => {
    const t = refreshHash(getTask(bundle, id));
    const findings = preflightTask(bundle, t, profiles.get(t.adapterId), { env });
    const blocked = findings.some((f) => f.sev === "fail");
    if (!blocked && t.status === "draft") t.status = "preflighted";
    return { id, ok: !blocked, findings, status: t.status };
  });
}

export function batchIdOf(tasks) {
  return `BATCH_${sha256(tasks.map((t) => `${t.id}@${t.specHash}`).sort().join("|")).slice(0, 12)}`;
}

/** 预览：展示给创作者的内容 = 将执行的内容。 */
export function preview(bundle, ids, { env } = {}) {
  const profiles = allProfiles(bundle);
  const tasks = ids.map((id) => refreshHash(getTask(bundle, id)));
  const rows = tasks.map((t) => {
    const p = profiles.get(t.adapterId);
    const f = preflightTask(bundle, t, p, { env });
    if (f.some((x) => x.sev === "fail")) throw new Error(`${t.id} 预检未通过：${f.filter((x) => x.sev === "fail").map((x) => x.msg).join("；")}`);
    if (rank(t.status) < rank("preflighted")) t.status = "preflighted";
    if (t.status === "preflighted") t.status = "previewed";
    return { id: t.id, modality: t.modality, adapter: t.adapterId, mode: p.mode, specHash: t.specHash, estimate: t.cost.estimate, currency: t.cost.currency, costKnown: costOf(p, t) !== null, caveats: f.filter((x) => x.sev !== "warn").map((x) => x.msg) };
  });
  const total = rows.reduce((a, r) => a + r.estimate, 0);
  return { batchId: batchIdOf(tasks), tasks: rows, total, currency: rows[0]?.currency ?? "CNY", unknownCost: rows.filter((r) => !r.costKnown).map((r) => r.id) };
}

const EPS = 1e-9;
const finiteNonNeg = (x) => typeof x === "number" && Number.isFinite(x) && x >= 0;

/** 授权：批次总成本、单任务成本、授权上限各自独立检查；NaN/Infinity/负数一律拒绝；成本未知或档案未核实须显式接受。 */
export function authorize(bundle, ids, { by, costCap, taskCap, acceptUnverifiedProfile = false, acceptUnknownCost = false, env, now = () => new Date().toISOString() }) {
  if (typeof by !== "string" || !by.trim()) throw new Error("授权人 by 必填");
  if (!finiteNonNeg(costCap)) throw new Error("costCap 必须是有限的非负数（NaN / Infinity / 缺失均拒绝）");
  if (taskCap !== undefined && !finiteNonNeg(taskCap)) throw new Error("taskCap 必须是有限的非负数");
  if (!Array.isArray(ids) || ids.length === 0) throw new Error("须明确列出待授权任务");
  if (new Set(ids).size !== ids.length) throw new Error("待授权任务列表含重复项");
  const profiles = allProfiles(bundle);
  const tasks = ids.map((id) => refreshHash(getTask(bundle, id)));
  for (const t of tasks) if (t.status !== "previewed") throw new Error(`${t.id} 状态为 ${t.status}，必须先完成 Preview（规格变更会使其回到 draft）`);
  for (const t of tasks) {
    const p = profiles.get(t.adapterId);
    const bad = preflightTask(bundle, t, p, { env }).filter((f) => f.sev === "fail");
    if (bad.length) throw new Error(`${t.id} 预检未通过：${bad.map((f) => f.msg).join("；")}`);
    const est = t.cost.estimate;
    if (!finiteNonNeg(est)) throw new Error(`${t.id} cost.estimate 非法`);
    if (costOf(p, t) === null && !acceptUnknownCost) throw new Error(`${t.id} 成本未知（档案无法推算）：须显式 acceptUnknownCost；estimate=0 不代表免费`);
    if (est > 0 && !p.source?.verifiedAt && !acceptUnverifiedProfile) throw new Error(`${t.id} 使用未核实档案 ${p.id} 且产生费用；须显式 acceptUnverifiedProfile`);
    if (taskCap !== undefined && est > taskCap + EPS) throw new Error(`${t.id} 预估 ${est} 超过单任务上限 ${taskCap}，阻断`);
  }
  const total = tasks.reduce((a, t) => a + t.cost.estimate, 0);
  if (!Number.isFinite(total)) throw new Error("批次总成本不是有限数，阻断");
  if (total > costCap + EPS) throw new Error(`成本上限 ${costCap} 小于批次预估 ${total}，阻断`);
  const batchId = batchIdOf(tasks);
  for (const t of tasks) {
    const p = profiles.get(t.adapterId);
    t.authorization = {
      by: by.trim(), at: now(), batchId, specHash: t.specHash, costCeiling: taskCap ?? t.cost.estimate, batchCap: costCap, currency: t.cost.currency,
      acceptedUnknownCost: costOf(p, t) === null, acceptedUnverifiedProfile: t.cost.estimate > 0 && !p.source?.verifiedAt,
    };
    t.status = "authorized";
  }
  return { batchId, total, costCap, tasks: ids };
}

/** 执行前重新核对授权：规格哈希、单任务上限、批次成员与总额、未知成本与未核实档案的显式接受。返回错误列表。 */
export function verifyAuthorization(bundle, task, profile) {
  const a = task.authorization, errs = [];
  if (!a) return ["没有授权记录"];
  if (a.specHash !== specHashOf(task) || task.specHash !== a.specHash) errs.push("授权 specHash 与当前规格不一致");
  if (!finiteNonNeg(a.costCeiling)) errs.push("授权缺少有效的 costCeiling");
  if (!finiteNonNeg(a.batchCap)) errs.push("授权缺少有效的 batchCap");
  const est = task.cost?.estimate;
  if (!finiteNonNeg(est)) errs.push("cost.estimate 非法");
  else if (finiteNonNeg(a.costCeiling) && est > a.costCeiling + EPS) errs.push("预估成本超过单任务授权上限");
  const members = (bundle.tasks ?? []).filter((t) => t.authorization?.batchId === a.batchId);
  if (batchIdOf(members) !== a.batchId) errs.push("批次成员或规格已变化，授权批次不再匹配，须重新授权");
  const total = members.reduce((x, t) => x + (finiteNonNeg(t.cost?.estimate) ? t.cost.estimate : NaN), 0);
  if (!Number.isFinite(total)) errs.push("批次总成本不是有限数");
  else if (finiteNonNeg(a.batchCap) && total > a.batchCap + EPS) errs.push(`批次总成本 ${total} 超过批次上限 ${a.batchCap}`);
  if (costOf(profile, task) === null && a.acceptedUnknownCost !== true) errs.push("成本未知且授权未显式接受");
  if (finiteNonNeg(est) && est > 0 && !profile.source?.verifiedAt && a.acceptedUnverifiedProfile !== true) errs.push("付费任务使用未核实档案且授权未显式接受");
  return errs;
}

async function measureOutput(abs, o, ctx) {
  const f = { mime: o.mime };
  if (o.mime.startsWith("image/")) {
    const s = imageSize(o.bytes);
    if (s) Object.assign(f, s, { aspect: ratioString(s.width, s.height) });
  } else if (o.mime.startsWith("video/")) {
    try {
      const p = await probeMedia(ctx.env.FFMPEG_PATH || "ffmpeg", abs);
      if (p.width) Object.assign(f, { width: p.width, height: p.height, aspect: ratioString(p.width, p.height) });
      if (p.durationSeconds !== null) f.durationSeconds = p.durationSeconds;
      if (p.fps) f.fps = p.fps;
    } catch { /* 无 ffmpeg：不测量，不虚构 */ }
  }
  return f;
}

async function ingest(bundle, task, outputs, ctx, meta = {}) {
  const suffix = task.id.split("-").slice(1).join("-");
  bundle.media ??= [];
  task.outputMediaIds ??= [];
  for (const o of outputs) {
    const id = `MEDIA-${suffix}_${task.outputMediaIds.length + 1}`;
    const rel = `media/${id}.${o.ext}`;
    const abs = join(ctx.rootDir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, o.bytes);
    bundle.media.push({
      id, taskId: task.id, path: rel, sha256: sha256(o.bytes), bytes: o.bytes.length,
      format: await measureOutput(abs, o, ctx),
      provenance: { adapterId: task.adapterId, specHash: task.specHash, providerRequestId: meta.providerRequestId ?? null, collectedAt: ctx.now() },
    });
    task.outputMediaIds.push(id);
  }
  task.status = "collected";
}

/** 执行。返回 {action, ...}；绝不在已提交任务上重复提交。 */
export async function execute(bundle, id, ctx, save = () => {}) {
  const task = getTask(bundle, id);
  if (rank(task.status) >= rank("submitted")) return { action: "already-submitted", status: task.status, hint: "使用 collect；重投须新建 retryOf 任务并重新授权" };
  if (task.status !== "authorized") throw new Error(`${id} 状态 ${task.status}，未授权不得执行`);
  const profile = allProfiles(bundle).get(task.adapterId);
  if (!profile) throw new Error(`${id} 适配器档案 ${task.adapterId} 不存在`);
  const stale = !task.authorization || task.authorization.specHash !== specHashOf(task) || task.specHash !== task.authorization.specHash;
  if (stale) { task.authorization = null; task.status = "draft"; save(); throw new Error(`${id} 授权已失效（规格与授权的 specHash 不一致），回到 draft`); }
  const authErrs = verifyAuthorization(bundle, task, profile);
  if (authErrs.length) throw new Error(`${id} 授权核对失败：${authErrs.join("；")}`);
  const pre = preflightTask(bundle, task, profile, { env: ctx.env }).filter((f) => f.sev === "fail");
  if (pre.length) throw new Error(`${id} 执行前预检未通过：${pre.map((f) => f.msg).join("；")}`);
  const dupKey = (bundle.tasks ?? []).find((t) => t.id !== task.id && t.idempotencyKey === task.idempotencyKey && rank(t.status) >= rank("submitted"));
  if (dupKey) throw new Error(`${id} 幂等键已被已提交任务 ${dupKey.id} 使用，拒绝重复提交`);
  if (bundle.contract.capability.execution[task.modality] !== true) throw new Error(`${id} BLOCK：契约未声明 ${task.modality} 可执行`);
  const adapter = adapterFor(profile);
  if (!adapter) {
    task.error = { class: "capability-missing", message: `档案 ${profile?.id} 的连接器 ${profile?.connector?.kind} 在本宿主不可用` };
    save();
    return { action: "blocked", class: "capability-missing", message: task.error.message };
  }
  task.status = "submitted"; // 写前日志
  task.submittedAt = ctx.now();
  task.error = null;
  save();
  let r;
  try {
    r = await adapter.submit({ task, profile, bundle, ctx });
  } catch (e) {
    if (!(e instanceof AdapterError)) throw e;
    if (e.cls === "capability-missing") { task.status = "authorized"; task.submittedAt = null; task.error = { class: e.cls, message: e.message }; save(); return { action: "blocked", class: e.cls, message: e.message }; }
    task.status = "failed";
    task.error = { class: e.cls, message: e.message };
    save();
    const policy = profile.errors.find((x) => x.class === e.cls)?.retry ?? "never";
    return { action: "failed", class: e.cls, retryPolicy: policy, message: e.message };
  }
  if (r.dryRun) { task.status = "previewed"; task.authorization = null; task.submittedAt = null; save(); return { action: "dry-run", report: r.report, verdict: "UNVERIFIED" }; }
  task.externalTaskId = r.externalTaskId ?? null;
  task.providerRequestId = r.providerRequestId ?? null;
  if (r.outputs?.length) await ingest(bundle, task, r.outputs, ctx, r);
  else if (r.externalTaskId) task.status = "running";
  save();
  return { action: r.handoff ? "handoff" : task.status, handoff: r.handoff, media: task.outputMediaIds ?? [] };
}

/** 收集：先收集已提交结果。同步任务提交后无结果 → 交人工裁决，不自动重投（避免重复扣费）。 */
export async function collect(bundle, id, ctx, save = () => {}) {
  const task = getTask(bundle, id);
  if (rank(task.status) >= rank("collected")) return { action: "nothing-to-do", media: task.outputMediaIds ?? [] };
  if (task.status === "failed" || task.status === "cancelled") return { action: "terminal", status: task.status, error: task.error };
  if (rank(task.status) < rank("submitted")) throw new Error(`${id} 尚未提交`);
  const profile = allProfiles(bundle).get(task.adapterId);
  const adapter = adapterFor(profile);
  if (task.status === "running" && adapter?.poll) {
    const r = await adapter.poll({ task, profile, bundle, ctx });
    if (r.outputs?.length) { await ingest(bundle, task, r.outputs, ctx, r); save(); return { action: "collected", media: task.outputMediaIds }; }
    return { action: "still-running" };
  }
  return { action: "needs-manual-resolution", reason: "任务已提交但没有可收集结果；同步/人工任务不自动重投。请 register 结果文件，或新建 retryOf 任务并重新授权。" };
}

const EXT_MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", mp4: "video/mp4", mov: "video/quicktime", wav: "audio/wav", mp3: "audio/mpeg", m4a: "audio/mp4", srt: "text/plain" };

/** 登记人工交接/外部工具产出的真实文件。 */
export async function register(bundle, id, files, ctx, save = () => {}) {
  const task = getTask(bundle, id);
  if (task.status !== "submitted" && task.status !== "running") throw new Error(`${id} 状态 ${task.status}，只有已提交任务可登记结果`);
  const outputs = files.map((f) => {
    const bytes = readFileSync(f);
    if (bytes.length === 0) throw new Error(`${basename(f)} 为空文件`);
    const ext = extname(f).slice(1).toLowerCase();
    const k = sniff(bytes) ?? (EXT_MIME[ext] ? { ext, mime: EXT_MIME[ext] } : null);
    if (!k) throw new Error(`无法识别 ${basename(f)} 的格式`);
    return { bytes, ...k };
  });
  await ingest(bundle, task, outputs, ctx, {});
  save();
  return { media: task.outputMediaIds };
}

/** 检查：只记录真实测得的事实。未观看/未聆听 → UNVERIFIED，不得 PASS。 */
export async function inspect(bundle, id, ctx, save = () => {}) {
  const task = getTask(bundle, id);
  if (rank(task.status) < rank("collected")) throw new Error(`${id} 尚未收集`);
  bundle.mediaQA ??= [];
  const created = [];
  for (const mid of task.outputMediaIds ?? []) {
    if (bundle.mediaQA.some((q) => q.targetId === mid)) continue;
    const m = bundle.media.find((x) => x.id === mid);
    const abs = ctx.mediaPath(mid);
    const issues = [];
    const evidence = [`bytes=${m.bytes}`, `sha256=${m.sha256.slice(0, 16)}…`];
    if (!abs) issues.push({ location: mid, evidence: "文件缺失", impact: "媒体不可用", minFix: "重新收集或登记", layer: "生成", keep: "任务与规格记录" });
    else {
      const bytes = readFileSync(abs);
      if (sha256(bytes) !== m.sha256) issues.push({ location: mid, evidence: "sha256 与登记值不符", impact: "来源关联失效", minFix: "重新登记真实文件", layer: "生成", keep: "任务与规格记录" });
      const f = await measureOutput(abs, { bytes, mime: m.format.mime ?? "application/octet-stream" }, ctx);
      evidence.push(`measured=${JSON.stringify(f)}`);
      if (f.mime?.startsWith("video/") && ctx.env) {
        try { const l = await measureLoudness(ctx.env.FFMPEG_PATH || "ffmpeg", abs); if (l !== null) evidence.push(`loudness=${l} LUFS`); } catch { /* 无 ffmpeg */ }
      }
      if (bundle.contract.aspect && f.aspect && !aspectMatches(f.aspect, bundle.contract.aspect)) issues.push({ location: mid, evidence: `实测画幅 ${f.aspect} ≠ 契约 ${bundle.contract.aspect}`, impact: "输出规格与契约不一致", minFix: "按契约画幅重新生成或裁切", layer: "规格/参数", keep: "镜头设计与参考" });
    }
    const qa = {
      id: `QA-${mid.slice(6)}`, targetId: mid, verdict: issues.length ? "FAIL" : "UNVERIFIED", stage: "media", method: "real-media",
      inspected: { viewed: false, listened: false, measured: true }, evidence,
    };
    if (issues.length) qa.issues = issues;
    bundle.mediaQA.push(qa);
    created.push(qa.id);
  }
  task.status = "inspected";
  save();
  return { qa: created };
}

export function cancel(bundle, id) {
  const task = getTask(bundle, id);
  const profile = allProfiles(bundle).get(task.adapterId);
  if (rank(task.status) < rank("submitted")) { task.status = "cancelled"; task.authorization = null; return { action: "cancelled" }; }
  if (!profile?.cancel?.supported) return { action: "unsupported", message: "档案声明不支持取消；已提交任务无法撤回" };
  return { action: "unsupported", message: "宿主连接器未提供 cancel 实现" };
}
