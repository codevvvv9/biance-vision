import { api } from "../../../api";
import type { PlaybookConfig } from "biance-vision-brooks";

/** 机会手册管理端 API（server/src/admin/opportunityPlaybooks.ts 的传输视图） */
export interface PlaybookListItem {
  id: string;
  name: string;
  status: "draft" | "published" | "archived";
  currentVersion: number | null;
  draftVersion: number | null;
  rulesCount: number | null;
  updatedAt: number;
  /** 草稿保存的乐观锁锚点（手册行 updated_at 毫秒） */
  expectedUpdatedAt: number;
}

export interface VersionMeta {
  version: number;
  publishedAt: number | null;
  createdBy: string;
  createdAt: number;
}

export interface VersionContent {
  version: number;
  docMd: string;
  config: PlaybookConfig;
  publishedAt: number | null;
  createdBy: string;
}

export interface ManualDetail {
  manual: {
    id: string;
    name: string;
    status: "draft" | "published" | "archived";
    currentVersion: number | null;
    updatedAt: number;
  };
  versions: VersionMeta[];
  draft: { version: number; docMd: string; config: PlaybookConfig } | null;
  published: { version: number; docMd: string; config: PlaybookConfig } | null;
}

export interface ImportParseResult {
  docMd: string;
  stats: { headings: number; tables: number; paragraphs: number };
  fileName: string;
}

export const loadPlaybooks = () =>
  api<{ playbooks: PlaybookListItem[] }>("/admin/opportunity-playbooks");

export const loadManual = (id: string) =>
  api<ManualDetail>(`/admin/opportunity-playbooks/${encodeURIComponent(id)}`);

export const loadVersion = (id: string, version: number) =>
  api<VersionContent>(
    `/admin/opportunity-playbooks/${encodeURIComponent(id)}/versions/${version}`,
  );

export const createManual = (slug: string, name: string) =>
  api<{ id: string }>("/admin/opportunity-playbooks", {
    method: "POST",
    body: { slug, name },
  });

/** 导入解析：FormData 走原生 fetch（api() 仅 JSON；错误取 Fastify 的 message 字段） */
export async function importParse(file: File): Promise<ImportParseResult> {
  const fd = new FormData();
  fd.append("file", file);
  const response = await fetch("/api/admin/opportunity-playbooks/import-parse", {
    method: "POST",
    body: fd,
    credentials: "same-origin",
  });
  const payload = (await response.json().catch(() => null)) as
    | (ImportParseResult & { message?: string })
    | null;
  if (!response.ok || payload === null) {
    throw new Error(
      (payload as { message?: string } | null)?.message ??
        `解析失败（HTTP ${response.status}）`,
    );
  }
  return payload;
}

export const saveDraft = (
  id: string,
  body: { docMd: string; config: PlaybookConfig; name?: string; expectedUpdatedAt?: number },
) =>
  api<{ draft: { version: number; docMd: string; config: PlaybookConfig }; expectedUpdatedAt: number }>(
    `/admin/opportunity-playbooks/${encodeURIComponent(id)}/draft`,
    { method: "PUT", body },
  );

export const publishManual = (id: string) =>
  api<{ version: number; status: string; currentVersion: number | null }>(
    `/admin/opportunity-playbooks/${encodeURIComponent(id)}/publish`,
    { method: "POST" },
  );

export const rollbackManual = (id: string, toVersion: number) =>
  api<{ version: number; currentVersion: number | null }>(
    `/admin/opportunity-playbooks/${encodeURIComponent(id)}/rollback`,
    { method: "POST", body: { toVersion } },
  );

export const archiveManual = (id: string) =>
  api<{ ok: boolean }>(
    `/admin/opportunity-playbooks/${encodeURIComponent(id)}/archive`,
    { method: "POST" },
  );

export const restoreManual = (id: string) =>
  api<{ ok: boolean }>(
    `/admin/opportunity-playbooks/${encodeURIComponent(id)}/restore`,
    { method: "POST" },
  );
