// Adapter Registry：内置适配器 + 内置 Capability Profile + 项目自带 capabilityProfiles（同 ID 覆盖内置）。
import { readFileSync } from "node:fs";
import openaiImage from "./openai-image.mjs";
import ffmpegRender from "./ffmpeg-render.mjs";
import { manualHandoff, dryRun } from "./handoff.mjs";

export const ADAPTERS = {
  "openai-image": openaiImage,
  "ffmpeg-render": ffmpegRender,
  "manual-handoff": manualHandoff,
  "dry-run": dryRun,
};
export const BUILTIN_ADAPTER_IDS = Object.keys(ADAPTERS);
export const BUILTIN_PROFILES = JSON.parse(readFileSync(new URL("../profiles.json", import.meta.url), "utf8"));

/** @returns {Map<string, any>} */
export function allProfiles(bundle) {
  const m = new Map(BUILTIN_PROFILES.map((p) => [p.id, p]));
  for (const p of bundle?.capabilityProfiles ?? []) m.set(p.id, p);
  return m;
}

/** 解析适配器实现；manual 连接器映射到 manual-handoff。找不到返回 null（调用方须报 capability-missing）。 */
export function adapterFor(profile) {
  const c = profile?.connector;
  if (!c) return null;
  if (c.kind === "builtin") return ADAPTERS[c.ref] ?? null;
  if (c.kind === "manual") return ADAPTERS["manual-handoff"];
  return null; // mcp / host-tool / http 由宿主提供连接器，运行时不内置
}
