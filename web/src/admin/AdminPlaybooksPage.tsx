import { useCallback, useMemo, useState } from "react";
import {
  Alert,
  App,
  Button,
  Card,
  Drawer,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Spin,
  Switch,
  Table,
  Tabs,
  Tag,
  Typography,
  Upload,
} from "antd";
import { MiniMarkdown } from "@biance/shared-ui";
import { PlaybookConfigSchema, OPPORTUNITY_KINDS, type PlaybookConfig } from "biance-vision-brooks";
import { overlayContainer } from "./ui/overlays";
import {
  archiveManual,
  createManual,
  importParse,
  loadManual,
  loadPlaybooks,
  loadVersion,
  publishManual,
  restoreManual,
  rollbackManual,
  saveDraft,
  type ImportParseResult,
  type ManualDetail,
  type PlaybookListItem,
  type VersionContent,
  type VersionMeta,
} from "./features/opportunityPlaybooks/api";
import { useResource } from "./ui/resource";
import { useAdminText } from "./ui/text";
import { Feedback } from "./ui/feedback";
import styles from "./ui/admin.module.css";

/** 信号种类 → 用户语言（admin 中文；低质量清单括注，与词典 opportunities:signal 同源措辞） */
const KIND_LABELS: Record<string, string> = {
  H2: "H2 多头二次进场",
  L2: "L2 空头二次进场",
  MTR_BULL: "MTR 多头转折",
  MTR_BEAR: "MTR 空头转折",
  II_BREAKOUT_UP: "内包突破（向上）",
  II_BREAKOUT_DOWN: "内包突破（向下）",
  OB_REVERSAL_UP: "外包反转（向上）",
  OB_REVERSAL_DOWN: "外包反转（向下）",
  always_in_hold: "Always In 连续保持（状态型）",
  H1: "H1（低质量）",
  L1: "L1（低质量）",
  H3: "H3（低质量）",
  H4: "H4（低质量）",
  L3: "L3（低质量）",
  L4: "L4（低质量）",
  WEDGE_TOP: "楔形顶（低质量）",
  WEDGE_BOTTOM: "楔形底（低质量）",
  DOUBLE_TOP: "双顶（低质量）",
  DOUBLE_BOTTOM: "双底（低质量）",
};

const SIGNAL_INTERVALS = ["5m", "15m", "1h", "4h"] as const;
const HIGHER_INTERVALS = ["15m", "1h", "1d"] as const;
const HORIZONS = ["10m", "30m", "1h", "1d", "perp"] as const;
const GRADES = [
  { value: "main", label: "主做" },
  { value: "secondary", label: "次做" },
  { value: "state", label: "状态" },
] as const;

function kindOptions(): { value: string; label: string }[] {
  return OPPORTUNITY_KINDS.map((kind) => ({ value: kind, label: KIND_LABELS[kind] ?? kind }));
}

/** 配置 zod 校验：返回 null = 通过；否则返回可读问题列表 */
function validateConfig(config: PlaybookConfig): string[] | null {
  const parsed = PlaybookConfigSchema.safeParse(config);
  if (parsed.success) return null;
  return parsed.error.issues.map((issue) =>
    issue.path.length > 0 ? `${issue.path.join(".")}：${issue.message}` : issue.message,
  );
}

