// manual-handoff：为没有连接器的模态（视频、TTS、音乐…）产出可复制的任务包，由人在外部工具执行，
// 再用 `dci task register` 登记真实结果文件。dry-run：只验证流程，不产生媒体，结果恒为 UNVERIFIED。
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const manualHandoff = {
  id: "manual-handoff",
  async submit({ task, bundle, ctx }) {
    const dir = join(ctx.rootDir, "handoff");
    mkdirSync(dir, { recursive: true });
    const refs = (task.spec.refs ?? []).map((id) => ({ id, path: ctx.mediaPath(id) ?? bundle.assets?.find((a) => a.id === id)?.id ?? null }));
    const pkg = {
      taskId: task.id, modality: task.modality, shotId: task.shotId ?? null, specHash: task.specHash,
      spec: task.spec, references: refs,
      instructions: "在外部工具按 spec 生成；不得改变 spec。完成后运行：dci task register <bundle> " + task.id + " <结果文件…>",
    };
    const file = join(dir, `${task.id}.json`);
    writeFileSync(file, JSON.stringify(pkg, null, 2));
    return { handoff: file, externalTaskId: null, providerRequestId: null };
  },
};

export const dryRun = {
  id: "dry-run",
  async submit({ task }) {
    return { dryRun: true, report: `dry-run：${task.id} 流程校验通过；未产生任何媒体，结论 UNVERIFIED` };
  },
};
