---
name: douyin-ops
description: 抖音 AI 工具、AI 科普、AI 资讯赛道全链路运营技能。支持同步自家作品及秒级留存/流量曲线、本地视频多模态视听质检、粘贴他人作品链接一键拆解并提取口播逐字稿（与自家数据严格隔离）、评论4桶分流与审核后单条代发、按自定义时长生成口播方案并导出工程包、发前违禁词体检与半自动上传存草稿。适用于 Antigravity、DeepSeek Harness (DSH)、Codex、Claude Code、Cursor。
---

# 抖音运营副驾驶（AI 工具 · AI 科普 · AI 资讯赛道）

本技能配合 `douyin-ops` MCP Server 使用，**严格区分「我自己的作品复盘」与「他人爆款拆解」**。

## 一、可用 MCP 工具速查（共 19 个）

| 工具名 | 归属分区 | 用途 |
| :--- | :--- | :--- |
| `open_douyin_workbench` | 全局工作台 | 在 Antigravity 打开左侧/右侧交互工作台（默认聚焦我的近 3 条作品与官方曲线） |
| `douyin_open_web_workbench` | 全局工作台 | 为 DSH / Codex / Claude Code / Cursor 拉起 `http://127.0.0.1:18920` 浏览器版工作台 |
| `douyin_auth_status` / `douyin_open_login` | 账号连接 | 检测创作者中心登录态 / 打开独立 Chrome 窗口扫码登录 |
| `douyin_sync_works` | **我的账号** | 从创作者中心同步自家作品指标，直取抖音官方**秒级留存曲线（含同类对比）、分时播放趋势、流量来源占比与搜索词明细** |
| `douyin_media_qa` | **我的账号** | 关联本地 `.mp4/.mov` 成片做 FFprobe 响度/画幅 + 关键帧（联动最大流失秒）多模态视听质检 |
| `douyin_save_review` | **我的账号** | 将对自家作品的数据复盘与多模态看片结论写入「我的复盘台」 |
| `douyin_sync_comments` / `douyin_reply_comment` | **我的账号** | 同步自家近期评论并按 AI 赛道 4 桶分流；人工审核后单条代发回复或置顶评论 |
| `douyin_parse_external_video` | **他人作品** | **粘贴别人的抖音分享口令 / 短链 / 视频页链接**，自动提取互动结构（藏赞比/转赞比/评赞比）与高赞热评痛点，存入独立的「他人作品拆解库」 |
| `douyin_extract_external_transcript` | **他人作品** | 多级提取他人爆款视频的带 `[MM:SS]` 时间轴口播逐字稿（官方字幕轨优先 → 无水印音轨转写） |
| `douyin_save_external_breakdown` | **他人作品** | 将 AI 对他人爆款的黄金前 3 秒、全片结构拆解与**我方像素级借力方案**保存回「他人作品拆解库」 |
| `douyin_scan_benchmark` | **他人作品** | 低频巡检单个对标账号公开主页（`>=3x` 中位赞自动标红） |
| `douyin_manage_topic` / `douyin_prepublish_check` | 选题与发稿 | 选题增删改与抖音 AI 赛道违禁词/限流词体检 |
| `douyin_generate_script_pack` | 选题与发稿 | 按自定义目标时长（15–600 秒）生成口播全稿与分镜表，并导出 `口播全稿.md` / `配音纯文本.txt` / `storyboard.json` |
| `douyin_prepare_publish` | 选题与发稿 | 先过违禁词体检，再半自动上传本地 `.mp4` 并填好标题/简介/`#话题`/定时时间，默认停在人工确认页（`review`）或自动存草稿箱（`draft`） |
| `douyin_get_overview` | 全局读取 | 读取本地 SQLite 全量状态（`works` 为自家作品，`externalBreakdowns` 为他人单品拆解） |

## 二、核心运营与拆解规范

1. **自家作品聚焦原则**：日常复盘默认聚焦**最近发布的 3 条作品**及其秒级留存曲线、流量来源（推荐页 vs 搜索长尾）与搜索词，早期历史作品默认折叠归档。
2. **他人单品拆解三步法**（收到用户发来的抖音分享链接/口令时）：
   - 第一步：调用 `douyin_parse_external_video` 抓取公开指标与高赞热评，按需调用 `douyin_extract_external_transcript` 提取逐字稿；
   - 第二步：分析其**藏赞比**（`>=1.0` 为高干货工具属性）、**黄金前 3 秒钩子句式**与评论区未满足痛点；
   - 第三步：生成我方差异化借力选题，调用 `douyin_save_external_breakdown` 存入「他人作品拆解库」。
3. **风控与合规红线**：严禁自动绕过验证码/滑块；严禁跳过人工确认自动点击发布；严禁批量刷屏回复评论。
