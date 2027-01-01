# T3 Discussion Room（多智能体讨论室定制版）

> [!IMPORTANT]
> **非官方定制分支声明（Unofficial Custom Fork）**
> 本仓库是基于开源项目 [T3 Code (`pingdotgg/t3code`)](https://github.com/pingdotgg/t3code)（当前同步上游基线：`v0.1.18`）维护的个人非官方定制版本，专注于**多智能体讨论室、跨代理盲审与阶段化实施协同**。本仓库与 T3 Tools, Inc. 无官方隶属、赞助或背书关系；源代码遵循 [MIT License](./LICENSE)，上游商标与品牌规范见 [TRADEMARK.md](./TRADEMARK.md)。

---

## 核心定制特性

在保留上游多代理接入（Codex、Claude Code、Antigravity、Oh My Pi、OpenCode、Cursor、Gemini、GitHub Copilot 及通用 [ACP](./docs/user/providers-acp.md) 代理）、Git 工作树隔离与远程连接能力的基础上，本定制版完整内置了**多智能体讨论室（Multi-Agent Discussion Room）**工作流（覆盖 Server、Web / Desktop 与 Android 移动端）：

### 1. 多智能体讨论室与独立盲审

- **双模式协同**：支持 **群聊讨论（Group Chat）** 与 **独立盲审（Independent Blind Review）** 一键切换，可配置多轮自动追问与专属 **总结裁决模型（Summary Model）** 自动收敛共识。
- **频道与侧聊**：支持主会场公开讨论，以及与单个成员或指定小组开启 **私聊 / 小组侧聊（Side Chat）**，按需将侧聊结论分享回主会场。
- **成员模型与推理强度持久化**：讨论中途切换任意成员的模型或推理档位（如 `high` / `xhigh`）后，在后续发言、排队消息、阶段自动审查与重跑中持久生效，不会回退到建房初始配置。

### 2. 一键「交接到新讨论室」（原生双会话引用）

- **零延迟独立交接草稿**：当讨论轮次过长或成员上下文逼近上限时，可在讨论室标题菜单或房间侧栏点击 **「交接到新讨论室」**，立即打开隔离的新讨论草稿（原讨论室与正在运行的任务保持原样）。
- **原生双引用 + 阵容与基线继承**：
  - 默认自动挂载 **当前讨论室 + 最近关联实施会话** 两枚原生会话引用胶囊（导出时自动区分 `User` / `System` / `Agent` / `Scheduled Task` 消息来源，防止系统自动派单与人工真实指令混淆）。
  - 自动继承当前活跃成员阵容、模型参数、运行权限与讨论模式。
  - 自动解析关联实施员工作树的最新已提交 `HEAD SHA` 作为新讨论成员的代码基线；若工作树存在未提交修改，会在草稿基线栏明确提示。
- **派工引用透传**：在新讨论室首次派发新实施员或配置自动驾驶时，默认提供 **「附带交接来源引用」** 选项，确保新实施员也能按需读取交接前的讨论与实施历史，避免跨代失忆。

### 3. 实施联动与阶段自动审查（Stage Review）

- **讨论即派工与 `t3_discussion_implement` 原生直派**：可直接从界面发起独立 Git 工作树实施会话；也可按轮开启 **「T3 工具」**，由讨论成员直接调用 `t3_discussion_implement` 无中生有新建实施员、按成员名/模型指派实施员或向现有关联实施员追派任务（可选按需挂载 `stageReview: true` 自动阶段审查），常规讨论与自动审查轮次默认保持工具关闭。
- **实时并发轮次感知（零死板禁令）**：多人讨论轮次自动附带房间实时成员与当前接话棒并发事实，且 `t3_discussion_read` 实时透出公开轮次正在发言中的成员状态（`inProgressReplies`），让成员自然衔接「首棒并行亮方案 → 自动接话棒对线」节奏，避免误判队友未运行而重复派生替身子代理。
- **完成后自动送回审查**：实施完成后自动冻结代码快照，将阶段报告送回讨论室由多成员联合审查；发现明确阻塞项时按设定上限自动打回原实施会话返修。
- **自然顺延与实施期指令同步**：实施期间在实施线程补充插话或调整要求不会打断已挂载的阶段审查——系统会等待实施线程自然结算后顺延触发审查，并自动将实施窗口内你在讨论室或实施线程补充的真实要求同步给审查成员与总结裁决员。

### 4. 讨论室自动驾驶（Autopilot）与阶段确认门禁

- **全流程或半自动推进**：支持按讨论共识自动推进“派工 → 实施 → 多成员审查 → 返修 → 终审交付”。
- **阶段前暂停确认（`pauseAfterStagePass`）**：支持勾选 **「进入下一阶段前暂停，等我确认」** —— 单阶段内部自动完成编码与审查返修闭环，当前阶段通过后自动暂停等待人工验收确认，再推进下一阶段。

### 5. 全端讨论室原生语音输入与内联播放（Desktop / Web / Android）

- **收件人感知的双模语音输入**：桌面端、Web 与 Android 讨论室（新建讨论及主会场 / 私聊 / 小组各频道）均支持麦克风语音输入；当本轮实际收件成员全员支持原生音频输入且开启 **「原始音频」** 时，直接录制生成原声录音附件直发（支持纯语音、文字+语音混发及运行中插话立即发送），若包含不支持音频的成员则自动降级走语音转文字。
- **双端内联波形播放**：桌面端 / Web 与 Android 讨论室用户气泡均支持直接回听已发送的语音条（自动隐藏内部附件占位引用）。

---

## 与官方版双端隔离共存

本定制版在桌面端与 Android 端均做了独立身份与存储隔离，**可与官方版同时安装、同时运行，互不抢占单实例锁或污染数据库**：

| 平台               | 应用名称             | 标识 (`appId` / `package`)        | 隔离数据目录 / 说明                                                                                                                                                                              |
| ------------------ | -------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Windows 桌面端** | `T3 Discussion Room` | `local.t3code.discussion.room.v2` | 服务端数据与工作树位于 `%USERPROFILE%\T3DiscussionRoom\profile`；Electron 会话与单实例锁位于 `%USERPROFILE%\T3DiscussionRoom\browser`；默认关闭官方自动更新（`T3CODE_DISABLE_AUTO_UPDATE=true`） |
| **Android 移动端** | `T3 讨论版`          | `com.t3tools.t3code.discussion`   | 独立包名、青绿色自适应图标与 `t3code-discussion://` URL Scheme，可与官方 `com.t3tools.t3code` 并存安装                                                                                           |

---

## 安装包下载（Releases）

可直接前往本仓库 [**Releases**](https://github.com/mosslynx/t3-discussion-room/releases) 页面下载对应平台的预编译安装包：

1. **Windows 桌面端（64 位）**
   - `T3-Discussion-Room-Setup-<version>-x64.exe`：Windows x64 安装程序，安装后直接启动即可使用独立配置目录 `%USERPROFILE%\T3DiscussionRoom`。
2. **Android 移动端（按设备架构二选一）**
   - `t3-discussion-arm64-release.apk`：**手机真机**使用（`arm64-v8a` 架构，已签名 Release 包）。
   - `t3-discussion-x86_64-release.apk`：**PC 端 Android 模拟器**使用（如 MuMu 模拟器等 `x86_64` 架构，已签名 Release 包）。

手机端或远程浏览器可通过局域网、Tailscale、反向代理或配对链接连接桌面端宿主服务（详见 [远程访问说明](./docs/user/remote-access.md)）。

---

## 本地开发与上游同步

### 1. 双远端配置（防止误推官方仓库）

本地工作区建议保留 `origin` 指向官方上游仓库以便随时拉取合并，使用独立远端 `custom` 指向本定制仓库：

```powershell
# 查看当前远端
git remote -v

# 禁止向官方 origin 误推送（保留拉取能力）
git remote set-url --push origin no_push

# 添加个人定制版远端（若尚未添加）
git remote add custom https://github.com/mosslynx/t3-discussion-room.git
```

### 2. 同步官方上游更新

```powershell
git fetch origin
git merge origin/main
vp i
vp run check:changed
git push custom main
```

### 3. 常用开发与校验命令

- 安装依赖：`vp i`
- 启动本地开发服务：`vp run dev`
- 定向格式 / Lint / 类型与 Effect 规则检查：`vp run check <修改的文件路径>`
- 增量校验：`vp run check:changed`
- 多语言词条生成与校验（在 `apps/web` 与 `apps/mobile` 下）：`vp run i18n:generate` / `vp run i18n:check`

更多架构与内部模块设计请参考 [内部文档目录](./docs/README.md) 与 [开发运行手册](./docs/operations/00_development.md)。

---

## 开源许可与商标说明

- 本仓库源代码基于 [MIT License](./LICENSE) 许可。
- 上游项目由 [T3 Tools, Inc.](https://github.com/pingdotgg/t3code) 开发维护；`T3 Code`、`T3 Connect`、`T3 Tools` 名称及相关标识归 T3 Tools, Inc. 所有。若需将本定制分支转为公开分发，请务必遵循 [TRADEMARK.md](./TRADEMARK.md) 先行替换全部品牌名称与图标资源。
