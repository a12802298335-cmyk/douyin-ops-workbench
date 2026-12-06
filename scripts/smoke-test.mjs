/**
 * 端到端冒烟测试：
 * 1) 验证 MCP stdio 协议（initialize / tools/list / resources/list / resources/read / tools/call）
 * 2) 验证 Antigravity 左侧边栏 global + 右侧 aux_pane 元数据
 * 3) 验证本地 Web Bridge（给 DSH / Codex / Claude Code 使用的浏览器版工作台）
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SERVER = path.join(ROOT, 'src', 'server.mjs');
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'douyin-ops-test-'));

async function testMcpStdio() {
  const proc = spawn(process.execPath, [SERVER, `--data_dir=${TMP_DATA}`], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let buf = '';
  const pending = new Map();
  let nextId = 1;

  proc.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      }
    }
  });

  const rpc = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => reject(new Error(`MCP RPC timeout: ${method}`)), 8000);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      if (msg.error) reject(new Error(`${method} error: ${JSON.stringify(msg.error)}`));
      else resolve(msg.result);
    });
    proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });

  try {
    const init = await rpc('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'smoke-test', version: '1.0.0' },
    });
    assert.equal(init.serverInfo.name, 'douyin-ops');
    proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

    const toolsRes = await rpc('tools/list');
    const toolNames = toolsRes.tools.map((t) => t.name);
    assert.ok(toolNames.includes('open_douyin_workbench'), '缺少 open_douyin_workbench');
    assert.ok(toolNames.includes('douyin_parse_external_video'), '缺少 douyin_parse_external_video');
    assert.ok(toolNames.includes('douyin_save_external_breakdown'), '缺少 douyin_save_external_breakdown');
    assert.ok(toolNames.includes('douyin_prepublish_check'), '缺少 douyin_prepublish_check');
    assert.ok(toolNames.includes('douyin_prepare_publish'), '缺少 douyin_prepare_publish');

    const saveExt = await rpc('tools/call', {
      name: 'douyin_save_external_breakdown',
      arguments: {
        awemeId: 'ext_test_99',
        sourceUrl: 'https://www.douyin.com/video/ext_test_99',
        authorName: '测试竞品号',
        title: '3分钟用免费AI自动剪出10条知识科普视频',
        hookBreakdown: '数字效率锚点',
        structureBreakdown: '痛点 -> 演示 -> 清单',
        myAdaptationPlan: '补充本地部署避坑对比',
      },
    });
    const saveExtJson = JSON.parse(saveExt.content[0].text);
    assert.equal(saveExtJson.ok, true);

    const wbTool = toolsRes.tools.find((t) => t.name === 'open_douyin_workbench');
    const eps = wbTool?._meta?.['com.google.antigravity/ui']?.entrypoints || [];
    assert.ok(eps.some((e) => e.type === 'global'), '缺少左侧边栏 global 入口');
    assert.ok(eps.some((e) => e.type === 'aux_pane'), '缺少右侧 aux_pane 入口');

    const resList = await rpc('resources/list');
    const uiRes = resList.resources.find((r) => r.uri === 'ui://douyin-ops/workbench.html');
    assert.ok(uiRes, '缺少 ui://douyin-ops/workbench.html 资源');
    assert.equal(uiRes.mimeType, 'text/html;profile=mcp-app');

    const readRes = await rpc('resources/read', { uri: 'ui://douyin-ops/workbench.html' });
    const html = readRes.contents?.[0]?.text || '';
    assert.ok(html.includes('抖音运营工作台'), '工作台 HTML 内容异常');

    const checkCall = await rpc('tools/call', {
      name: 'douyin_prepublish_check',
      arguments: {
        title: '全网第一免费AI工具，私信领安装包加微信',
        hashtags: '#AI工具 #人工智能',
      },
    });
    const checkJson = JSON.parse(checkCall.content[0].text);
    assert.equal(checkJson.passed, false, '应拦截高危限流词');
    assert.ok(checkJson.issues.length >= 2, '应检出多条违禁词');

    console.log(`[PASS] MCP stdio 协议测试通过（工具 ${toolNames.length} 个｜MCP App 资源 ${(Buffer.byteLength(html) / 1024).toFixed(1)} KB｜global+aux_pane 入口就绪）`);
  } finally {
    await new Promise((resolve) => {
      proc.once('exit', resolve);
      proc.kill();
    });
  }
}

async function testWebBridge() {
  const port = 18929;
  const proc = spawn(process.execPath, [SERVER, '--web-only', `--port=${port}`, `--data_dir=${TMP_DATA}`], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ANTIGRAVITY_LS_ADDRESS: '' },
  });

  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Web Bridge 启动超时')), 6000);
    proc.stdout.on('data', (d) => {
      if (d.toString('utf8').includes('18929')) {
        clearTimeout(t);
        resolve();
      }
    });
  });

  try {
    const h = await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.json());
    assert.equal(h.ok, true);

    const html = await fetch(`http://127.0.0.1:${port}/`).then((r) => r.text());
    assert.ok(html.includes('抖音运营工作台'));

    const stateRes = await fetch(`http://127.0.0.1:${port}/api/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'get_state' }),
    }).then((r) => r.json());
    assert.equal(stateRes.ok, true);
    assert.equal(stateRes.data.summary.recentCount, 3, '默认应聚焦最近 3 条作品');
    assert.equal(stateRes.data.summary.archivedCount, 2, '应有 2 条早期作品被折叠归档');
    assert.ok(stateRes.data.works[0].official_trend.length >= 3, '自家作品应带抖音官方流量曲线数据');
    assert.ok(stateRes.data.externalBreakdowns.length >= 2, '他人作品拆解库应独立存在且不混入 works');

    // 验证工作台内原地一键复盘（无需复制粘贴）
    const inlineRev = await fetch(`http://127.0.0.1:${port}/api/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'generate_work_review', params: { aweme_id: 'demo_w2' } }),
    }).then((r) => r.json());
    assert.equal(inlineRev.ok, true);
    assert.ok(inlineRev.data.review.id > 0, '工作台内一键复盘应成功写库返回');

    // 验证工作台内原地深度拆解他人作品
    const extId = stateRes.data.externalBreakdowns[0].id;
    const inlineExt = await fetch(`http://127.0.0.1:${port}/api/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'generate_external_breakdown', params: { id: extId } }),
    }).then((r) => r.json());
    assert.equal(inlineExt.ok, true);
    assert.ok(inlineExt.data.item.my_adaptation_plan.length > 10, '工作台内原地拆解应返回借力方案');

    // 验证半自动发稿高危违禁词安全拦截闸门 + 本地视频库扫描
    assert.ok(Array.isArray(stateRes.data.localVideos), '应返回本地视频列表数组');
    const blockedPub = await fetch(`http://127.0.0.1:${port}/api/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'prepare_publish',
        params: {
          video_path: 'F:\\nonexistent.mp4',
          title: '全网第一暴富AI神器加微信领',
          hashtags: '#AI工具',
        },
      }),
    }).then((r) => r.json());
    assert.equal(blockedPub.ok, true);
    assert.equal(blockedPub.data.result.blockedByPrecheck, true, '命中高危词时必须被发前体检闸门拦截');

    console.log(`[PASS] 本地 Web Bridge 测试通过（近3条聚焦 + 隐藏早期${stateRes.data.summary.archivedCount}条｜本地视频 ${stateRes.data.localVideos.length} 个｜发前高危拦截正常）`);
  } finally {
    await new Promise((resolve) => {
      proc.once('exit', resolve);
      proc.kill();
    });
  }
}

try {
  await testMcpStdio();
  await testWebBridge();
} finally {
  try {
    fs.rmSync(TMP_DATA, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  } catch {
    // 忽略 Windows 临时锁
  }
}
