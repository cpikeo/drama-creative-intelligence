// 剪辑/渲染适配器：本机 ffmpeg 把已登记的 MEDIA 片段按顺序拼接并统一规格。同步、零成本、真实执行。
// 二进制：FFMPEG_PATH，缺省为 PATH 中的 ffmpeg。不存在 → capability-missing。
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AdapterError, probeMedia, runFfmpeg } from "./common.mjs";

export default {
  id: "ffmpeg-render",
  async submit({ task, ctx }) {
    const bin = ctx.env.FFMPEG_PATH || "ffmpeg";
    const ids = task.spec.refs ?? [];
    if (ids.length === 0) throw new AdapterError("input-invalid", "spec.refs 至少需要一个 MEDIA");
    const files = ids.map((id) => {
      const p = ctx.mediaPath(id);
      if (!p) throw new AdapterError("input-invalid", `${id} 不是已登记的 MEDIA 或文件缺失`);
      return p;
    });
    const probes = [];
    for (const f of files) probes.push(await probeMedia(bin, f));
    if (probes.some((p) => !p.hasVideo)) throw new AdapterError("input-invalid", "存在不含视频流的输入");
    const audioCount = probes.filter((p) => p.hasAudio).length;
    if (audioCount !== 0 && audioCount !== probes.length) throw new AdapterError("input-invalid", "输入音轨不一致：要么全部有音轨，要么全部没有");
    const withAudio = audioCount === probes.length;

    const even = (n) => n - (n % 2);
    const W = even(task.spec.params?.width ?? probes[0].width);
    const H = even(task.spec.params?.height ?? probes[0].height);
    const fps = task.spec.params?.fps ?? 24;
    const crf = task.spec.params?.crf ?? 23;

    const parts = [];
    files.forEach((_, i) => {
      parts.push(`[${i}:v]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps},format=yuv420p[v${i}]`);
      if (withAudio) parts.push(`[${i}:a]aresample=48000,aformat=channel_layouts=stereo[a${i}]`);
    });
    const joined = files.map((_, i) => `[v${i}]${withAudio ? `[a${i}]` : ""}`).join("");
    parts.push(`${joined}concat=n=${files.length}:v=1:a=${withAudio ? 1 : 0}[v]${withAudio ? "[a]" : ""}`);

    const dir = mkdtempSync(join(tmpdir(), "dci-render-"));
    const out = join(dir, "out.mp4");
    try {
      const args = ["-y", "-hide_banner", ...files.flatMap((f) => ["-i", f]), "-filter_complex", parts.join(";"), "-map", "[v]"];
      if (withAudio) args.push("-map", "[a]", "-c:a", "aac", "-ar", "48000");
      args.push("-c:v", "libx264", "-crf", String(crf), "-pix_fmt", "yuv420p", "-movflags", "+faststart", out);
      const { code, stderr } = await runFfmpeg(bin, args);
      if (code !== 0) throw new AdapterError("permanent", `ffmpeg 退出码 ${code}：${stderr.split("\n").slice(-4).join(" ").trim()}`);
      return { outputs: [{ bytes: readFileSync(out), ext: "mp4", mime: "video/mp4" }], providerRequestId: null, externalTaskId: null };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
};
