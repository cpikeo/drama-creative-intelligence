// 适配器公共件：错误分类、图像头解析、ffmpeg 探测。零依赖。
import { spawn } from "node:child_process";

export class AdapterError extends Error {
  /** @param {"transient"|"permanent"|"content-policy"|"quota"|"input-invalid"|"capability-missing"} cls */
  constructor(cls, message) {
    super(message);
    this.cls = cls;
  }
}

/** 结果下载的安全检查：仅 https、禁止内网/回环/链路本地字面地址（不覆盖 DNS 重绑定，见 references/production-adapters.md）。 */
export function assertSafeDownloadUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { throw new AdapterError("input-invalid", "结果 URL 无效"); }
  const h = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const priv = /^(localhost|.*\.localhost|.*\.internal|.*\.local)$/.test(h) || /^(127|10|0)\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || h === "::1" || /^(fc|fd|fe80)/.test(h) || h === "::";
  if (u.protocol !== "https:" || priv) throw new AdapterError("input-invalid", `拒绝下载：仅允许公网 https 地址（${u.protocol}//${h}）`);
  return u;
}

export const MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024;

export function sniff(buf) {
  if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return { ext: "png", mime: "image/png" };
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8) return { ext: "jpg", mime: "image/jpeg" };
  if (buf.length > 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return { ext: "webp", mime: "image/webp" };
  if (buf.length > 12 && buf.toString("ascii", 4, 8) === "ftyp") return { ext: "mp4", mime: "video/mp4" };
  return null;
}

/** 从文件头读取真实像素尺寸（PNG / JPEG）。读不出返回 null，不猜测。 */
export function imageSize(buf) {
  if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const m = buf[i + 1];
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      i += 2 + buf.readUInt16BE(i + 2);
    }
  }
  return null;
}

export function ratioString(w, h) {
  const g = (a, b) => (b ? g(b, a % b) : a);
  const d = g(w, h);
  return `${w / d}:${h / d}`;
}

/** 运行 ffmpeg，收集 stderr。二进制不存在 → capability-missing（不虚构结果）。 */
export function runFfmpeg(bin, args, { timeoutMs = 600000 } = {}) {
  return new Promise((resolve, reject) => {
    let stderr = "";
    let child;
    try { child = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"] }); } catch (e) { return reject(new AdapterError("capability-missing", `无法启动 ${bin}：${e.message}`)); }
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new AdapterError("transient", "ffmpeg 超时")); }, timeoutMs);
    child.stderr.on("data", (d) => { stderr += d.toString(); });
    child.on("error", (e) => { clearTimeout(timer); reject(new AdapterError(e.code === "ENOENT" ? "capability-missing" : "permanent", `ffmpeg 不可用：${e.message}`)); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, stderr }); });
  });
}

/** 通过 ffmpeg -i 探测：时长、尺寸、帧率、音轨。不依赖 ffprobe。 */
export async function probeMedia(bin, file) {
  const { stderr } = await runFfmpeg(bin, ["-hide_banner", "-i", file]);
  const dur = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  const vid = /Video:.*?(\d{2,5})x(\d{2,5})/.exec(stderr);
  const fps = /(\d+(?:\.\d+)?)\s*fps/.exec(stderr);
  return {
    durationSeconds: dur ? +dur[1] * 3600 + +dur[2] * 60 + +dur[3] : null,
    width: vid ? +vid[1] : null,
    height: vid ? +vid[2] : null,
    fps: fps ? +fps[1] : null,
    hasAudio: /Audio:/.test(stderr),
    hasVideo: /Video:/.test(stderr),
  };
}

/** 综合响度（LUFS），以测量值为准。无音轨返回 null。 */
export async function measureLoudness(bin, file) {
  const { stderr } = await runFfmpeg(bin, ["-hide_banner", "-nostats", "-i", file, "-af", "ebur128=framelog=quiet", "-f", "null", "-"]);
  const m = /Integrated loudness:\s*\n\s*I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/.exec(stderr);
  return m ? +m[1] : null;
}
