# 抖音运营工作台（`douyin-ops-workbench`）

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-22.5%2B%20%2F%2024%20LTS-green.svg)](https://nodejs.org/)
[![MCP](https://img.shields.io/badge/MCP-19%20Tools%20%2B%20MCP%20App-orange.svg)](https://modelcontextprotocol.io/)

面向 **抖音 AI 工具 / AI 科普 / AI 资讯** 创作者的本地开源全链路运营工作台。  
集成了 **本地 SQLite 数据仓 + 单文件交互式工作台（MCP App & 浏览器双模）+ Playwright 独立 Profile 登录态采集 + 19 个标准 MCP 工具**，可无缝接入 **Antigravity、Claude Code、Codex、Cursor、DeepSeek Harness (DSH)** 等主流 AI Agent，也可直接作为独立本地 Web 工作台使用。

> **隐私与合规底线**：所有账号 Cookie、作品数据、复盘笔记均 100% 存储在你本机的 `data/` 目录，不经过任何第三方服务器；**绝不自动绕过验证码/滑块、绝不跳过人工确认自动发布视频、绝不批量刷屏回复评论**。

---

## 核心功能一览

| 工作台模块 | 核心能力 |
| :--- | :--- |
| **1. 我的作品（近 3 条聚焦）** | 同步创作者中心真实作品指标，直取抖音官方 **秒级留存/流失曲线（含同类作者对比）**、**分时播放趋势**、**流量来源占比（推荐/搜索/关注等 + 历史差值）** 与 **看前搜 / 看后激发搜关键词**；支持关联本地 `.mp4/.mov` 做 **FFprobe 响度/画幅 + 关键帧视听质检**，原地一键生成深度复盘报告。 |
| **2. 我的复盘台** | 归档自家作品复盘（与他人作品严格隔离），支持一键将复盘建议带入「选题与发稿」草稿区，自由修改下一期方向后落库。 |
| **3. 他人作品拆解 & 对标雷达** | 粘贴任意抖音分享口令 / 短链 / 视频页链接，提取互动比（藏赞比/转赞比/评赞比）与高赞热评痛点；支持多级提取 **口播逐字稿**（官方字幕轨优先 → 无水印音轨转写）；支持低频扫描对标账号主页并标红 `>=3x` 中位赞爆款；遇人机验证自动保留可见窗口等待最多 60 秒，手动滑完立刻继续。 |
| **4. 评论区矿山** | 自动同步近期评论并按 **转化线索 / 高价值追问 / 争议反驳 / 常规互动** 4 桶分流；支持 AI 拟稿、人工审核修改后单条代发回复或置顶评论。 |
| **5. 选题与发稿** | 支持 **选本地成片自动读片填表**（优先读取同目录字幕/分镜，支持自动听音）与 **一句话 AI 扩写**；支持 **自由选择目标视频时长（15–600 秒）** 按修改后的方向一键生成口播全稿并导出 `口播全稿.md` / `配音纯文本.txt` / `storyboard.json`，提供 **一键复制标准做片方案（可直接新开话题做视频）**；内置抖音 AI 赛道违禁词体检，支持半自动上传填表到人工确认页或存草稿箱。 |

---

## 环境要求

- **Node.js**：`v22.5+`（推荐 **Node.js 24 LTS**，内置 `node:sqlite`，无需编译任何 C++ 原生模块）
- **浏览器**：本机已安装 **Chrome** 或 **Microsoft Edge**（自动复用，无需额外下载几百 MB 的 Chromium）
- **FFmpeg（可选）**：仅在使用「本地成片视听质检」或「无字幕外部视频听音转写」时需要，安装后加入系统 `PATH` 即可

---

## 3 步快速开始

### 1. 克隆并安装依赖

```bash
git clone https://github.com/a12802298335-cmyk/douyin-ops-workbench.git
cd douyin-ops-workbench
npm install
npm run build:web
```

### 2. 启动方式（任选其一）

#### 方式 A：作为独立本地 Web 工作台直接打开（所有系统通用）

```bash
npm run web
```

终端会输出访问地址（默认 `http://127.0.0.1:18920`），用浏览器打开即可使用。首次打开内置示例数据供体验，点击顶部 **「扫码登录」** 即可连接你自己的抖音创作者中心。

#### 方式 B：一键安装为 AI Agent 插件 / MCP Server

```bash
# 安装到 Antigravity（左侧边栏自动挂载原生工作台）
npm run install:agy

# 或一次性为 Antigravity / Claude Code / Codex / Cursor / DSH 生成 Skill 与 MCP 配置片段
node installer/install.mjs --target all
```

> 安装器生成的配置片段位于 `installer/` 目录下（已被 `.gitignore` 忽略），按终端提示将其加入对应客户端的 MCP 配置即可。

### 3. 验证安装

```bash
npm run test:smoke
```

看到 `MCP stdio 协议测试通过` 与 `本地 Web Bridge 测试通过` 即表示全部就绪。

---

## 可选环境变量配置

所有环境变量均**非必填**——不配置任何 API Key 也可以直接使用本地数据采集、0-Token 规则诊断、违禁词体检与本地分镜模板；配置后可解锁大模型深度复盘、自动扩写与多模态看片听音：

| 环境变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `DOUYIN_VIDEO_DIR` | `./videos` | 本地成片扫描目录 & 口播工程包导出目录（建议指向你的视频素材文件夹） |
| `DEEPSEEK_API_KEY` | 无 | 用于工作台深度复盘、读片/一句话自动填表与口播全稿生成（默认调用 `deepseek-chat`） |
| `OPENAI_API_KEY` | 无 | 备选 OpenAI 兼容文本大模型与 Whisper 音频转写 |
| `DOUYIN_LLM_BASE_URL` / `DOUYIN_LLM_MODEL` | 自动推断 | 自定义任意 OpenAI 兼容接口地址与模型名 |
| `GEMINI_API_KEY` | 无 | 用于本地视频多模态视听质检与音频原生转写（默认 `gemini-2.5-flash`） |
| `FFMPEG_PATH` / `FFPROBE_PATH` | 系统 `PATH` | 若 `ffmpeg` 未加入系统 `PATH`，可手动指定可执行文件路径 |
| `DOUYIN_BROWSER_PATH` | 自动探测本机 Chrome/Edge | 手动指定浏览器可执行文件路径 |

---

## 19 个 MCP 工具清单

| 分类 | 工具名 | 说明 |
| :--- | :--- | :--- |
| **工作台入口** | `open_douyin_workbench` / `douyin_open_web_workbench` | 打开 Antigravity 原生侧栏工作台 / 拉起本地 Web 工作台 |
| **账号与同步** | `douyin_auth_status` / `douyin_open_login` / `douyin_sync_works` / `douyin_sync_comments` / `douyin_get_overview` | 登录态检测、弹窗扫码登录、同步自家作品与秒级留存/流量曲线、同步评论、读取全量状态 |
| **复盘与质检** | `douyin_save_review` / `douyin_media_qa` | 保存自家作品复盘笔记、执行本地 `.mp4` 多模态视听质检 |
| **他人拆解与对标** | `douyin_parse_external_video` / `douyin_extract_external_transcript` / `douyin_save_external_breakdown` / `douyin_scan_benchmark` | 抓取外部单条视频、提取口播逐字稿、保存拆解与借力方案、低频巡检对标账号 |
| **评论互动** | `douyin_reply_comment` | 人工审核后单条代发回复或置顶评论（支持 `dryRun`） |
| **选题与发稿** | `douyin_manage_topic` / `douyin_prepublish_check` / `douyin_generate_script_pack` / `douyin_prepare_publish` | 选题增删改、AI 赛道违禁词体检、按自定义时长生成口播方案并导出工程包、半自动上传填表/存草稿 |

---

## 常见问题

1. **使用中弹出抖音验证码/滑块怎么办？**  
   - 在「拆解他人作品」和「扫描对标账号」时，插件会自动将可见 Chrome 窗口置顶并**最多等待 60 秒**；你手动滑完验证码后，系统会立刻检测到通过并继续抓取，不会死等 60 秒。  
   - 若静默同步时提示风控或登录态失效，点击顶部 **「扫码登录」** 在插件专属窗口内过一次验证即可自动保存 Cookie。
2. **如何彻底清空本地数据或卸载？**  
   - 删除项目根目录下的 `data/` 文件夹即可彻底清除本地 SQLite 数据库与浏览器登录态；  
   - Antigravity 用户删除 `~/.gemini/config/plugins/douyin-ops/` 即可卸载插件。

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。请严格遵守抖音平台服务条款与相关法律法规，仅用于个人创作者合法的自身账号复盘与公开内容学习研究。
