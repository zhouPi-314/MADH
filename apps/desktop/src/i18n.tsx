import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

export type Locale = 'en' | 'zh-CN';
export type Theme = 'light' | 'dark';

const messages: Record<Locale, Record<string, string>> = {
  en: {},
  'zh-CN': {
    Overview: '概览',
    'Agent registry': 'Agent 注册表',
    Environment: '开发环境',
    'Ecosystem Hub': '生态中心',
    'Task graph': '任务图',
    Decisions: '决策',
    Collaboration: '智能协作',
    'Budget & resources': '预算与资源',
    Backups: '备份',
    'Event stream': '事件流',
    Roadmap: '路线图',
    'Workspace / Overview': '工作区 / 概览',
    'Agent control center': 'Agent 控制中心',
    'Local & private': '本地且私密',
    Language: '语言',
    Appearance: '外观',
    Light: '白天',
    Dark: '夜间',
    'Switch to English': '切换到英文',
    'Switch to Chinese': '切换到中文',
    'Send diagnostic ping': '发送诊断 Ping',
    'Sending…': '发送中…',
    'LOCAL CONTROL PLANE · S3': '本地控制平面 · S3',
    'LOCAL CONTROL PLANE · S5': '本地控制平面 · S5',
    'LOCAL CONTROL PLANE · S7': '本地控制平面 · S7',
    'LOCAL CONTROL PLANE · S8': '本地控制平面 · S8',
    'LOCAL CONTROL PLANE · S9': '本地控制平面 · S9',
    'One clear workspace for every Agent you run.': '统一管理工作中的所有 Agent。',
    'Discover what is installed, inspect local evidence, and follow every service event without handing your workspace to a cloud provider.':
      '发现本地能力、检查真实证据并跟踪全部服务事件，无需将工作区交给云服务。',
    'Loopback only': '仅本机回环',
    'No model call': '不调用模型',
    'Diagnostics write one auditable local event.': '诊断操作会写入一条可审计的本地事件。',
    'Core service': '核心服务',
    Healthy: '健康',
    Starting: '启动中',
    'Durable events': '持久事件',
    SQLite: 'SQLite',
    Uptime: '运行时间',
    'Current process': '当前进程',
    'Loading budget and resources…': '正在加载预算与资源…',
    'DETERMINISTIC BUDGET': '确定性预算',
    'Local hard limits and resource headroom': '本地硬限制与资源余量',
    'Actual, estimated, and unavailable usage remain separate.': '实际、估算与不可用用量严格分开。',
    'Actual tokens': '实际 Token',
    'Trusted usage only': '仅统计可信用量',
    'Estimated tokens': '估算 Token',
    'Never counted as actual': '不会冒充实际用量',
    'Reserved tokens': '预留 Token',
    'Awaiting authorization': '等待授权',
    'Calls / unknown usage': '调用数 / 未知用量',
    active: '个活跃',
    'CPU cores': 'CPU 核心',
    'Load unknown': '负载未知',
    'Task memory': '可用任务内存',
    'Recommended concurrency': '建议并发',
    'Resource samples': '资源样本',
    Available: '可用',
    'Total token limit': 'Token 总上限',
    'Per-call limit': '单次调用上限',
    'Max calls': '最大调用次数',
    'Max concurrency': '最大并发数',
    'Apply hard limits': '应用硬限制',
    'Bundled and patched': '内置并已修补',
    'DEVELOPMENT ENVIRONMENT': '开发环境',
    'Local capability registry': '本地能力注册表',
    'Read-only evidence for runtimes, compilers, tools, databases, and containers.':
      '运行时、编译器、工具、数据库与容器的只读证据。',
    'Last scan:': '最近扫描：',
    'Run environment scan': '扫描开发环境',
    'Scanning…': '扫描中…',
    Ready: '就绪',
    'Needs attention': '需要处理',
    'PATH conflicts': 'PATH 冲突',
    'Not detected': '未检测到',
    Runtime: '运行时',
    'Build tool': '构建工具',
    Compiler: '编译器',
    IDE: 'IDE',
    Database: '数据库',
    Container: '容器',
    Shell: '命令行',
    'Package manager': '包管理器',
    Tool: '工具',
    'Export environment report': '导出环境报告',
    Installed: '已安装',
    Executable: '可执行',
    Compatible: '版本兼容',
    Runnable: '可运行',
    Unknown: '未知',
    Version: '版本',
    Recommended: '推荐',
    'No verified Agent matches': '没有能力验证匹配的 Agent',
    'No other tasks in this project.': '项目中暂无其他任务。',
    Draft: '草稿',
    Planned: '已规划',
    Assigned: '已指派',
    Running: '运行中',
    Blocked: '阻塞',
    Review: '待审查',
    Completed: '已完成',
    Failed: '失败',
    Cancelled: '已取消',
    Skipped: '已跳过',
    Low: '低',
    Normal: '普通',
    High: '高',
    Critical: '紧急',
    'No executable selected': '未选择可执行文件',
    'TASK GRAPH': '任务图',
    'Plan verified work, not status prose': '规划可验证的工作，而非状态描述',
    'Dependencies, acceptance gates, weighted progress, and explainable Agent recommendations.':
      '依赖、验收门禁、加权进度与可解释的 Agent 推荐。',
    'Active project': '当前项目',
    'Archive project': '归档项目',
    'Weighted progress': '加权进度',
    Tasks: '任务',
    'Ready to schedule': '可调度',
    'Invalid dependencies': '无效依赖',
    'New task': '新任务',
    'Parent task': '父任务',
    'No parent': '无父任务',
    Details: '详情',
    Priority: '优先级',
    Weight: '权重',
    'Required capabilities': '所需能力',
    'Acceptance gate': '验收门禁',
    'Add task': '添加任务',
    'Create the first local project': '创建第一个本地项目',
    'Project name': '项目名称',
    'Workspace root': '工作区根目录',
    'No workspace root': '未设置工作区根目录',
    'Permission scope': '任务权限范围',
    'Create a local project': '创建本地项目',
    'Projects bind tasks to an existing workspace directory. No Agent is started by this action.':
      '项目将任务绑定到现有的工作区目录；此操作不会启动 Agent。',
    'Create project': '创建项目',
    'Dependencies and controls': '依赖与控制',
    Prerequisites: '前置任务',
    'Review evidence': '审查证据',
    'Approve and pass gates': '批准并通过门禁',
    'Agent execution': 'Agent 执行',
    'No execution evidence yet': '尚无执行证据',
    'Execution instruction': '执行指令',
    'Run assigned Agent': '运行已指派 Agent',
    'Manual Agent': '手动选择 Agent',
    'Override reason': '覆盖原因',
    'Assign manually': '手动指派',
    'Start task': '开始任务',
    'Plan task': '规划任务',
    'Mark ready': '标记就绪',
    'Send to review': '提交审查',
    'Complete task': '完成任务',
    Unblock: '解除阻塞',
    'Retry task': '重试任务',
    'COLLABORATION CENTER': '智能协作中心',
    'Evidence-backed multi-Agent workspace': '基于证据的多 Agent 工作区',
    'Select a project to open collaboration.': '选择一个项目以打开协作中心。',
    'Actual local events, explicit user messages, and verifiable intervention results.':
      '真实本地事件、明确的用户消息与可验证的干预结果。',
    'Agent members': 'Agent 成员',
    'No registered Agents.': '尚无已注册 Agent。',
    'No current task': '当前无任务',
    'No project messages yet.': '项目暂无消息。',
    Message: '消息',
    Task: '任务',
    'Project-wide': '项目级',
    'Send message': '发送消息',
    'No blocked or review tasks.': '没有阻塞或待审查任务。',
    Resume: '恢复',
    Pause: '暂停',
    Cancel: '取消',
    'Request handoff': '请求交接',
    'Select task': '选择任务',
    'Select Agent': '选择 Agent',
    'Intervention reason': '干预原因',
    'Relationship projection': '关系投影',
    'No assignments, dependencies, or handoffs.': '暂无指派、依赖或交接关系。',
    'AGENT REGISTRY': 'Agent 注册表',
    'Installed and verified locally': '本地安装与验证',
    'Evidence-backed records from safe, configured probes.':
      '来自安全配置探测的证据记录。',
    Auth: '认证',
    Health: '健康',
    Type: '类型',
    Evidence: '证据',
    'roles configured': '个角色已配置',
    'Role name': '角色名称',
    Permissions: '权限',
    'Create role': '创建角色',
    Role: '角色',
    Agent: 'Agent',
    'Bind role': '绑定角色',
    'role bindings enabled': '个角色绑定已启用',
    'Waiting for the first service event…': '正在等待第一条服务事件…',
    'Local service issue': '本地服务异常',
    'Run safe discovery': '运行安全发现',
    'No Agent records yet': '尚无 Agent 记录',
    'LIVE EVENT STREAM': '实时事件流',
    'What the local service is doing': '本地服务正在做什么',
    'PRODUCT ROADMAP': '产品路线图',
    'CAPABILITY MAP': '能力地图',
    'Built in measurable layers': '按可验证阶段构建',
    'Implemented stages and the next boundary': '已实现阶段与下一边界',
    'Stage labels separate verified capabilities from the next planned subsystem.':
      '阶段标签区分已验证能力与下一项规划中的子系统。',
    'Collaboration Center': '智能协作中心',
    'Deterministic budgets': '确定性预算',
    'Decision strategies': '决策策略',
    'Dependencies, weights, acceptance gates, and recovery': '依赖、权重、验收门禁与恢复',
    'Real Agent messages, handoffs, decisions, and intervention':
      '真实 Agent 消息、交接、决策与人工干预',
    'Token, call, retry, concurrency, time, and cost enforcement':
      'Token、调用、重试、并发、时间与成本控制',
    'Explainable centralized, voting, predictive, and adaptive decisions':
      '可解释的集中、投票、预测与自适应决策',
    'Verified plugins, tools, permissions, updates, and rollback':
      '经验证的插件、工具、权限、更新与回滚',
    'Release hardening': '发布加固',
    'Installer, signing, backup/restore, SBOM, and pressure testing':
      '安装包、签名、备份恢复、SBOM 与压力测试',
    'ECOSYSTEM HUB': '生态中心',
    'Installed capability, explicit permission': '已安装能力，明确权限',
    'Agent, tool, and declarative plugin inventory with source, license, permission, and integrity evidence.':
      'Agent、工具与声明式插件的来源、许可证、权限与完整性证据。',
    'Search ecosystem': '搜索生态',
    'Import local manifest': '导入本地清单',
    'Plugin manifest JSON is invalid.': '插件清单 JSON 无效。',
    Agents: 'Agent',
    'Ready tools': '就绪工具',
    'Installed plugins': '已安装插件',
    'Enabled plugins': '已启用插件',
    PLUGIN: '插件',
    License: '许可证',
    Source: '来源',
    'Package digest': '包摘要',
    Granted: '已授权',
    Install: '安装',
    'Grant required permissions': '授予必需权限',
    Enable: '启用',
    Disable: '禁用',
    Update: '更新',
    Uninstall: '卸载',
    'Report title': '报告标题',
    'Report content': '报告内容',
    'Run budgeted plugin': '运行受预算控制的插件',
    'No ecosystem items match this search.': '没有匹配此搜索的生态项目。',
    'S8 runs declarative handlers only; arbitrary third-party code remains disabled until an OS sandbox is verified.':
      'S8 仅运行声明式处理器；在操作系统沙箱通过验证前，不执行任意第三方代码。',
    'BACKUP & RESTORE': '备份与恢复',
    'Verified local recovery points': '可验证的本地恢复点',
    'SQLite integrity, database digest, and plugin data are checked before a restore is scheduled.':
      '安排恢复前会检查 SQLite 完整性、数据库摘要与插件数据。',
    'Create backup': '创建备份',
    'No backups created yet.': '尚无备份。',
    'Plugin data': '插件数据',
    Included: '已包含',
    'Not included': '未包含',
    Digest: '摘要',
    Verify: '验证',
    'Restore on next launch': '下次启动时恢复',
    'Verified backup created: {backupId}': '已验证备份已创建：{backupId}',
    'Backup verified: {backupId}': '备份已验证：{backupId}',
    'Restore scheduled for next launch: {backupId}':
      '已安排在下次启动时恢复：{backupId}',
    'DECISION STRATEGIES': '决策策略',
    'Decide with replayable evidence': '基于可回放证据作出决策',
    'Centralized rules, bounded voting, honest prediction fallback, and adaptive routing.':
      '集中规则、有限投票、诚实的预测退化与自适应路由。',
    'Machine selection': '机器选择',
    'No trained model; deterministic baseline used.':
      '没有已训练模型，已使用确定性基线。',
    'Metrics and dissent': '指标与反对意见',
    score: '评分',
    'vote weight': '投票权重',
    'No recorded dissent.': '没有记录的反对意见。',
    'Human override': '人工否决',
    'Override selection': '人工选择',
    'Apply human override': '应用人工否决',
    'New decision': '新建决策',
    Strategy: '策略',
    'Decision question': '决策问题',
    'Candidate ID': '候选 ID',
    Title: '标题',
    'Evidence score': '证据评分',
    Risk: '风险',
    'Cost USD': '费用（美元）',
    'Duration minutes': '预计分钟',
    unknown: '未知',
    'Remove candidate': '删除候选',
    'Add candidate': '添加候选',
    'Maximum risk': '最大风险',
    'Maximum voting rounds': '最大投票轮次',
    Votes: '投票',
    'Add vote': '添加投票',
    Candidate: '候选',
    Confidence: '置信度',
    'Vote rationale': '投票理由',
    'Remove vote': '删除投票',
    'Evaluate decision': '评估决策',
    'No decisions recorded yet.': '尚无决策记录。',
    'No cloud dependency required': '无需云依赖',
    'Desktop ↔ local service ↔ durable event log': '桌面端 ↔ 本地服务 ↔ 持久事件日志',
  },
};

