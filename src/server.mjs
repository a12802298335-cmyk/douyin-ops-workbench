#!/usr/bin/env node
/**
 * 抖音运营插件统一入口：
 * 1) 标准 MCP Server（stdio）+ MCP App（Antigravity 左侧边栏 global + 右侧 aux_pane）
 * 2) 轻量本地 Web 工作台桥接（供 Claude Code / Codex / DSH / Cursor 浏览器直连同一套工作台）
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { DouyinOpsDB } from './db.mjs';
import { DouyinBrowserDriver } from './cdp.mjs';
import { analyzeExternalVideo, buildSmartReplyDraft, diagnoseWork, runPrepublishCheck } from './analyzer.mjs';
import { generateExternalBreakdownInPlace, generateWorkReviewInPlace } from './in_app_review.mjs';
import { extractExternalTranscript, fetchDouyinSubtitleText } from './transcribe.mjs';
import { runMultimodalMediaQa } from './media_qa.mjs';
import { autofillTopicForm, generateScriptAndExport } from './script_export.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

function parseArg(name, fallback) {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
}

const DATA_DIR = parseArg('data_dir', process.env.DOUYIN_OPS_DATA_DIR || path.join(PROJECT_ROOT, 'data'));
const VIDEO_SCAN_ROOT = process.env.DOUYIN_VIDEO_DIR || path.join(PROJECT_ROOT, 'videos');
const WEB_PORT = Number(parseArg('port', process.env.DOUYIN_OPS_PORT || '18920'));

function scanLocalVideos(maxItems = 25) {
  const results = [];
  const roots = [VIDEO_SCAN_ROOT, DATA_DIR].filter((d) => d && fs.existsSync(d));
  const skipDirs = new Set(['node_modules', '.venv', '.git', 'browser-profile', 'cache', 'tmp']);

  function walk(dir, depth) {
    if (depth > 3 || results.length > 120) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (!skipDirs.has(ent.name)) walk(full, depth + 1);
      } else if (/\.(mp4|mov|m4v|mkv)$/i.test(ent.name)) {
        try {
          const st = fs.statSync(full);
          if (st.size >= 10240) {
            results.push({
              name: ent.name,
              path: full,
              sizeMB: Number((st.size / (1024 * 1024)).toFixed(1)),
              mtimeMs: st.mtimeMs,
              folder: path.basename(path.dirname(full)),
            });
          }
        } catch {}
      }
    }
  }

  for (const r of roots) walk(r, 0);
  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return results.slice(0, maxItems);
}
const WEB_ONLY = process.argv.includes('--web-only');
const WORKBENCH_HTML_PATH = process.env.DOUYIN_APP_HTML || path.join(PROJECT_ROOT, 'dist', 'workbench.html');
const APP_URI = 'ui://douyin-ops/workbench.html';

const db = new DouyinOpsDB(DATA_DIR);
db.seedDemoDataIfEmpty();
const driver = new DouyinBrowserDriver(DATA_DIR);

let webServer = null;
let webServerUrl = '';

function buildEnrichedState() {
  const raw = db.getDashboardState();
  const auth = driver.getAuthMeta();
  const worksWithDiag = raw.works.map((w) => ({
    ...w,
    diagnosis: diagnoseWork(w),
  }));

  // 核心 KPI 默认聚焦最近 3 条自家作品（同时保留全量统计供参考）
  const recentThree = worksWithDiag.slice(0, 3);
  const recentPlays = recentThree.reduce((s, w) => s + Number(w.play_count || 0), 0);
  const recentCollects = recentThree.reduce((s, w) => s + Number(w.collect_count || 0), 0);
  const recentFollowers = recentThree.reduce((s, w) => s + Number(w.new_followers || 0), 0);
  const recentAvgFinish = recentThree.length
    ? Number((recentThree.reduce((s, w) => s + Number(w.finish_rate || 0), 0) / recentThree.length).toFixed(1))
    : 0;

  return {
    ...raw,
    auth,
    localVideos: scanLocalVideos(25),
    niche: 'AI工具 / AI科普 / AI资讯',
    summary: {
      recentCount: recentThree.length,
      totalWorkCount: worksWithDiag.length,
      archivedCount: Math.max(0, worksWithDiag.length - 3),
      recentPlays,
      recentCollects,
      recentFollowers,
      recentAvgFinish,
      externalBreakdownCount: raw.externalBreakdowns.length,
      leadComments: raw.comments.filter((c) => c.bucket === 'lead').length,
      questionComments: raw.comments.filter((c) => c.bucket === 'question').length,
    },
    works: worksWithDiag,
  };
}

function readWorkbenchHtml() {
  if (fs.existsSync(WORKBENCH_HTML_PATH)) {
    return fs.readFileSync(WORKBENCH_HTML_PATH, 'utf8');
  }
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>抖音运营工作台</title></head><body style="font-family:system-ui;padding:24px;"><h2>工作台前端尚未构建</h2><p>请在项目目录运行 <code>npm run build:web</code> 后刷新。</p></body></html>`;
}

async function dispatchAppAction(action, params = {}) {
  switch (action) {
    case 'get_state':
      return buildEnrichedState();

    case 'auth_status':
      return { auth: await driver.checkAuthStatus(), state: buildEnrichedState() };

    case 'open_login': {
      const res = await driver.openLoginWindow(Number(params.timeoutMs || 180000));
      return { result: res, state: buildEnrichedState() };
    }

    case 'sync_works': {
      const res = await driver.syncMyWorks(Number(params.maxCount || 15));
      if (res.ok && res.works.length > 0) {
        db.upsertWorks(res.works);
      }
      return { result: res, state: buildEnrichedState() };
    }

    case 'sync_comments': {
      const res = await driver.syncComments(Number(params.maxCount || 50));
      if (res.ok && res.comments.length > 0) {
        db.upsertComments(res.comments);
      }
      return { result: res, state: buildEnrichedState() };
    }

    case 'parse_external_video': {
      const res = await driver.parseExternalVideo(params.input || params.url || '');
      if (res.ok && res.video) {
        let autoTranscript = '';
        let autoTranscriptSource = '';
        if (res.video.subtitle_url) {
          const sub = await fetchDouyinSubtitleText(res.video.subtitle_url);
          if (sub.length >= 15) {
            autoTranscript = sub;
            autoTranscriptSource = '抖音官方字幕轨';
          }
        }
        const analyzed = analyzeExternalVideo(res.video);
        const saved = db.upsertExternalBreakdown({
          ...res.video,
          transcript: autoTranscript,
          transcript_source: autoTranscriptSource,
          category: params.category || 'AI工具',
          ...analyzed,
        });
        return { result: res, item: saved, state: buildEnrichedState() };
      }
      return { result: res, state: buildEnrichedState() };
    }

    case 'extract_external_transcript': {
      const out = await extractExternalTranscript(
        db,
        driver,
        Number(params.id),
        DATA_DIR,
        String(params.local_video_path || '')
      );
      return { result: out, item: out.item, state: buildEnrichedState() };
    }

    case 'bind_work_video': {
      const updated = db.updateWorkMedia(params.aweme_id, { local_video_path: params.video_path || '' });
      return {
        result: {
          ok: Boolean(updated),
          message: updated
            ? (params.video_path ? '已将本地原片绑定到该作品，可直接点击「🔍 多模态视听质检」。' : '已解除本地原片绑定。')
            : '未找到目标作品。',
        },
        state: buildEnrichedState(),
      };
    }

    case 'run_media_qa': {
      const curState = db.getDashboardState();
      const work = params.aweme_id
        ? curState.works.find((w) => String(w.aweme_id) === String(params.aweme_id))
        : null;
      const targetVideoPath = String(params.video_path || work?.local_video_path || '').trim();
      const qaResult = await runMultimodalMediaQa({
        videoPath: targetVideoPath,
        work,
        dataDir: DATA_DIR,
      });
      if (work) {
        db.updateWorkMedia(work.aweme_id, {
          local_video_path: targetVideoPath,
          media_qa: qaResult,
        });
      }
      return { result: qaResult, state: buildEnrichedState() };
    }

    case 'save_external_breakdown': {
      const analyzed = analyzeExternalVideo(params);
      const saved = db.upsertExternalBreakdown({
        ...params,
        ...analyzed,
        hook_breakdown: params.hook_breakdown || analyzed.hook_breakdown,
        structure_breakdown: params.structure_breakdown || analyzed.structure_breakdown,
        my_adaptation_plan: params.my_adaptation_plan || analyzed.my_adaptation_plan,
      });
      return { ok: true, item: saved, state: buildEnrichedState() };
    }

    case 'delete_external_breakdown': {
      db.deleteExternalBreakdown(params.id);
      return { ok: true, state: buildEnrichedState() };
    }

    case 'external_to_topic': {
      const created = db.upsertTopic({
        title: `【像素级借力】${String(params.title || '').slice(0, 38)}`,
        category: params.category || 'AI工具',
        source: '他人爆款拆解',
        hook_draft: params.hook_breakdown || '',
        script_outline: params.my_adaptation_plan || '',
        hashtags: params.hashtags || '#AI工具 #AI科普 #人工智能',
        status: 'idea',
      });
      return { ok: true, topic: created, state: buildEnrichedState() };
    }

    case 'toggle_demo_data': {
      if (params.mode === 'clear') {
        db.clearDemoData();
      } else {
        db.seedDemoData();
      }
      return { ok: true, state: buildEnrichedState() };
    }

    case 'update_comment_bucket': {
      db.updateCommentBucket(params.comment_id, params.bucket, params.reply_draft);
      return { ok: true, state: buildEnrichedState() };
    }

    case 'save_comment_draft': {
      db.markCommentAction(params.comment_id, { reply_draft: params.reply_draft || '' });
      return { result: { ok: true, message: '回复草稿已保存，核对无误后可点击「📤 审核后发送」。' }, state: buildEnrichedState() };
    }

    case 'generate_comment_draft': {
      const curState = db.getDashboardState();
      const c = curState.comments.find((x) => String(x.comment_id) === String(params.comment_id));
      if (!c) return { result: { ok: false, message: '未找到该条评论。' }, state: buildEnrichedState() };
      const draft = buildSmartReplyDraft(c);
      db.markCommentAction(c.comment_id, { reply_draft: draft });
      return { result: { ok: true, draft, message: '已按 AI 赛道 4 桶策略生成回复草稿，请审核后发送。' }, state: buildEnrichedState() };
    }

    case 'send_comment_reply': {
      const curState = db.getDashboardState();
      const c = curState.comments.find((x) => String(x.comment_id) === String(params.comment_id));
      if (!c) return { result: { ok: false, message: '未找到该条评论。' }, state: buildEnrichedState() };
      const replyText = String(params.reply_text ?? c.reply_draft ?? '').trim();
      db.markCommentAction(c.comment_id, { reply_draft: replyText });
      if (c.is_demo) {
        db.markCommentAction(c.comment_id, { replied: true });
        return { result: { ok: true, demo: true, message: '示例评论已模拟标记为「已回复」（真实评论将自动通过抖音创作者中心提交）。' }, state: buildEnrichedState() };
      }
      const res = await driver.replyOrPinComment({
        commentId: c.comment_id,
        awemeId: c.aweme_id,
        authorName: c.author_name,
        content: c.content,
        replyText,
        action: 'reply',
        dryRun: Boolean(params.dry_run),
      });
      if (res.ok && !params.dry_run) {
        db.markCommentAction(c.comment_id, { reply_draft: replyText, replied: true });
      }
      return { result: res, state: buildEnrichedState() };
    }

    case 'pin_comment': {
      const curState = db.getDashboardState();
      const c = curState.comments.find((x) => String(x.comment_id) === String(params.comment_id));
      if (!c) return { result: { ok: false, message: '未找到该条评论。' }, state: buildEnrichedState() };
      if (c.is_demo) {
        db.markCommentAction(c.comment_id, { pinned: true });
        return { result: { ok: true, demo: true, message: '示例评论已模拟标记为「已置顶」（真实评论将通过抖音创作者中心执行置顶）。' }, state: buildEnrichedState() };
      }
      const res = await driver.replyOrPinComment({
        commentId: c.comment_id,
        awemeId: c.aweme_id,
        authorName: c.author_name,
        content: c.content,
        action: 'pin',
        dryRun: Boolean(params.dry_run),
      });
      if (res.ok && !params.dry_run) {
        db.markCommentAction(c.comment_id, { pinned: true });
      }
      return { result: res, state: buildEnrichedState() };
    }

    case 'comment_to_topic': {
      const created = db.upsertTopic({
        title: `【回应粉丝】${String(params.content || '').slice(0, 42)}`,
        category: params.category || 'AI工具',
        source: '评论区矿山',
        hook_draft: `评论区好多人问“${String(params.content || '').slice(0, 28)}”，今天直接实测给答案！`,
        script_outline: '0-3s 贴粉丝原评论截图 -> 3-30s 直接实测演示 -> 30-50s 给结论与避坑点',
        hashtags: '#AI工具 #AI科普 #人工智能',
        status: 'idea',
      });
      return { ok: true, topic: created, state: buildEnrichedState() };
    }

    case 'add_benchmark': {
      const row = db.addBenchmark(params);
      return { ok: true, benchmark: row, state: buildEnrichedState() };
    }

    case 'delete_benchmark': {
      db.deleteBenchmark(params.id);
      return { ok: true, state: buildEnrichedState() };
    }

    case 'scan_benchmark': {
      const res = await driver.scanBenchmarkAccount(params.profile_url, Number(params.maxVideos || 15));
      if (res.ok && res.videos.length > 0 && params.benchmark_id) {
        db.saveBenchmarkScan(params.benchmark_id, res);
      }
      return { result: res, state: buildEnrichedState() };
    }

    case 'save_review': {
      const saved = db.saveReview(params);
      return { ok: true, review: saved, state: buildEnrichedState() };
    }

    case 'delete_review': {
      db.deleteReview(params.id);
      return { ok: true, state: buildEnrichedState() };
    }

    case 'generate_work_review': {
      const out = await generateWorkReviewInPlace(db, params.aweme_id);
      return {
        ok: true,
        review: out.saved,
        result: { message: `已在工作台内完成深度复盘（引擎：${out.engine}）` },
        state: buildEnrichedState(),
      };
    }

    case 'generate_external_breakdown': {
      const out = await generateExternalBreakdownInPlace(db, params.id);
      return {
        ok: true,
        item: out.item,
        result: { message: `已在工作台内完成他人作品深度拆解（引擎：${out.engine}）` },
        state: buildEnrichedState(),
      };
    }

    case 'review_to_topic': {
      const created = db.upsertTopic({
        title: `【复盘迭代】${String(params.work_title || '').slice(0, 36)}（升级版）`,
        category: params.category || 'AI工具',
        source: '自家作品复盘',
        hook_draft: params.hook_analysis || '',
        script_outline: params.action_items || '',
        hashtags: '#AI工具 #AI科普 #人工智能',
        status: 'idea',
      });
      return { ok: true, topic: created, state: buildEnrichedState() };
    }

    case 'upsert_topic': {
      const check = runPrepublishCheck({
        title: params.title,
        hook: params.hook_draft,
        script: params.script_outline,
        hashtags: params.hashtags,
      });
      const saved = db.upsertTopic({
        ...params,
        precheck_score: check.score,
        precheck_notes: check.summary,
      });
      return { ok: true, topic: saved, precheck: check, state: buildEnrichedState() };
    }

    case 'delete_topic': {
      db.deleteTopic(params.id);
      return { ok: true, state: buildEnrichedState() };
    }

    case 'generate_topic_script': {
      const curState = db.getDashboardState();
      let topic = params.id
        ? curState.topics.find((t) => Number(t.id) === Number(params.id))
        : null;
      const hasCustomOverride = Boolean(params.title || params.category || params.hook_draft || params.script_outline || params.hashtags);
      const targetTopic = {
        title: String(params.title || topic?.title || 'AI工具实测选题').trim(),
        category: String(params.category || topic?.category || 'AI工具').trim(),
        target_duration_sec: Number(params.target_duration_sec || 60),
        hook_draft: String(params.hook_draft ?? topic?.hook_draft ?? '').trim(),
        script_outline: String(params.script_outline ?? topic?.script_outline ?? '').trim(),
        hashtags: String(params.hashtags || topic?.hashtags || '#AI工具 #AI科普 #人工智能').trim(),
      };
      if (topic && hasCustomOverride) {
        db.upsertTopic({
          ...topic,
          ...targetTopic,
          id: topic.id,
          video_path: params.video_path ?? topic.video_path ?? '',
          schedule_time: params.schedule_time ?? topic.schedule_time ?? '',
          source: params.source || topic.source || '工作台修改',
        });
      } else if (!topic && params.save_if_new) {
        const check = runPrepublishCheck({
          title: targetTopic.title,
          hook: targetTopic.hook_draft,
          script: targetTopic.script_outline,
          hashtags: targetTopic.hashtags,
        });
        const created = db.upsertTopic({
          ...targetTopic,
          status: 'scripting',
          source: params.source || '工作台新建',
          video_path: params.video_path || '',
          schedule_time: params.schedule_time || '',
          precheck_score: check.score,
          precheck_notes: check.summary,
        });
        topic = { id: created.id, ...targetTopic };
      }
      const outDirRoot = String(params.video_root_dir || VIDEO_SCAN_ROOT);
      const exported = await generateScriptAndExport(targetTopic, outDirRoot);
      if (topic?.id) {
        db.updateTopicScriptExport(topic.id, {
          hook_draft: exported.hook_draft,
          script_outline: exported.script_outline,
          export_dir: exported.exportDir,
          status: 'scripting',
        });
      }
      return {
        result: { ...exported, topicId: topic?.id || null },
        state: buildEnrichedState(),
      };
    }

    case 'autofill_topic_form': {
      const filled = await autofillTopicForm({
        videoPath: String(params.video_path || '').trim(),
        idea: String(params.idea || '').trim(),
        category: String(params.category || 'AI工具'),
        dataDir: DATA_DIR,
      });
      const precheck = runPrepublishCheck({
        title: filled.form.title,
        hook: filled.form.hook_draft,
        script: filled.form.script_outline,
        hashtags: filled.form.hashtags,
      });
      return {
        result: filled,
        form: filled.form,
        precheck,
        state: buildEnrichedState(),
      };
    }

    case 'run_precheck':
      return { precheck: runPrepublishCheck(params) };

    case 'list_local_videos':
      return { localVideos: scanLocalVideos(25) };

    case 'prepare_publish': {
      const check = runPrepublishCheck({
        title: params.title || '',
        hook: params.description || '',
        hashtags: params.hashtags || '',
      });
      const highRisk = check.issues.filter((i) => i.level === 'high');
      if (highRisk.length > 0 && !params.forceIgnoreRisk) {
        return {
          result: {
            ok: false,
            blockedByPrecheck: true,
            precheck: check,
            message: `发前体检拦截：命中 ${highRisk.length} 项高危违禁词（${highRisk.map((x) => x.message).join('；')}），请修改后再上传！`,
          },
          state: buildEnrichedState(),
        };
      }
      const res = await driver.prepareVideoPublish({
        videoPath: params.video_path || params.videoPath,
        title: params.title || '',
        description: params.description || params.hook_draft || '',
        hashtags: params.hashtags || '',
        scheduleTime: params.schedule_time || params.scheduleTime || '',
        mode: params.mode || 'review',
      });
      if (res.ok && params.topic_id) {
        const statusLabel = res.mode === 'draft'
          ? (res.filled?.draftSaved ? '已存抖音草稿箱' : '已填表待核对')
          : (res.userAction === 'published_or_saved' ? '已人工确认发布' : '已存草稿/待确认');
        const nextStatus = res.userAction === 'published_or_saved' ? 'published' : 'ready';
        db.updateTopicPublishStatus(params.topic_id, statusLabel, nextStatus);
      }
      return { result: res, precheck: check, state: buildEnrichedState() };
    }

    default:
      throw new Error(`未知工作台动作: ${action}`);
  }
}

async function ensureWebBridge() {
  if (webServer) return webServerUrl;

  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      try {
        const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${WEB_PORT}`);
        if (req.method === 'GET' && reqUrl.pathname === '/favicon.ico') {
          res.writeHead(204);
          res.end();
          return;
        }
        if (req.method === 'GET' && (reqUrl.pathname === '/' || reqUrl.pathname === '/workbench.html')) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(readWorkbenchHtml());
          return;
        }
        if (req.method === 'POST' && reqUrl.pathname === '/api/rpc') {
          const chunks = [];
          for await (const ch of req) chunks.push(ch);
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
          const data = await dispatchAppAction(body.action, body.params || {});
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: true, data }));
          return;
        }
        if (req.method === 'GET' && reqUrl.pathname === '/health') {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: true, dbPath: db.dbPath }));
          return;
        }
        res.writeHead(404);
        res.end('Not Found');
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: err?.message || String(err) }));
      }
    });

    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        webServerUrl = `http://127.0.0.1:${WEB_PORT}`;
        resolve(webServerUrl);
      } else {
        reject(err);
      }
    });

    server.listen(WEB_PORT, '127.0.0.1', () => {
      webServer = server;
      webServerUrl = `http://127.0.0.1:${WEB_PORT}`;
      resolve(webServerUrl);
    });
  });
}

if (WEB_ONLY) {
  const url = await ensureWebBridge();
  console.log(`[douyin-ops] 本地运营工作台已启动: ${url}`);
  console.log(`[douyin-ops] SQLite 数据目录: ${DATA_DIR}`);
} else {
  const server = new McpServer({
    name: 'douyin-ops',
    version: '1.1.0',
  });

  server.resource(
    'douyin-workbench',
    APP_URI,
    {
      mimeType: 'text/html;profile=mcp-app',
      description: '抖音 AI 工具/科普/资讯赛道全链路运营工作台（我的作品官方曲线 vs 他人作品拆解完全隔离）',
      _meta: {
        ui: { prefersBorder: false },
      },
    },
    async () => ({
      contents: [
        {
          uri: APP_URI,
          mimeType: 'text/html;profile=mcp-app',
          text: readWorkbenchHtml(),
        },
      ],
    })
  );

  server.registerTool(
    'open_douyin_workbench',
    {
      title: '抖音运营工作台',
      description: '打开抖音运营工作台（默认聚焦最近3条自家作品与官方流量曲线，独立分区拆解他人视频与对标爆款）。',
      inputSchema: {
        tab: z.enum(['my_works', 'my_reviews', 'external', 'comments', 'topics']).optional().describe('初始打开的标签页'),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'global', title: '抖音运营工作台' },
            { type: 'aux_pane', title: '抖音运营工作台' },
          ],
        },
      },
    },
    async ({ tab }) => {
      const state = buildEnrichedState();
      return {
        content: [
          {
            type: 'text',
            text: `抖音运营工作台已就绪（近期聚焦作品 ${state.summary.recentCount} 条，已折叠历史 ${state.summary.archivedCount} 条｜他人作品拆解 ${state.summary.externalBreakdownCount} 条）。`,
          },
        ],
        structuredContent: {
          initialTab: tab || 'my_works',
          state,
        },
      };
    }
  );

  server.registerTool(
    'app_dispatch',
    {
      title: '工作台内部数据接口',
      description: '仅供抖音运营工作台前端调用的本地 SQLite 与同步接口。',
      inputSchema: {
        action: z.string(),
        params: z.record(z.any()).optional(),
      },
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async ({ action, params }) => {
      const data = await dispatchAppAction(action, params || {});
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true }) }],
        structuredContent: data,
      };
    }
  );

  server.registerTool(
    'douyin_get_overview',
    {
      title: '获取抖音运营总览（自家作品与他人拆解分离）',
      description: '读取本地 SQLite 中的自家作品（含抖音官方流量曲线）、他人单品拆解库、评论分流与选题池。',
      inputSchema: {},
    },
    async () => {
      const state = buildEnrichedState();
      return {
        content: [{ type: 'text', text: JSON.stringify(state, null, 2) }],
      };
    }
  );

  server.registerTool(
    'douyin_parse_external_video',
    {
      title: '粘贴他人抖音作品链接并拆解复盘',
      description: '支持粘贴抖音分享口令、短链（v.douyin.com）或视频链接，提取他人作品标题/互动比/高赞热评，并存入独立的「他人作品拆解库」（与自家作品严格分开）。',
      inputSchema: {
        input: z.string().describe('抖音分享口令文本或视频链接 URL'),
        category: z.enum(['AI工具', 'AI科普', 'AI资讯']).optional(),
      },
    },
    async ({ input, category }) => {
      const res = await dispatchAppAction('parse_external_video', { input, category });
      return { content: [{ type: 'text', text: JSON.stringify({ result: res.result, item: res.item }, null, 2) }] };
    }
  );

  server.registerTool(
    'douyin_save_external_breakdown',
    {
      title: '保存/更新他人作品深度拆解笔记',
      description: '将 AI 对他人爆款作品的黄金前3秒拆解、叙事结构分析和我方像素级借力方案写入「他人作品拆解库」。',
      inputSchema: {
        awemeId: z.string().optional(),
        sourceUrl: z.string().optional(),
        authorName: z.string().optional(),
        title: z.string(),
        hookBreakdown: z.string().describe('黄金前3秒钩子拆解'),
        structureBreakdown: z.string().describe('全片叙事节奏与痛点结构拆解'),
        myAdaptationPlan: z.string().describe('我方账号差异化仿写/评论区痛点截流方案'),
      },
    },
    async (args) => {
      const res = await dispatchAppAction('save_external_breakdown', {
        aweme_id: args.awemeId,
        source_url: args.sourceUrl || '',
        author_name: args.authorName || '',
        title: args.title,
        hook_breakdown: args.hookBreakdown,
        structure_breakdown: args.structureBreakdown,
        my_adaptation_plan: args.myAdaptationPlan,
      });
      return { content: [{ type: 'text', text: JSON.stringify({ ok: true, item: res.item }, null, 2) }] };
    }
  );

  server.registerTool(
    'douyin_extract_external_transcript',
    {
      title: '提取他人爆款视频口播逐字稿',
      description: '为已抓取的他人作品提取带时间轴的中文口播逐字稿：优先零成本拉取抖音官方字幕轨，无字幕时自动下载无水印流并用本机 FFmpeg 抽音频 + 多模态音频听写落库。',
      inputSchema: {
        id: z.number().describe('外部拆解记录 ID（external_breakdowns.id）'),
        localVideoPath: z.string().optional().describe('可选本地 .mp4/.mov 视频路径（用于直链失效时离线抽取口播稿）'),
      },
    },
    async ({ id, localVideoPath }) => {
      const out = await dispatchAppAction('extract_external_transcript', {
        id,
        local_video_path: localVideoPath || '',
      });
      return { content: [{ type: 'text', text: JSON.stringify(out.result, null, 2) }] };
    }
  );

  server.registerTool(
    'douyin_auth_status',
    {
      title: '检查抖音创作者登录态',
      description: '检查独立浏览器 Profile 中的抖音创作者中心登录态是否有效。',
      inputSchema: {
        liveCheck: z.boolean().optional(),
      },
    },
    async ({ liveCheck }) => {
      const res = liveCheck ? await driver.checkAuthStatus() : driver.getAuthMeta();
      return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
    }
  );

  server.registerTool(
    'douyin_open_login',
    {
      title: '打开抖音扫码登录窗口',
      description: '拉起独立 Chrome/Edge 窗口打开抖音创作者中心供人工扫码登录，成功后持久化会话。',
      inputSchema: {
        timeoutSec: z.number().optional(),
      },
    },
    async ({ timeoutSec }) => {
      const res = await driver.openLoginWindow((timeoutSec || 180) * 1000);
      return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
    }
  );

  server.registerTool(
    'douyin_sync_works',
    {
      title: '同步自家作品与抖音官方流量曲线',
      description: '复用登录态从创作者中心同步自家作品指标，并为近期作品直接拉取抖音后台自带的官方分时流量趋势曲线与流量来源占比。',
      inputSchema: {
        maxCount: z.number().optional(),
      },
    },
    async ({ maxCount }) => {
      const res = await driver.syncMyWorks(maxCount || 15);
      if (res.ok && res.works.length > 0) db.upsertWorks(res.works);
      return { content: [{ type: 'text', text: JSON.stringify({ ...res, savedCount: res.works.length }, null, 2) }] };
    }
  );

  server.registerTool(
    'douyin_sync_comments',
    {
      title: '同步自家评论并自动分流',
      description: '拉取创作者中心近期评论，自动按 AI 赛道规则分流为高意向询单/高频提问/争议神评/普通评论。',
      inputSchema: {
        maxCount: z.number().optional(),
      },
    },
    async ({ maxCount }) => {
      const res = await driver.syncComments(maxCount || 50);
      if (res.ok && res.comments.length > 0) db.upsertComments(res.comments);
      return { content: [{ type: 'text', text: JSON.stringify({ ...res, savedCount: res.comments.length }, null, 2) }] };
    }
  );

  server.registerTool(
    'douyin_scan_benchmark',
    {
      title: '低频巡检单个对标账号',
      description: '低频打开指定对标账号公开主页，采集近期作品并自动计算相对中位数的爆款倍数（>=3x 标红）。',
      inputSchema: {
        profileUrl: z.string(),
        nickname: z.string().optional(),
        nicheTag: z.string().optional(),
      },
    },
    async ({ profileUrl, nickname, nicheTag }) => {
      const bench = db.addBenchmark({
        nickname: nickname || '待识别对标号',
        profile_url: profileUrl,
        niche_tag: nicheTag || 'AI工具',
      });
      const res = await driver.scanBenchmarkAccount(profileUrl, 15);
      let stats = null;
      if (res.ok && res.videos.length > 0) {
        stats = db.saveBenchmarkScan(bench.id, res);
      }
      return { content: [{ type: 'text', text: JSON.stringify({ benchmarkId: bench.id, ...res, stats }, null, 2) }] };
    }
  );

  server.registerTool(
    'douyin_save_review',
    {
      title: '保存自家视频复盘报告到工作台',
      description: '将 AI 对自家作品的数据诊断、多模态看片观察和行动建议写入「我的复盘台」。',
      inputSchema: {
        awemeId: z.string().optional(),
        workTitle: z.string(),
        diagnosisSummary: z.string(),
        hookAnalysis: z.string().optional(),
        multimodalNotes: z.string().optional(),
        actionItems: z.string().optional(),
        score: z.number().optional(),
      },
    },
    async (args) => {
      const saved = db.saveReview({
        aweme_id: args.awemeId || '',
        work_title: args.workTitle,
        diagnosis_summary: args.diagnosisSummary,
        hook_analysis: args.hookAnalysis || '',
        multimodal_notes: args.multimodalNotes || '',
        action_items: args.actionItems || '',
        score: args.score || 80,
      });
      return { content: [{ type: 'text', text: JSON.stringify({ ok: true, ...saved }) }] };
    }
  );

  server.registerTool(
    'douyin_manage_topic',
    {
      title: '写入或更新选题与脚本草稿',
      description: '往工作台选题池新增/更新选题、前3秒钩子与分镜大纲，并自动执行 AI 赛道违禁词与钩子体检。',
      inputSchema: {
        id: z.number().optional(),
        title: z.string(),
        category: z.enum(['AI工具', 'AI科普', 'AI资讯']).optional(),
        source: z.string().optional(),
        hookDraft: z.string().optional(),
        scriptOutline: z.string().optional(),
        hashtags: z.string().optional(),
        status: z.enum(['idea', 'scripting', 'ready', 'published']).optional(),
      },
    },
    async (args) => {
      const res = await dispatchAppAction('upsert_topic', {
        id: args.id,
        title: args.title,
        category: args.category || 'AI工具',
        source: args.source || 'AI策略建议',
        hook_draft: args.hookDraft || '',
        script_outline: args.scriptOutline || '',
        hashtags: args.hashtags || '#AI工具 #人工智能',
        status: args.status || 'idea',
      });
      return { content: [{ type: 'text', text: JSON.stringify({ ok: true, topic: res.topic, precheck: res.precheck }, null, 2) }] };
    }
  );

  server.registerTool(
    'douyin_prepublish_check',
    {
      title: 'AI 赛道发前违禁词与钩子体检',
      description: '发布前检查标题、前3秒钩子、脚本和话题标签是否命中抖音 AI 赛道限流/违禁词。',
      inputSchema: {
        title: z.string(),
        hook: z.string().optional(),
        script: z.string().optional(),
        hashtags: z.string().optional(),
      },
    },
    async (args) => {
      const res = runPrepublishCheck(args);
      return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
    }
  );

  server.registerTool(
    'douyin_prepare_publish',
    {
      title: '半自动上传视频至抖音草稿箱或确认发布页',
      description: '先过 AI 赛道发前违禁词体检，再自动上传本地视频文件并填好标题/简介/#话题/定时时间。默认停在人工确认页（mode="review"）或自动点击暂存离开存草稿箱（mode="draft"），绝不跳过人工确认盲发。',
      inputSchema: {
        videoPath: z.string().describe('本地 .mp4/.mov 视频文件绝对路径'),
        title: z.string().describe('作品标题（最多30字）'),
        description: z.string().optional().describe('作品简介或前3秒钩子文案'),
        hashtags: z.string().optional().describe('话题标签，如 "#AI工具 #人工智能"'),
        scheduleTime: z.string().optional().describe('可选定时发布时间，格式 YYYY-MM-DD HH:mm'),
        mode: z.enum(['review', 'draft']).optional().describe('review=填表后留给人工确认发布（默认）；draft=自动存草稿箱'),
        topicId: z.number().optional().describe('可选关联的选题 ID，完成后自动回写状态'),
      },
    },
    async (args) => {
      const out = await dispatchAppAction('prepare_publish', {
        video_path: args.videoPath,
        title: args.title,
        description: args.description || '',
        hashtags: args.hashtags || '',
        schedule_time: args.scheduleTime || '',
        mode: args.mode || 'review',
        topic_id: args.topicId,
      });
      return { content: [{ type: 'text', text: JSON.stringify({ result: out.result, precheck: out.precheck }, null, 2) }] };
    }
  );

  server.registerTool(
    'douyin_media_qa',
    {
      title: '本地原片多模态视听质检',
      description: '对本地 .mp4/.mov 视频执行 FFprobe 竖屏/响度硬体检 + FFmpeg 关键帧(含最大流失秒)/音轨抽取 + 原生多模态看片听音质检（核查字幕压边与数字/英文术语发音），并可自动回写到已发布作品。',
      inputSchema: {
        videoPath: z.string().describe('本地 .mp4/.mov 原片绝对路径'),
        awemeId: z.string().optional().describe('可选关联的自家作品 aweme_id，质检结果将自动落库并联动最大流失秒抽帧'),
      },
    },
    async ({ videoPath, awemeId }) => {
      const out = await dispatchAppAction('run_media_qa', {
        video_path: videoPath,
        aweme_id: awemeId || '',
      });
      return { content: [{ type: 'text', text: JSON.stringify(out.result, null, 2) }] };
    }
  );

  server.registerTool(
    'douyin_reply_comment',
    {
      title: '人工审核后单条回复或置顶评论',
      description: '针对单条已同步评论，在人工确认回复文案后通过创作者中心执行回复或置顶（严禁批量刷屏，支持 dryRun 预览确认）。',
      inputSchema: {
        commentId: z.string().describe('评论 ID（comments.comment_id）'),
        action: z.enum(['reply', 'pin']).describe('reply=发送回复；pin=置顶评论'),
        replyText: z.string().optional().describe('action=reply 时的审核后回复正文'),
        dryRun: z.boolean().optional().describe('true=仅定位并填入不点击发送，用于预览确认'),
      },
    },
    async ({ commentId, action, replyText, dryRun }) => {
      const act = action === 'pin' ? 'pin_comment' : 'send_comment_reply';
      const out = await dispatchAppAction(act, {
        comment_id: commentId,
        reply_text: replyText,
        dry_run: Boolean(dryRun),
      });
      return { content: [{ type: 'text', text: JSON.stringify(out.result, null, 2) }] };
    }
  );

  server.registerTool(
    'douyin_generate_script_pack',
    {
      title: '一键生成口播全稿并导出到视频工程目录',
      description: '将选题按指定目标时长（支持 15-600 秒自由选择）一键扩写为抖音 AI 赛道口播全稿与分镜表，并在本地视频目录（默认 videos/，可通过 DOUYIN_VIDEO_DIR 指定）自动创建中文语义化工程文件夹，生成 口播全稿.md、配音纯文本.txt 与 storyboard.json。',
      inputSchema: {
        topicId: z.number().optional().describe('可选选题 ID（topics.id），生成后自动回写大纲与导出路径'),
        title: z.string().optional().describe('未指定 topicId 时传入的选题标题'),
        category: z.string().optional().describe('AI工具 / AI科普 / AI资讯'),
        targetDurationSec: z.number().int().min(15).max(600).optional().describe('目标视频时长（秒，15-600，如 30/60/90/120/180）'),
        hookDraft: z.string().optional().describe('可选前 3 秒钩子草稿'),
        scriptOutline: z.string().optional().describe('可选原始大纲'),
        hashtags: z.string().optional().describe('可选话题标签'),
      },
    },
    async (args) => {
      const out = await dispatchAppAction('generate_topic_script', {
        id: args.topicId,
        title: args.title,
        category: args.category,
        target_duration_sec: args.targetDurationSec,
        hook_draft: args.hookDraft,
        script_outline: args.scriptOutline,
        hashtags: args.hashtags,
      });
      return { content: [{ type: 'text', text: JSON.stringify(out.result, null, 2) }] };
    }
  );

  server.registerTool(
    'douyin_open_web_workbench',
    {
      title: '启动本地浏览器版运营工作台',
      description: '为 Claude Code / Codex / DSH / Cursor 等无原生侧边栏的 Agent 启动本地 Web 工作台并返回访问 URL。',
      inputSchema: {},
    },
    async () => {
      const url = await ensureWebBridge();
      return {
        content: [{ type: 'text', text: `本地抖音运营工作台已启动，请在浏览器打开：${url}` }],
      };
    }
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
}