function fmtTime(ms: number): string {
  const d = new Date(ms);
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

interface EditorState {
  id: string;
  name: string;
  status: "draft" | "published" | "archived";
  tab: "doc" | "config";
  dirty: boolean;
  saving: boolean;
  /** 编辑缓冲（保存草稿前都改这里） */
  docMd: string;
  config: PlaybookConfig;
  /** 服务端草稿/发布版与乐观锁 */
  draftVersion: number | null;
  published: { version: number; docMd: string; config: PlaybookConfig } | null;
  versions: VersionMeta[];
  expectedUpdatedAt: number;
}

/** 编辑器的工作缓冲：有草稿用草稿，否则复制当前发布版（保存时才真正建草稿） */
function workingOf(detail: ManualDetail): EditorState {
  const source = detail.draft ?? detail.published;
  return {
    id: detail.manual.id,
    name: detail.manual.name,
    status: detail.manual.status,
    tab: "doc",
    dirty: false,
    saving: false,
    docMd: source?.docMd ?? "",
    config: JSON.parse(JSON.stringify(source?.config ?? {})) as PlaybookConfig,
    draftVersion: detail.draft?.version ?? null,
    published: detail.published,
    versions: detail.versions,
    expectedUpdatedAt: detail.manual.updatedAt,
  };
}

export default function AdminPlaybooksPage(): JSX.Element {
  const text = useAdminText();
  const { modal } = App.useApp();
  const resource = useResource(loadPlaybooks);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [configIssues, setConfigIssues] = useState<string[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState<ImportParseResult | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [newSlug, setNewSlug] = useState("");
  const [newName, setNewName] = useState("");
  const [versionView, setVersionView] = useState<VersionContent | null>(null);
  const [versionDrawer, setVersionDrawer] = useState(false);
  /** 版本抽屉当前指向的手册 id（从列表打开时 editor 可能尚未载入） */
  const [versionManualId, setVersionManualId] = useState<string | null>(null);
  /** 抽屉自持详情（版本列表/名称），不依赖编辑器缓冲 */
  const [drawerDetail, setDrawerDetail] = useState<ManualDetail | null>(null);

  const openEditor = useCallback(
    async (id: string): Promise<void> => {
      setError("");
      try {
        const detail = await loadManual(id);
        setEditor(workingOf(detail));
        setConfigIssues(null);
      } catch (e) {
        setError((e as Error).message);
      }
    },
    [],
  );

  const patchEditor = useCallback((patch: Partial<EditorState>): void => {
    setEditor((prev) => (prev === null ? prev : { ...prev, ...patch, dirty: true }));
  }, []);

  const saveDraftNow = useCallback(
    async (current: EditorState): Promise<EditorState | null> => {
      const issues = validateConfig(current.config);
      setConfigIssues(issues);
      if (issues !== null) return null;
      try {
        const result = await saveDraft(current.id, {
          docMd: current.docMd,
          config: current.config,
          name: current.name,
          expectedUpdatedAt: current.expectedUpdatedAt,
        });
        setSuccess(text("playbooks.savedDraft", { n: result.draft.version }));
        return { ...current, dirty: false, saving: false, draftVersion: result.draft.version, expectedUpdatedAt: result.expectedUpdatedAt };
      } catch (e) {
        setError((e as Error).message);
        return null;
      }
    },
    [text],
  );

  const doPublish = useCallback(
    async (current: EditorState): Promise<void> => {
      setEditor({ ...current, saving: true });
      const saved = await saveDraftNow(current);
      if (saved === null) {
        setEditor((prev) => (prev === null ? prev : { ...prev, saving: false }));
        return;
      }
      try {
        const result = await publishManual(saved.id);
        setSuccess(text("playbooks.published", { n: result.version }));
        setEditor(null);
        await resource.reload();
      } catch (e) {
        setError((e as Error).message);
        setEditor({ ...saved, saving: false });
      }
    },
    [resource, saveDraftNow, text],
  );

  /** 版本抽屉指向的手册 id（从列表打开时 editor 可能尚未载入，显式传参） */
  const openVersions = useCallback(
    async (id?: string): Promise<void> => {
      const target = id ?? editor?.id ?? null;
      if (target === null) return;
      setVersionManualId(target);
      setVersionDrawer(true);
      try {
        const detail = await loadManual(target);
        setDrawerDetail(detail);
        setEditor((prev) => (prev !== null && prev.id === target ? { ...prev, versions: detail.versions } : prev));
      } catch (e) {
        setError((e as Error).message);
      }
    },
    [editor],
  );

  const viewVersion = useCallback(
    async (version: number): Promise<void> => {
      if (versionManualId === null) return;
      try {
        setVersionView(await loadVersion(versionManualId, version));
      } catch (e) {
        setError((e as Error).message);
      }
    },
    [versionManualId],
  );

  /** 抽屉内直接发布当前草稿（不经编辑器缓冲；无草稿时服务端 400 人话提示） */
  const publishFromDrawer = useCallback(async (): Promise<void> => {
    if (versionManualId === null) return;
    try {
      const result = await publishManual(versionManualId);
      setSuccess(text("playbooks.published", { n: result.version }));
      const detail = await loadManual(versionManualId);
      setDrawerDetail(detail);
      setEditor((prev) => (prev !== null && prev.id === versionManualId ? { ...workingOf(detail), tab: prev.tab } : prev));
      await resource.reload();
    } catch (e) {
      setError((e as Error).message);
    }
  }, [resource, text, versionManualId]);

  const confirmPublish = useCallback((): void => {
    if (editor === null) return;
    const docChanged = editor.published === null || editor.docMd !== editor.published.docMd;
    const cfgChanged =
      editor.published === null ||
      JSON.stringify(editor.config) !== JSON.stringify(editor.published.config);
    modal.confirm({
      getContainer: overlayContainer,
      title: text("playbooks.publishTitle", { n: editor.draftVersion ?? (editor.published?.version ?? 0) + 1 }),
      content: (
        <div>
          <p>{text("playbooks.publishChangeDoc", { state: docChanged ? text("playbooks.changed") : text("playbooks.unchanged") })}</p>
          <p>{text("playbooks.publishChangeCfg", { state: cfgChanged ? text("playbooks.changed") : text("playbooks.unchanged") })}</p>
          <p style={{ color: "var(--text-2)" }}>{text("playbooks.publishImpact")}</p>
        </div>
      ),
      okText: text("playbooks.publish"),
      cancelText: text("playbooks.cancel"),
      onOk: () => doPublish(editor),
    });
  }, [doPublish, editor, modal, text]);

  const confirmRollback = useCallback(
    (version: number): void => {
      if (versionManualId === null) return;
      modal.confirm({
        getContainer: overlayContainer,
        title: text("playbooks.rollbackTitle", { n: version }),
        content: text("playbooks.rollbackBody"),
        okText: text("playbooks.rollback"),
        cancelText: text("playbooks.cancel"),
        onOk: async () => {
          try {
            const result = await rollbackManual(versionManualId, version);
            setSuccess(text("playbooks.rollbackDone", { from: version, to: result.version }));
            const detail = await loadManual(versionManualId);
            setDrawerDetail(detail);
            setEditor((prev) => (prev !== null && prev.id === versionManualId ? { ...workingOf(detail), tab: prev.tab } : prev));
            await resource.reload();
          } catch (e) {
            setError((e as Error).message);
          }
        },
      });
    },
    [modal, openEditor, resource, text, versionManualId],
  );

  const confirmArchive = useCallback(
    (item: PlaybookListItem): void => {
      const archived = item.status === "archived";
      modal.confirm({
        getContainer: overlayContainer,
        title: archived ? text("playbooks.restoreTitle") : text("playbooks.archiveTitle"),
        content: archived
          ? text("playbooks.restoreBody", { name: item.name })
          : text("playbooks.archiveBody", { name: item.name }),
        okText: archived ? text("playbooks.restore") : text("playbooks.archive"),
        cancelText: text("playbooks.cancel"),
        onOk: async () => {
          try {
            if (archived) await restoreManual(item.id);
            else await archiveManual(item.id);
            setSuccess(archived ? text("playbooks.restored") : text("playbooks.archived"));
            await resource.reload();
          } catch (e) {
            setError((e as Error).message);
          }
        },
      });
    },
    [modal, resource, text],
  );

  const openCreate = useCallback((): void => {
    setNewSlug("");
    setNewName("");
    setImporting(null);
    setCreating(true);
  }, []);

  const createAndOpen = useCallback(
    async (docMd: string | null): Promise<void> => {
      try {
        const { id } = await createManual(newSlug.trim(), newName.trim());
        if (docMd !== null) {
          const detail = await loadManual(id);
          if (detail.draft !== null) {
            await saveDraft(id, {
              docMd,
              config: detail.draft.config,
              name: newName.trim(),
              expectedUpdatedAt: detail.manual.updatedAt,
            });
          }
        }
        setCreating(false);
        setImporting(null);
        await resource.reload();
        await openEditor(id);
        if (docMd !== null) setSuccess(text("playbooks.importedOpened"));
      } catch (e) {
        setError((e as Error).message);
      }
    },
    [newName, newSlug, openEditor, resource, text],
  );

  const runImport = useCallback(
    async (file: File): Promise<void> => {
      setImportBusy(true);
      setError("");
      try {
        setImporting(await importParse(file));
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setImportBusy(false);
      }
    },
    [],
  );

  const statusTag = (item: PlaybookListItem): JSX.Element => {
    if (item.status === "archived") return <Tag>{text("playbooks.archivedTag")}</Tag>;
    if (item.status === "draft") return <Tag color="warning">{text("playbooks.draftTag")}</Tag>;
    return <Tag color="success">{text("playbooks.publishedTag")}</Tag>;
  };

  const versionCell = (item: PlaybookListItem): JSX.Element => (
    <Space wrap size={4}>
      {item.currentVersion !== null && (
        <>
          <span className={styles.mono}>v{item.currentVersion}</span>
          <Tag color="success">{text("playbooks.current")}</Tag>
        </>
      )}
      {item.draftVersion !== null && (
        <Tag color="warning">{text("playbooks.draftVersion", { n: item.draftVersion })}</Tag>
      )}
      {item.currentVersion === null && item.draftVersion === null && (
        <Typography.Text type="secondary">{text("playbooks.notPublished")}</Typography.Text>
      )}
    </Space>
  );

  const listCard = useMemo(
    () => (
      <Card>
        <div className={styles.toolbar}>
          <Typography.Text type="secondary">{text("playbooks.listHint")}</Typography.Text>
          <Button type="primary" onClick={openCreate}>
            {text("playbooks.newManual")}
          </Button>
        </div>
        <Table<PlaybookListItem>
          rowKey="id"
          loading={resource.loading}
          dataSource={resource.data?.playbooks ?? []}
          scroll={{ x: 900 }}
          columns={[
            {
              title: text("playbooks.colName"),
              dataIndex: "name",
              width: 240,
              render: (name: string, item) => (
                <div className={styles.titleCell}>
                  <div>{name}</div>
                  <Typography.Text type="secondary" className={styles.mono} style={{ fontSize: 12 }}>
                    {item.id}
                  </Typography.Text>
                </div>
              ),
            },
            { title: text("playbooks.colStatus"), dataIndex: "status", width: 110, render: (_, item) => statusTag(item) },
            { title: text("playbooks.colVersion"), width: 200, render: (_, item) => versionCell(item) },
            {
              title: text("playbooks.colRules"),
              dataIndex: "rulesCount",
              width: 100,
              align: "right" as const,
              className: styles.mono,
              render: (n: number | null) => n ?? "—",
            },
            {
              title: text("playbooks.colUpdated"),
              dataIndex: "updatedAt",
              width: 140,
              render: (ms: number) => <span style={{ color: "var(--text-2)" }}>{fmtTime(ms)}</span>,
            },
            {
              title: text("playbooks.colActions"),
              width: 300,
              render: (_, item) => (
                <Space wrap size={4}>
                  <Button size="small" type="primary" ghost onClick={() => void openEditor(item.id)}>
                    {text("playbooks.edit")}
                  </Button>
                  <Button
                    size="small"
                    onClick={() => {
                      void openEditor(item.id).then(() => void openVersions(item.id));
                    }}
                  >
                    {text("playbooks.versions")}
                  </Button>
                  <Button size="small" onClick={() => confirmArchive(item)}>
                    {item.status === "archived" ? text("playbooks.restore") : text("playbooks.archive")}
                  </Button>
                </Space>
              ),
            },
          ]}
        />
      </Card>
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [resource.data, resource.loading, openEditor, text],
  );

  // ---- 编辑器：文档 tab ----
  const docPane = editor !== null && (
    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, alignItems: "stretch" }}>
      <div>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 8, fontSize: 12 }}>
          {text("playbooks.docSource")}
        </Typography.Paragraph>
        <Input.TextArea
          value={editor.docMd}
          onChange={(e) => patchEditor({ docMd: e.target.value })}
          rows={24}
          className={styles.pre}
          style={{ fontFamily: "var(--mono)", fontSize: 13 }}
          spellCheck={false}
        />
      </div>
      <div>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 8, fontSize: 12 }}>
          {text("playbooks.docPreview")}
        </Typography.Paragraph>
        <div style={{ maxHeight: 560, overflowY: "auto", border: "1px solid var(--line)", borderRadius: 8, padding: "12px 16px", background: "var(--bg-1)" }}>
          <MiniMarkdown text={editor.docMd} />
        </div>
      </div>
    </div>
  );

  // ---- 编辑器：配置 tab ----
  const patchConfig = (patch: Partial<PlaybookConfig>): void => {
    if (editor === null) return;
    patchEditor({ config: { ...editor.config, ...patch } });
  };

  const patchRule = (index: number, patch: Partial<PlaybookConfig["rules"][number]>): void => {
    if (editor === null) return;
    const rules = editor.config.rules.map((rule, i) => (i === index ? { ...rule, ...patch } : rule));
    patchConfig({ rules });
  };

  const configPane = editor !== null && (
    <div className={styles.stack}>
      <Card
        title={text("playbooks.rulesTitle")}
        extra={<Typography.Text type="secondary" style={{ fontSize: 12 }}>{text("playbooks.rulesHint")}</Typography.Text>}
      >
        <div className={styles.stack}>
          {editor.config.rules.map((rule, index) => (
            <div key={`${rule.id}-${index}`} style={{ background: "var(--bg-2)", border: "1px solid var(--line)", borderRadius: 8, padding: 12 }}>
              <Space wrap size={12} align="center">
                <Tag className={styles.mono}>{rule.id}</Tag>
                <span>
                  {text("playbooks.signalInterval")}{" "}
                  <Select
                    size="small"
                    style={{ width: 90 }}
                    value={rule.interval}
                    onChange={(v) => patchRule(index, { interval: v })}
                    options={SIGNAL_INTERVALS.map((v) => ({ value: v, label: v }))}
                  />
                </span>
                <span>
                  {text("playbooks.higher")}{" "}
                  <Select
                    size="small"
                    style={{ width: 90 }}
                    value={rule.higher}
                    onChange={(v) => patchRule(index, { higher: v })}
                    options={HIGHER_INTERVALS.map((v) => ({ value: v, label: v }))}
                  />
                </span>
                <span>
                  {text("playbooks.horizon")}{" "}
                  <Select
                    size="small"
                    style={{ width: 110 }}
                    value={rule.horizon}
                    onChange={(v) => patchRule(index, { horizon: v })}
                    options={HORIZONS.map((v) => ({ value: v, label: v }))}
                  />
                </span>
                <span>
                  {text("playbooks.grade")}{" "}
                  <Select
                    size="small"
                    style={{ width: 90 }}
                    value={rule.grade}
                    onChange={(v) => patchRule(index, { grade: v })}
                    options={GRADES.map((g) => ({ value: g.value, label: g.label }))}
                  />
                </span>
                <span>
                  {text("playbooks.trend")}{" "}
                  <Switch
                    size="small"
                    checked={rule.requiresTrend}
                    onChange={(v) => patchRule(index, { requiresTrend: v })}
                  />
                </span>
                <span>
                  {text("playbooks.window")}{" "}
                  <Switch size="small" checked={rule.window} onChange={(v) => patchRule(index, { window: v })} />
                </span>
                <Button
                  size="small"
                  danger
                  type="text"
                  onClick={() => patchConfig({ rules: editor.config.rules.filter((_, i) => i !== index) })}
                >
                  {text("playbooks.deleteRule")}
                </Button>
              </Space>
              <div style={{ marginTop: 8 }}>
                <Typography.Text type="secondary" style={{ fontSize: 12, marginRight: 8 }}>
                  {text("playbooks.signals")}
                </Typography.Text>
                <Select
                  mode="multiple"
                  style={{ minWidth: 480, maxWidth: "100%" }}
                  value={[...rule.kinds]}
                  onChange={(v) => patchRule(index, { kinds: v })}
                  options={kindOptions()}
                  optionFilterProp="label"
                  placeholder={text("playbooks.signalsPlaceholder")}
                />
              </div>
            </div>
          ))}
          <Button
            size="small"
            onClick={() =>
              patchConfig({
                rules: [
                  ...editor.config.rules,
                  {
                    id: `R${editor.config.rules.length + 1}`,
                    interval: "15m",
                    kinds: ["H2"],
                    grade: "main",
                    requiresTrend: false,
                    higher: "1h",
                    horizon: "30m",
                    side: "by_direction",
                    window: true,
                  },
                ],
              })
            }
          >
            {text("playbooks.addRule")}
          </Button>
        </div>
      </Card>
      <Card title={text("playbooks.thresholdsTitle")} extra={<Typography.Text type="secondary" style={{ fontSize: 12 }}>{text("playbooks.thresholdsHint")}</Typography.Text>}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 16 }}>
          <div className={styles.field}>
            <span>{text("playbooks.marketTypes")}</span>
            <Select
              mode="multiple"
              style={{ width: "100%" }}
              value={[...editor.config.marketTypes]}
              onChange={(v) => patchConfig({ marketTypes: v })}
              options={[
                { value: "usdm_perp", label: "USDT 永续" },
                { value: "spot", label: "现货" },
              ]}
            />
          </div>
          <div className={styles.field}>
            <span>{text("playbooks.legMaxPct")}</span>
            <InputNumber
              min={50}
              max={200}
              value={editor.config.legMaxPct}
              onChange={(v) => patchConfig({ legMaxPct: typeof v === "number" ? v : 100 })}
              style={{ width: 120 }}
            />
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>{text("playbooks.range", { a: 50, b: 200 })}</Typography.Text>
          </div>
          <div className={styles.field}>
            <span>{text("playbooks.holdBars")}</span>
            <InputNumber
              min={1}
              max={6}
              precision={0}
              value={editor.config.holdBars}
              onChange={(v) => patchConfig({ holdBars: typeof v === "number" ? v : 2 })}
              style={{ width: 120 }}
            />
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>{text("playbooks.range", { a: 1, b: 6 })}</Typography.Text>
          </div>
          <div className={styles.field}>
            <span>{text("playbooks.breakeven")}</span>
            {editor.config.breakevenMaxRate === null ? (
              <Button size="small" onClick={() => patchConfig({ breakevenMaxRate: 0.58 })}>{text("playbooks.breakevenEnable")}</Button>
            ) : (
              <Space>
                <InputNumber
                  min={50}
                  max={70}
                  value={Math.round(editor.config.breakevenMaxRate * 100)}
                  onChange={(v) => patchConfig({ breakevenMaxRate: typeof v === "number" ? v / 100 : null })}
                  style={{ width: 100 }}
                />
                <Button size="small" type="text" onClick={() => patchConfig({ breakevenMaxRate: null })}>
                  {text("playbooks.breakevenDisable")}
                </Button>
              </Space>
            )}
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>{text("playbooks.range", { a: 50, b: 70 })}</Typography.Text>
          </div>
          <div className={styles.field}>
            <span>{text("playbooks.validity")}</span>
            <Select
              style={{ width: 180 }}
              value={editor.config.validity.kind}
              onChange={(kind) =>
                patchConfig({
                  validity: kind === "window"
                    ? { kind: "window", seconds: editor.config.validity.kind === "window" ? editor.config.validity.seconds : 120 }
                    : { kind: "until_invalidated" },
                })
              }
              options={[
                { value: "window", label: text("playbooks.validityWindow") },
                { value: "until_invalidated", label: text("playbooks.validityUntil") },
              ]}
            />
            {editor.config.validity.kind === "window" && (
              <Space>
                <InputNumber
                  min={60}
                  max={600}
                  value={editor.config.validity.seconds}
                  onChange={(v) =>
                    patchConfig({ validity: { kind: "window", seconds: typeof v === "number" ? v : 120 } })
                  }
                  style={{ width: 110 }}
                />
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>{text("playbooks.range", { a: 60, b: 600 })}</Typography.Text>
              </Space>
            )}
          </div>
          <div className={styles.field}>
            <span>{text("playbooks.directionClear")}</span>
            <Switch checked={editor.config.requiresDirectionClear} onChange={(v) => patchConfig({ requiresDirectionClear: v })} />
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>{text("playbooks.directionClearHint")}</Typography.Text>
          </div>
          <div className={styles.field}>
            <span>{text("playbooks.lossStop")}</span>
            <Switch checked={editor.config.dailyLossStop} onChange={(v) => patchConfig({ dailyLossStop: v })} />
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>{text("playbooks.lossStopHint")}</Typography.Text>
          </div>
        </div>
        <div style={{ borderTop: "1px dashed var(--line)", marginTop: 16, paddingTop: 12 }}>
          <Typography.Text type="secondary">
            {text("playbooks.lockedNote")}
          </Typography.Text>
        </div>
      </Card>
    </div>
  );

  const editorView = editor !== null && (
    <div className={styles.stack}>
      <div>
        <Space size={8}>
          <Button type="text" onClick={() => setEditor(null)}>{text("playbooks.back")}</Button>
          <Typography.Text type="secondary">/</Typography.Text>
          <Typography.Text>{editor.name}</Typography.Text>
        </Space>
      </div>
      {configIssues !== null && (
        <Alert
          type="error"
          showIcon
          message={text("playbooks.validationLead", { n: configIssues.length })}
          description={
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {configIssues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          }
        />
      )}
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12, borderBottom: "1px solid var(--line)", paddingBottom: 12 }}>
        <Input
          value={editor.name}
          onChange={(e) => patchEditor({ name: e.target.value })}
          style={{ width: 240 }}
          aria-label={text("playbooks.nameLabel")}
        />
        <Tag className={styles.mono}>{editor.id}</Tag>
        {editor.draftVersion !== null ? (
          <Tag color="warning">{text("playbooks.draftVersion", { n: editor.draftVersion })}</Tag>
        ) : null}
        {editor.published !== null && (
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {text("playbooks.publishedVersion", { n: editor.published.version })}
          </Typography.Text>
        )}
        {editor.dirty && <Tag color="warning">{text("playbooks.dirty")}</Tag>}
        <Space style={{ marginLeft: "auto" }}>
          <Button type="text" onClick={() => void openVersions()}>{text("playbooks.versions")}</Button>
          <Button
            disabled={editor.saving}
            onClick={() => {
              if (editor === null) return;
              setEditor({ ...editor, saving: true });
              void saveDraftNow(editor).then((saved) => {
                if (saved !== null) setEditor(saved);
                else setEditor((prev) => (prev === null ? prev : { ...prev, saving: false }));
              });
            }}
          >
            {text("playbooks.saveDraft")}
          </Button>
          <Button type="primary" disabled={editor.saving} onClick={confirmPublish}>
            {text("playbooks.publish")}
          </Button>
        </Space>
      </div>
      <Tabs
        activeKey={editor.tab}
        onChange={(key) => setEditor({ ...editor, tab: key as "doc" | "config", dirty: editor.dirty })}
        items={[
          { key: "doc", label: text("playbooks.docTab"), children: docPane },
          { key: "config", label: text("playbooks.configTab"), children: configPane },
        ]}
      />
    </div>
  );

  return (
    <div className={styles.stack}>
      <Feedback error={error || resource.error} success={success} />
      {editor === null ? listCard : editorView}

      <Modal
        title={text("playbooks.newManual")}
        open={creating}
        onCancel={() => setCreating(false)}
        footer={null}
        width={680}
        getContainer={overlayContainer}
      >
        <div className={styles.stack}>
          <Space wrap>
            <Input
              placeholder={text("playbooks.slugLabel")}
              value={newSlug}
              onChange={(e) => setNewSlug(e.target.value)}
              style={{ width: 220 }}
            />
            <Input
              placeholder={text("playbooks.nameLabel")}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              style={{ width: 220 }}
            />
          </Space>
          <Typography.Paragraph type="secondary" style={{ marginBottom: 0, fontSize: 12 }}>
            {text("playbooks.slugHint")}
          </Typography.Paragraph>
          {importBusy ? (
            <div style={{ textAlign: "center", padding: 24 }}>
              <Spin tip={text("playbooks.parsing")} />
            </div>
          ) : importing !== null ? (
            <div className={styles.stack}>
              <Space wrap>
                <Tag color="success">{importing.fileName}</Tag>
                <Tag>{text("playbooks.statHeadings", { n: importing.stats.headings })}</Tag>
                <Tag>{text("playbooks.statTables", { n: importing.stats.tables })}</Tag>
                <Tag>{text("playbooks.statParagraphs", { n: importing.stats.paragraphs })}</Tag>
              </Space>
              <div style={{ maxHeight: 280, overflowY: "auto", border: "1px solid var(--line)", borderRadius: 8, padding: "8px 14px", background: "var(--bg-1)" }}>
                <MiniMarkdown text={importing.docMd} />
              </div>
              <Alert type="info" showIcon message={text("playbooks.importWarn")} />
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <Button onClick={() => setImporting(null)}>{text("playbooks.cancel")}</Button>
                <Button type="primary" onClick={() => void createAndOpen(importing.docMd)}>
                  {text("playbooks.enterEditor")}
                </Button>
              </div>
            </div>
          ) : (
            <div className={styles.stack}>
              <Upload.Dragger
                accept=".docx,.md,.markdown,.txt"
                maxCount={1}
                showUploadList={false}
                beforeUpload={(file) => {
                  void runImport(file);
                  return false;
                }}
              >
                <Typography.Paragraph style={{ marginBottom: 4 }}>{text("playbooks.dropHere")}</Typography.Paragraph>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>{text("playbooks.dropHint")}</Typography.Text>
              </Upload.Dragger>
              <Alert type="info" showIcon message={text("playbooks.importScope")} />
              <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <Button
                  disabled={newSlug.trim() === "" || newName.trim() === ""}
                  onClick={() => void createAndOpen(null)}
                >
                  {text("playbooks.fromBlank")}
                </Button>
              </div>
            </div>
          )}
        </div>
      </Modal>

      <Drawer
        title={drawerDetail === null ? "" : text("playbooks.versionsTitle", { name: drawerDetail.manual.name })}
        placement="right"
        width={460}
        open={versionDrawer}
        onClose={() => setVersionDrawer(false)}
        getContainer={overlayContainer}
      >
        <div className={styles.stack}>
          {(drawerDetail?.versions ?? []).map((version) => {
            const isDraft = version.publishedAt === null;
            const isCurrent = drawerDetail?.manual.currentVersion === version.version;
            return (
              <div key={version.version} style={{ border: "1px solid var(--line)", borderRadius: 8, padding: 12 }}>
                <Space>
                  <span className={styles.mono}>v{version.version}</span>
                  {isDraft && <Tag color="warning">{text("playbooks.draftTag")}</Tag>}
                  {isCurrent && <Tag color="success">{text("playbooks.currentPublished")}</Tag>}
                </Space>
                <div style={{ fontSize: 12, color: "var(--text-2)", marginTop: 4 }}>
                  {isDraft ? text("playbooks.draftMeta", { by: version.createdBy }) : `${fmtTime(version.publishedAt ?? version.createdAt)} · ${version.createdBy}`}
                </div>
                <Space style={{ marginTop: 8 }}>
                  <Button size="small" onClick={() => void viewVersion(version.version)}>{text("playbooks.view")}</Button>
                  {isDraft && (
                    <Button size="small" type="primary" onClick={() => void publishFromDrawer()}>
                      {text("playbooks.publish")}
                    </Button>
                  )}
                  {!isDraft && !isCurrent && (
                    <Button size="small" onClick={() => confirmRollback(version.version)}>
                      {text("playbooks.rollback")}
                    </Button>
                  )}
                </Space>
              </div>
            );
          })}
          <Typography.Paragraph type="secondary" style={{ marginBottom: 0, fontSize: 12 }}>
            {text("playbooks.versionsFootnote")}
          </Typography.Paragraph>
        </div>
      </Drawer>

      <Modal
        title={versionView === null ? "" : text("playbooks.versionPreviewTitle", { n: versionView.version })}
        open={versionView !== null}
        onCancel={() => setVersionView(null)}
        footer={null}
        width={760}
        getContainer={overlayContainer}
      >
        {versionView !== null && <MiniMarkdown text={versionView.docMd} />}
      </Modal>
    </div>
  );
}
