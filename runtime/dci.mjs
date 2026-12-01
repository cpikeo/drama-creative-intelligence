#!/usr/bin/env node
// DCI 运行时命令行。零依赖，Node ≥ 18。
//   dci validate <bundle.json> [--json] [--only H01,H05]
//   dci tier <集数> <场景数> <总秒数>
//   dci gates | dci profiles | dci capabilities
//   dci task preflight|preview|authorize|execute|collect|inspect|status|cancel <bundle.json> <TASK-id…>
//   dci task register <bundle.json> <TASK-id> <结果文件…>
// authorize 选项：--by <姓名> --cost-cap <有限非负数> [--task-cap <数字>] [--accept-unverified-profile] [--accept-unknown-cost]
import { GATES, SCHEMA, VALIDATORS, resolveTier, validateBundle } from "./validate.mjs";
import { BUILTIN_PROFILES, capabilityMatrix } from "./adapters/registry.mjs";
import { authorize, cancel, collect, execute, inspect, loadBundle, makeCtx, preflight, preview, register, saveBundle } from "./production.mjs";

const argv = process.argv.slice(2);
const flags = {};
const pos = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith("--")) {
    const k = argv[i].slice(2);
    if (["json", "accept-unverified-profile", "accept-unknown-cost"].includes(k)) flags[k] = true;
    else flags[k] = argv[++i];
  } else pos.push(argv[i]);
}
const out = (o) => console.log(JSON.stringify(o, null, 2));
const [cmd, ...rest] = pos;

async function main() {
  if (cmd === "tier") return out({ tier: resolveTier(+rest[0], +rest[1], +rest[2]) });
  if (cmd === "gates") return out(GATES.gates.map((g) => ({ ...g, implemented: g.kind === "soft" ? "review-record" : typeof VALIDATORS[g.validator] === "function" })));
  if (cmd === "capabilities") return out(capabilityMatrix(SCHEMA.$defs.Modality.enum));
  if (cmd === "profiles") return out(BUILTIN_PROFILES.map((p) => ({ id: p.id, modality: p.modality, mode: p.mode, verifiedAt: p.source.verifiedAt })));
  if (cmd === "validate") {
    const r = validateBundle(loadBundle(rest[0]), { only: flags.only?.split(",") });
    if (flags.json) out(r);
    else {
      console.log(`DCI ${r.version} · ${rest[0]} · 档位 ${r.tier} · 总体 ${r.overall}`);
      for (const g of r.gates) {
        console.log(`  ${g.id} ${g.status.padEnd(10)} ${g.title}${g.note ? `（N/A：${g.note}）` : ""}`);
        for (const f of g.findings) console.log(`      ${f.sev === "fail" ? "✗" : f.sev === "warn" ? "!" : "?"} ${f.msg}`);
      }
      console.log(`  软门禁：${r.soft.map((s) => `${s.id}=${s.status}`).join(" ")}`);
    }
    process.exitCode = r.overall === "FAIL" ? 1 : r.overall === "UNVERIFIED" ? 2 : 0;
    return;
  }
  if (cmd === "task") {
    const [sub, file, ...ids] = rest;
    const bundle = loadBundle(file);
    const save = () => saveBundle(file, bundle);
    const ctx = makeCtx(bundle, file);
    if (sub === "preflight") { const r = preflight(bundle, ids, { env: process.env }); save(); return out(r); }
    if (sub === "preview") { const r = preview(bundle, ids, { env: process.env }); save(); return out(r); }
    if (sub === "authorize") { const r = authorize(bundle, ids, { by: flags.by, costCap: flags["cost-cap"] === undefined ? undefined : Number(flags["cost-cap"]), taskCap: flags["task-cap"] === undefined ? undefined : Number(flags["task-cap"]), acceptUnverifiedProfile: !!flags["accept-unverified-profile"], acceptUnknownCost: !!flags["accept-unknown-cost"], env: process.env }); save(); return out(r); }
    if (sub === "execute") { const r = []; for (const id of ids) r.push({ id, ...(await execute(bundle, id, ctx, save)) }); return out(r); }
    if (sub === "collect") { const r = []; for (const id of ids) r.push({ id, ...(await collect(bundle, id, ctx, save)) }); return out(r); }
    if (sub === "inspect") { const r = []; for (const id of ids) r.push({ id, ...(await inspect(bundle, id, ctx, save)) }); return out(r); }
    if (sub === "register") return out(await register(bundle, ids[0], ids.slice(1), ctx, save));
    if (sub === "cancel") { const r = ids.map((id) => ({ id, ...cancel(bundle, id) })); save(); return out(r); }
    if (sub === "status") return out((bundle.tasks ?? []).filter((t) => !ids.length || ids.includes(t.id)).map((t) => ({ id: t.id, status: t.status, attempt: t.attempt, externalTaskId: t.externalTaskId ?? null, media: t.outputMediaIds ?? [], error: t.error ?? null })));
  }
  console.error("用法见文件头注释：validate | tier | gates | profiles | task <sub>");
  process.exitCode = 64;
}
main().catch((e) => { console.error(`错误：${e.message}`); process.exitCode = 1; });