export function detectLocale(language: string | undefined): Locale {
  return language?.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
}

export function createTranslator(locale: Locale) {
  return (text: string, values: Record<string, string | number> = {}) => {
    const template = messages[locale][text] ?? text;
    return template.replace(/\{(\w+)\}/gu, (_match, key: string) =>
      String(values[key] ?? `{${key}}`),
    );
  };
}

interface UiSettings {
  locale: Locale;
  theme: Theme;
  setLocale: (locale: Locale) => void;
  setTheme: (theme: Theme) => void;
  t: ReturnType<typeof createTranslator>;
}

const UiSettingsContext = createContext<UiSettings | null>(null);

function initialLocale(): Locale {
  if (typeof window === 'undefined') return 'en';
  return detectLocale(window.localStorage.getItem('madh.locale') ?? navigator.language);
}

function initialTheme(): Theme {
  if (typeof window === 'undefined') return 'light';
  const stored = window.localStorage.getItem('madh.theme');
  if (stored === 'light' || stored === 'dark') return stored;
  return window.matchMedia('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light';
}

export function UiSettingsProvider({ children }: { children: ReactNode }) {
  const [locale, setLocale] = useState<Locale>(initialLocale);
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const t = useMemo(() => createTranslator(locale), [locale]);

  useEffect(() => {
    document.documentElement.lang = locale;
    localStorage.setItem('madh.locale', locale);
  }, [locale]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('madh.theme', theme);
  }, [theme]);

  return (
    <UiSettingsContext.Provider value={{ locale, theme, setLocale, setTheme, t }}>
      {children}
    </UiSettingsContext.Provider>
  );
}

export function useUiSettings(): UiSettings {
  const settings = useContext(UiSettingsContext);
  if (!settings) {
    throw new Error('useUiSettings must be used inside UiSettingsProvider');
  }
  return settings;
}
