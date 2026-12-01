// 图像适配器：OpenAI 兼容的 POST {base}/images/generations（同步）。不绑定单一供应商：
// DCI_IMAGE_BASE_URL / DCI_IMAGE_API_KEY / DCI_IMAGE_MODEL 来自环境变量，密钥不进入项目文件。
import { AdapterError, MAX_DOWNLOAD_BYTES, assertSafeDownloadUrl, sniff } from "./common.mjs";

export const SIZE_BY_ASPECT = { "1:1": "1024x1024", "3:2": "1536x1024", "2:3": "1024x1536" };

function classify(status, json, requestId) {
  const err = json?.error ?? {};
  const code = String(err.code ?? err.type ?? "");
  const msg = `HTTP ${status}${requestId ? ` (request ${requestId})` : ""}: ${err.message ?? "无错误体"}`;
  if (/content_policy|moderation|safety/i.test(code) || /safety system|content policy/i.test(err.message ?? "")) return new AdapterError("content-policy", msg);
  if (status === 429) return new AdapterError(/insufficient_quota|billing/i.test(code) ? "quota" : "transient", msg);
  if (status === 401 || status === 403 || status === 404) return new AdapterError("permanent", msg);
  if (status === 400 || status === 422) return new AdapterError("input-invalid", msg);
  if (status >= 500 || status === 408) return new AdapterError("transient", msg);
  return new AdapterError("permanent", msg);
}

/** 模型解析：spec.params.model 优先，其次环境变量 DCI_IMAGE_MODEL；与 profiles.json 中 params[model].env 同一规则（预检共用）。 */
export const resolveModel = (task, env) => task.spec.params?.model || env.DCI_IMAGE_MODEL || null;

function resolveBase(env) {
  const base = (env.DCI_IMAGE_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
  let u;
  try { u = new URL(base); } catch { throw new AdapterError("input-invalid", "DCI_IMAGE_BASE_URL 不是有效 URL"); }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && loopback)) throw new AdapterError("input-invalid", "DCI_IMAGE_BASE_URL 须为 https（仅回环地址允许 http）：凭据不得明文外发");
  return base;
}

export default {
  id: "openai-image",
  async submit({ task, ctx }) {
    // 字段契约在预检阶段已核对（prompt / aspect / model）；此处仅防御性重复，规则来源同 profiles.json。
    if (typeof task.spec.prompt !== "string" || !task.spec.prompt.trim()) throw new AdapterError("input-invalid", "spec.prompt 为空");
    const key = ctx.env.DCI_IMAGE_API_KEY;
    if (!key) throw new AdapterError("capability-missing", "缺少 DCI_IMAGE_API_KEY：没有可用凭据，不执行也不虚构结果");
    const base = resolveBase(ctx.env);
    const p = task.spec.params ?? {};
    const model = resolveModel(task, ctx.env);
    if (!model) throw new AdapterError("input-invalid", "缺少 model（task.spec.params.model 或 DCI_IMAGE_MODEL）");
    const size = p.size || SIZE_BY_ASPECT[task.spec.aspect];
    if (!size) throw new AdapterError("input-invalid", `画幅 ${task.spec.aspect} 无默认 size，请在 params.size 显式指定`);
    const body = { model, prompt: task.spec.prompt, n: task.spec.quantity ?? 1, size };
    if (p.quality) body.quality = p.quality;

    let res;
    try {
      res = await ctx.fetch(`${base}/images/generations`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(ctx.timeoutMs ?? 180000),
      });
    } catch (e) {
      throw new AdapterError("transient", `网络错误：${e.message}`);
    }
    const requestId = res.headers.get("x-request-id");
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* 非 JSON 响应交给 classify */ }
    if (!res.ok) throw classify(res.status, json, requestId);
    if (!Array.isArray(json?.data) || json.data.length === 0) throw new AdapterError("permanent", "响应缺少 data[]");

    const outputs = [];
    for (const d of json.data) {
      let bytes;
      if (d.b64_json) bytes = Buffer.from(d.b64_json, "base64");
      else if (d.url) {
        const u = assertSafeDownloadUrl(d.url);
        let r;
        try { r = await ctx.fetch(u, { redirect: "error", signal: AbortSignal.timeout(ctx.timeoutMs ?? 180000) }); } catch (e) { throw new AdapterError("transient", `下载结果失败：${e.message}`); }
        if (!r.ok) throw new AdapterError("transient", `下载结果失败 HTTP ${r.status}`);
        if (Number(r.headers.get("content-length")) > MAX_DOWNLOAD_BYTES) throw new AdapterError("permanent", "结果文件超过大小上限");
        bytes = Buffer.from(await r.arrayBuffer());
        if (bytes.length > MAX_DOWNLOAD_BYTES) throw new AdapterError("permanent", "结果文件超过大小上限");
      } else throw new AdapterError("permanent", "data 项既无 b64_json 也无 url");
      const kind = sniff(bytes);
      if (!kind || !kind.mime.startsWith("image/")) throw new AdapterError("permanent", "返回内容不是可识别的图像");
      outputs.push({ bytes, ...kind });
    }
    return { outputs, providerRequestId: requestId, externalTaskId: null };
  },
};
