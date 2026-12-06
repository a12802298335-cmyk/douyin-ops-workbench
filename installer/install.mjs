#!/usr/bin/env node
/**
 * 跨 Agent 一键安装器（支持 Antigravity / DeepSeek Harness (DSH) / Codex / Claude Code / Cursor）
 * 默认安全策略：
 * - Antigravity: 自动写入 ~/.gemini/config/plugins/douyin-ops/（源码与数据留在当前项目目录，配置目录仅几 KB 清单）
 * - DSH / Codex / Claude Code / Cursor: 安装通用 SKILL.md 并输出或安全写入标准 MCP 配置
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const HOME = os.homedir();
const SERVER_PATH = path.join(PROJECT_ROOT, 'src', 'server.mjs');
const DATA_DIR = path.join(PROJECT_ROOT, 'data');
const SKILL_SRC = path.join(PROJECT_ROOT, 'skills', 'douyin-ops', 'SKILL.md');
const LOGO_SRC = path.join(PROJECT_ROOT, 'assets', 'logo.svg');

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const targetArg = (() => {
  const idx = args.indexOf('--target');
  if (idx >= 0 && args[idx + 1]) return args[idx + 1];
  const eq = args.find((a) => a.startsWith('--target='));
  return eq ? eq.slice('--target='.length) : 'antigravity';
})();

const targets = targetArg === 'all'
  ? ['antigravity', 'dsh', 'codex', 'claude-code', 'cursor']
  : targetArg.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

function writeFileSafe(filePath, content) {
  if (dryRun) {
    console.log(`[dry-run] 将写入: ${filePath}`);
    return;
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
  console.log(`[OK] 已写入: ${filePath}`);
}

function copyFileSafe(src, dst) {
  if (dryRun) {
    console.log(`[dry-run] 将复制: ${src} -> ${dst}`);
    return;
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  console.log(`[OK] 已复制: ${dst}`);
}

function installAntigravity() {
  const pluginDir = path.join(HOME, '.gemini', 'config', 'plugins', 'douyin-ops');
  const pluginJson = {
    name: 'douyin-ops',
    displayName: '抖音运营工作台',
    version: '1.0.0',
    description: '抖音 AI 工具/科普/资讯赛道全链路运营工作台（左侧边栏 MCP App + 作品爬坡复盘 + 评论矿山 + 对标雷达 + 发前体检）',
    logo: 'assets/logo.svg',
  };
  const mcpConfig = {
    mcpServers: {
      ops: {
        command: 'node',
        args: [SERVER_PATH, `--data_dir=${DATA_DIR}`],
      },
    },
  };

  writeFileSafe(path.join(pluginDir, 'plugin.json'), JSON.stringify(pluginJson, null, 2));
  writeFileSafe(path.join(pluginDir, 'mcp_config.json'), JSON.stringify(mcpConfig, null, 2));
  copyFileSafe(SKILL_SRC, path.join(pluginDir, 'skills', 'douyin-ops', 'SKILL.md'));
  copyFileSafe(LOGO_SRC, path.join(pluginDir, 'assets', 'logo.svg'));
  console.log('-> Antigravity 插件已注册！重启或刷新 MCP 后，左侧边栏将出现「抖音运营工作台」入口。');
}

function installDsh() {
  const skillDst = path.join(HOME, '.dsh', 'skills', 'douyin-ops', 'SKILL.md');
  copyFileSafe(SKILL_SRC, skillDst);
  const snippetPath = path.join(PROJECT_ROOT, 'installer', 'dsh-mcp-snippet.json');
  const snippet = {
    name: 'douyin-ops',
    transport: 'stdio',
    command: 'node',
    args: [SERVER_PATH, `--data_dir=${DATA_DIR}`],
  };
  writeFileSafe(snippetPath, JSON.stringify(snippet, null, 2));
  console.log('-> DSH (DeepSeek Harness) 技能已安装至 ~/.dsh/skills/douyin-ops/。');
  console.log(`-> 为保护现有 DSH Cordis 配置，未自动覆盖 cordis.yml；请将 ${snippetPath} 中的 stdio MCP 项加入 DSH MCP 管理。`);
}

function installCodex() {
  const skillDst = path.join(HOME, '.codex', 'skills', 'douyin-ops', 'SKILL.md');
  copyFileSafe(SKILL_SRC, skillDst);
  const tomlSnippet = `\n[mcp_servers.douyin_ops]\ncommand = "node"\nargs = [${JSON.stringify(SERVER_PATH)}, ${JSON.stringify(`--data_dir=${DATA_DIR}`)}]\n`;
  const snippetPath = path.join(PROJECT_ROOT, 'installer', 'codex-mcp-snippet.toml');
  writeFileSafe(snippetPath, tomlSnippet.trimStart());
  console.log('-> Codex 技能已安装至 ~/.codex/skills/douyin-ops/。');
  console.log(`-> 为避免误改 ~/.codex/config.toml，请按需将 ${snippetPath} 追加到 ~/.codex/config.toml。`);
}

function installClaudeCode() {
  const skillDst = path.join(HOME, '.claude', 'skills', 'douyin-ops', 'SKILL.md');
  copyFileSafe(SKILL_SRC, skillDst);
  const cmd = `claude mcp add douyin-ops -- node "${SERVER_PATH}" "--data_dir=${DATA_DIR}"`;
  const snippetPath = path.join(PROJECT_ROOT, 'installer', 'claude-code-install.txt');
  writeFileSafe(snippetPath, `${cmd}\n`);
  console.log('-> Claude Code 技能已安装至 ~/.claude/skills/douyin-ops/。');
  console.log(`-> 在终端运行以下命令即可注册 MCP：\n   ${cmd}`);
}

function installCursor() {
  const snippet = {
    mcpServers: {
      'douyin-ops': {
        command: 'node',
        args: [SERVER_PATH, `--data_dir=${DATA_DIR}`],
      },
    },
  };
  const snippetPath = path.join(PROJECT_ROOT, 'installer', 'cursor-mcp-snippet.json');
  writeFileSafe(snippetPath, JSON.stringify(snippet, null, 2));
  console.log(`-> Cursor MCP 配置片段已生成：${snippetPath}（复制到 ~/.cursor/mcp.json 即可）。`);
}

console.log(`[douyin-ops-install] 项目根目录: ${PROJECT_ROOT}`);
console.log(`[douyin-ops-install] 目标 Agent: ${targets.join(', ')}${dryRun ? ' (DRY-RUN)' : ''}`);

for (const t of targets) {
  if (t === 'antigravity' || t === 'agy') installAntigravity();
  else if (t === 'dsh') installDsh();
  else if (t === 'codex') installCodex();
  else if (t === 'claude-code' || t === 'claude') installClaudeCode();
  else if (t === 'cursor') installCursor();
  else console.warn(`[warn] 未知目标: ${t}`);
}
