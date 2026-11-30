<div align="center">

# MADH

### Multi-Agent Development Hub

**面向多 Agent 开发的本地控制平面**

[![Windows 11](https://img.shields.io/badge/Windows-11-0078D4?logo=windows&logoColor=white&style=flat-square)](https://www.microsoft.com/windows/windows-11)
[![Electron 45.5](https://img.shields.io/badge/Electron-45.5-47848F?logo=electron&logoColor=white&style=flat-square)](https://www.electronjs.org/)
[![React 19.3](https://img.shields.io/badge/React-19.3-61DAFB?logo=react&logoColor=black&style=flat-square)](https://react.dev/)
[![TypeScript 7.0](https://img.shields.io/badge/TypeScript-7.0-3178C6?logo=typescript&logoColor=white&style=flat-square)](https://www.typescriptlang.org/)

[![Node.js 24](https://img.shields.io/badge/Node.js-24-339933?logo=nodedotjs&logoColor=white&style=flat-square)](https://nodejs.org/)
[![pnpm 11](https://img.shields.io/badge/pnpm-11-F69220?logo=pnpm&logoColor=white&style=flat-square)](https://pnpm.io/)
[![Fastify 5](https://img.shields.io/badge/Fastify-5-000000?logo=fastify&logoColor=white&style=flat-square)](https://fastify.dev/)
[![SQLite 3.54](https://img.shields.io/badge/SQLite-3.54-003B57?logo=sqlite&logoColor=white&style=flat-square)](https://www.sqlite.org/)
[![Tests](https://img.shields.io/badge/tests-232%20passed-brightgreen?logo=vitest&logoColor=white&style=flat-square)](#快速开始)
[![Status](https://img.shields.io/badge/status-public%20preview-2F81F7?style=flat-square)](#已实现能力)

[English](README.md) · **简体中文** · [用户指南](docs/user-guide.zh-CN.md) · [架构说明](docs/development/architecture.md) · [已知问题](docs/release/KNOWN_ISSUES.md)

</div>

MADH（Multi-Agent Development Hub）是一款 Windows 优先的桌面端与本地服务
平台，用于发现、组织、调度和审计不同来源的 AI 开发 Agent。产品采用
Agent 中立设计，不把任何厂商或当前开发机上的 Agent 写死为唯一成员。

> **当前状态：公开技术预览。** S1 基础架构至 S9 打包、备份恢复、压力验证与
> 发布验证已在 Windows 构建中可运行。核心能力在本地回环地址运行，状态持久化到
> SQLite WAL；配置好的可调用 CLI 适配器会经过预算门禁后执行，执行结果带签名
> 证据并可重放。真实厂商调用仍取决于用户配置的凭据。

## 核心理念

1. **Agent 中立：** 通过官方 API、SDK、CLI 或 MCP 接入任意兼容 Agent。
2. **角色与实例分离：** 用户可以自由定义角色、能力与协作关系。
3. **本地优先：** 核心流程不强制依赖付费云服务；未知成本和用量不得伪装成真实值。
4. **控制先于执行：** 权限、预算和高风险操作由本地普通程序控制。
5. **证据优先：** 任务完成、推荐和协作消息必须来自可追溯证据。
6. **本地存储可配置：** 大型开发数据可使用首选数据根目录，同时兼容不同磁盘环境。

## 已实现能力

| 能力 | 状态 |
| --- | --- |
| 安全桌面端 + 本地服务 + SQLite 事件流 | S1 |
| 真实 Agent 发现、注册与能力证据 | S2 垂直切片；真实可调用状态取决于用户凭据 |
| 开发环境与 PATH 冲突检测 | S3 垂直切片 |
| 任务 DAG、工作区根目录、状态机、乐观并发、加权进度与候选推荐 | S4 垂直切片；执行器证据可验证 |
| 智能协作中心、消息来源、交接与干预 | S5 垂直切片；活动 Windows 进程树支持真实挂起与取消 |
| 确定性 Token、调用、并发、时长和成本硬限制 | S6 核心/API/UI 与持久账本已实现 |
| Windows AppContainer CLI 沙盒 | 工作区/外部配置 ACL、网络能力和 Job Object 已实现 |
| 集中、投票、预测退化、自适应决策与人工否决 | S7 已实现 |
| 声明式插件、显式授权、预算化调用、更新与保留数据卸载 | S8 已实现 |
| 安装包、备份恢复、压力与安全测试、安装版运行验证 | S9 内部候选；安装包签名仍待完成 |

![MADH 桌面基础版](docs/assets/s1-foundation.png)

## 快速开始

要求：

- Windows 11
- Node.js 24+
- pnpm 11+

```powershell
pnpm install
pnpm build
pnpm dev
```

验证：

```powershell
pnpm check
pnpm test
pnpm verify:ui
```

桌面界面支持简体中文与英文，并提供可持久化的白天/夜间双主题；首次启动会跟随
操作系统语言和配色偏好。

## 文档

- [用户指南](docs/user-guide.zh-CN.md)
- [发布说明](docs/release/RELEASE_NOTES_0.1.0.md)
- [已知问题](docs/release/KNOWN_ISSUES.md)
- [产品与工程规范](docs/reference/spec-v1.0)
- [开发说明](docs/development/development.md)
- [架构说明](docs/development/architecture.md)
- [API 契约](docs/api/core-api-v1.md)

## 安全与隐私

默认服务只监听 `127.0.0.1`。请勿公开 Agent 会话、Cookie、令牌、用户数据库、
私人日志或未经脱敏的本机路径。

## 许可证

仓库以 `UNLICENSED` 状态公开供技术预览。公开可查看不代表授权再分发源码或
随附素材。
