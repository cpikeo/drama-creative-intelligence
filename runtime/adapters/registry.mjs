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

/** 模态能力矩阵：设计 / 执行 / 验证各自的真实状态与证据来源（由档案与内置适配器推导，不手写）。 */
const MEASURES = { image: ["文件头像素尺寸/画幅"], keyframe: ["文件头像素尺寸/画幅"], video: ["ffmpeg 探测：时长/尺寸/帧率"], render: ["ffmpeg 探测：时长/尺寸/帧率", "ebur128 响度"] };
export function capabilityMatrix(modalities, profiles = BUILTIN_PROFILES) {
  return modalities.map((m) => {
    const ps = profiles.filter((p) => p.modality === m);
    const exec = ps.filter((p) => adapterFor(p) && p.connector.kind === "builtin" && p.mode !== "dry-run");
    const handoff = ps.some((p) => p.mode === "manual-handoff");
    return {
      modality: m,
      execute: exec.length ? `builtin:${exec.map((p) => p.connector.ref).join(",")}` : handoff ? "manual-handoff" : "none（需宿主 MCP/host-tool 连接器）",
      measure: MEASURES[m] ?? [],
      inspect: ["text", "script"].includes(m) ? "独立评审（软门禁）" : ["tts", "music", "sound"].includes(m) ? "listened（须真实聆听）" : "viewed（须真实观看）",
      verified: ps.length > 0 && ps.every((p) => p.source?.verifiedAt) ? "VERIFIED" : "UNVERIFIED",
    };
  });
}
