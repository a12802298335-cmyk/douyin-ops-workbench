/**
 * 本地 .mp4/.mov 原片多模态视听质检引擎（P1-4）：
 * 1) FFprobe 硬指标体检：分辨率、竖屏9:16合规、帧率、时长、音频采样率、响度(mean/max dB)
 * 2) FFmpeg 关键帧抽图（首秒 + 最大流失秒/第3秒 + 中段 + 结尾）+ 16kHz 单声道音频抽取
 * 3) 多模态看片+听音深度质检：
 *    - 优先 GEMINI_API_KEY 直连 Gemini 2.5 Flash（图文+音频原生多模态）
 *    - 其次 Antigravity 原生后台轻量 flash 会话（免 Key，read_file 看帧+听音，写 JSON 后自动归档）
 *    - 离线兜底：基于 FFprobe 实测硬指标与响度给出专业工程体检报告
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { findFfmpeg } from './transcribe.mjs';
import { analyzeRetentionCurve } from './analyzer.mjs';

const execFileAsync = promisify(execFile);

function findFfprobe() {
  if (process.env.FFPROBE_PATH && fs.existsSync(process.env.FFPROBE_PATH)) {
    return process.env.FFPROBE_PATH;
  }
  const ffmpeg = findFfmpeg();
  if (ffmpeg !== 'ffmpeg') {
    const ext = process.platform === 'win32' ? '.exe' : '';
    const sibling = path.join(path.dirname(ffmpeg), `ffprobe${ext}`);
    if (fs.existsSync(sibling)) return sibling;
  }
  return 'ffprobe';
}

export async function probeVideoTechSpecs(videoPath) {
  const ffprobe = findFfprobe();
  const ffmpeg = findFfmpeg();
  const { stdout } = await execFileAsync(ffprobe, [
    '-v', 'quiet',
    '-print_format', 'json',
    '-show_format',
    '-show_streams',
    videoPath,
  ], { timeout: 20000 });

  const info = JSON.parse(stdout || '{}');
  const vStream = (info.streams || []).find((s) => s.codec_type === 'video') || {};
  const aStream = (info.streams || []).find((s) => s.codec_type === 'audio') || {};
  const width = Number(vStream.width || 0);
  const height = Number(vStream.height || 0);
  const durationSec = Number(Number(info.format?.duration || vStream.duration || 0).toFixed(1));
  const sizeMb = Number((Number(info.format?.size || fs.statSync(videoPath).size) / (1024 * 1024)).toFixed(2));

  let fps = 0;
  if (vStream.r_frame_rate && vStream.r_frame_rate.includes('/')) {
    const [num, den] = vStream.r_frame_rate.split('/').map(Number);
    if (den > 0) fps = Number((num / den).toFixed(1));
  }

  // 检测音频响度（volumedetect 输出在 stderr）
  let meanVolumeDb = null;
  let maxVolumeDb = null;
  if (aStream.codec_type === 'audio') {
    try {
      const { stderr } = await execFileAsync(ffmpeg, [
        '-i', videoPath,
        '-t', '60',
        '-af', 'volumedetect',
        '-f', 'null',
        process.platform === 'win32' ? 'NUL' : '/dev/null',
      ], { timeout: 25000 });
      const meanM = stderr.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
      const maxM = stderr.match(/max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
      if (meanM) meanVolumeDb = Number(meanM[1]);
      if (maxM) maxVolumeDb = Number(maxM[1]);
    } catch {
      // 忽略响度检测异常
    }
  }

  const isVertical = height > width && width > 0;
  const aspectRatio = width > 0 && height > 0 ? Number((height / width).toFixed(2)) : 0;
  const techIssues = [];
  if (!isVertical) {
    techIssues.push(`当前为横屏/方屏（${width}x${height}），抖音竖屏推荐 1080x1920（9:16），横屏易降低信息流首屏占比`);
  } else if (width < 720) {
    techIssues.push(`分辨率偏低（${width}x${height}），建议导出 1080x1920 防平台二次压缩糊字幕`);
  }
  if (fps > 0 && fps < 24) {
    techIssues.push(`帧率偏低（${fps} fps），录屏演示建议 30fps 或 60fps`);
  }
  if (!aStream.codec_type) {
    techIssues.push('未检测到音轨，请检查导出时是否勾选音频');
  } else {
    if (meanVolumeDb !== null && meanVolumeDb < -24) {
      techIssues.push(`平均音量偏小（${meanVolumeDb} dB），抖音人声建议归一化至 -16 dB ~ -13 dB`);
    }
    if (maxVolumeDb !== null && maxVolumeDb >= -0.2) {
      techIssues.push(`峰值音量接近削波爆音（${maxVolumeDb} dB），建议加 -1 dB 限幅器`);
    }
  }

  return {
    width,
    height,
    isVertical,
    aspectRatio,
    fps,
    durationSec,
    sizeMb,
    videoCodec: vStream.codec_name || '',
    audioCodec: aStream.codec_name || '',
    sampleRate: Number(aStream.sample_rate || 0),
    meanVolumeDb,
    maxVolumeDb,
    techIssues,
  };
}

export async function extractKeyframesAndAudio(videoPath, qaDir, durationSec, dropoffSec = null) {
  fs.mkdirSync(qaDir, { recursive: true });
  const ffmpeg = findFfmpeg();
  const safeDur = Math.max(durationSec || 10, 4);

  const secondFrameSec = dropoffSec && dropoffSec >= 1 && dropoffSec < safeDur - 1
    ? dropoffSec
    : Math.min(3, Math.max(1, Math.floor(safeDur * 0.12)));

  const targets = [
    { key: 'hook_1s', label: '第1秒开场帧', sec: Math.min(0.8, safeDur * 0.05) },
    {
      key: 'dropoff_or_3s',
      label: dropoffSec ? `第${secondFrameSec}秒(最大流失拐点)` : `第${secondFrameSec}秒留存帧`,
      sec: secondFrameSec,
    },
    { key: 'mid', label: `中段(${Math.round(safeDur * 0.45)}s)`, sec: Number((safeDur * 0.45).toFixed(1)) },
    { key: 'end', label: `结尾(${Math.round(safeDur * 0.88)}s)`, sec: Number((safeDur * 0.88).toFixed(1)) },
  ];

  const frames = [];
  for (const t of targets) {
    const outJpg = path.join(qaDir, `${t.key}.jpg`);
    await execFileAsync(ffmpeg, [
      '-y',
      '-ss', String(t.sec),
      '-i', videoPath,
      '-vframes', '1',
      '-vf', 'scale=540:-2',
      '-q:v', '4',
      outJpg,
    ], { timeout: 20000 }).catch(() => {});
    if (fs.existsSync(outJpg) && fs.statSync(outJpg).size > 500) {
      frames.push({ ...t, path: outJpg, bytes: fs.statSync(outJpg).size });
    }
  }

  const audioPath = path.join(qaDir, 'sample_audio.mp3');
  await execFileAsync(ffmpeg, [
    '-y',
    '-i', videoPath,
    '-vn',
    '-ac', '1',
    '-ar', '16000',
    '-b:a', '32k',
    '-t', '90',
    audioPath,
  ], { timeout: 25000 }).catch(() => {});

  const hasAudio = fs.existsSync(audioPath) && fs.statSync(audioPath).size > 1024;
  return {
    frames,
    audioPath: hasAudio ? audioPath : '',
    audioBytes: hasAudio ? fs.statSync(audioPath).size : 0,
  };
}

function buildQaPromptText(workTitle, techSpecs, frames, audioPath, dropoffSec) {
  const frameDesc = frames.map((f, idx) => `  ${idx + 1}. ${f.label} (${f.sec}s): ${f.path}`).join('\n');
  return [
    `请对这条抖音 AI 工具/科普/资讯短视频做「多模态视听质检」：`,
    `作品标题：《${workTitle}》`,
    `技术硬指标：${techSpecs.width}x${techSpecs.height} (${techSpecs.isVertical ? '竖屏' : '非竖屏'}) | ${techSpecs.fps}fps | ${techSpecs.durationSec}s | 平均响度 ${techSpecs.meanVolumeDb ?? '未知'} dB | 峰值 ${techSpecs.maxVolumeDb ?? '未知'} dB`,
    dropoffSec ? `抖音后台实测最大单秒流失拐点：第 ${dropoffSec} 秒` : '',
    `关键帧图片：\n${frameDesc}`,
    audioPath ? `音频文件：${audioPath}` : '（无音轨）',
    `要求输出严格 JSON（不含 markdown 代码块），包含以下字段：`,
    `{`,
    `  "visual_score": 85,`,
    `  "audio_score": 85,`,
    `  "overall_score": 85,`,
    `  "hook_visual_check": "前3秒画面视觉冲击力、标题/字幕是否被抖音底部文案区或右侧点赞栏遮挡、字号清晰度评估",`,
    `  "audio_pronunciation_check": "配音清晰度、语速停顿、数字与英文AI术语发音是否准确、BGM是否压人声",`,
    `  "dropoff_frame_diagnosis": "结合关键帧（尤其是最大流失秒画面）诊断中段节奏与信息密度问题",`,
    `  "fix_actions": "1. ...\\n2. ...\\n3. ..."`,
    `}`,
  ].filter(Boolean).join('\n');
}

async function tryGeminiMultimodalQa(promptText, frames, audioPath) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  const model = process.env.DOUYIN_QA_MODEL || 'gemini-2.5-flash';
  const parts = [{ text: promptText }];
  for (const f of frames) {
    parts.push({ inlineData: { mimeType: 'image/jpeg', data: fs.readFileSync(f.path).toString('base64') } });
  }
  if (audioPath && fs.existsSync(audioPath)) {
    parts.push({ inlineData: { mimeType: 'audio/mp3', data: fs.readFileSync(audioPath).toString('base64') } });
  }
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts }],
      generationConfig: { responseMimeType: 'application/json' },
    }),
  });
  if (!res.ok) return null;
  const json = await res.json();
  const raw = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return null;
  return { report: JSON.parse(match[0]), engine: `Gemini原生多模态质检 (${model})` };
}

async function tryAntigravityMultimodalQa(promptText, frames, audioPath, outJsonPath) {
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!addr || !csrf) return null;

  const base = `http://${addr}/product.v1.ConversationService`;
  const headers = {
    'x-antigravity-csrf-token': csrf,
    'Connect-Protocol-Version': '1',
    'Content-Type': 'application/json',
  };
  let convId = '';

  try {
    if (fs.existsSync(outJsonPath)) fs.unlinkSync(outJsonPath);
    const fullPrompt = [
      '不要寒暄，立即按以下 3 步完成多模态视听质检并结束：',
      `1. 并行调用 read_file 查看以下所有关键帧图片并试听音频文件：\n${frames.map((f) => `- ${f.path}`).join('\n')}${audioPath ? `\n- ${audioPath}` : ''}`,
      `2. 结合画面与音频实际听感（重点核查字幕安全区压边、数字与英文术语发音），生成严格 JSON 报告。`,
      `3. 调用 write_file（Overwrite=true）将纯 JSON 写入：${outJsonPath}`,
      '\n质检要求与 JSON 结构：\n' + promptText,
    ].join('\n');

    const body = {
      title: '抖音原片多模态视听质检(自动)',
      model: 'flash',
      tags: ['douyin-ops-qa'],
      prompt: [{ text: fullPrompt }],
    };
    if (process.env.ANTIGRAVITY_PROJECT_ID) {
      body.projectId = process.env.ANTIGRAVITY_PROJECT_ID;
    }

    const createRes = await fetch(`${base}/CreateConversation`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    if (!createRes.ok) return null;
    const created = await createRes.json();
    convId = created?.conversation?.id || created?.conversationId || created?.id || '';
    if (!convId) return null;

    const deadline = Date.now() + 65000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1500));
      if (fs.existsSync(outJsonPath)) {
        const raw = fs.readFileSync(outJsonPath, 'utf8').trim();
        const m = raw.match(/\{[\s\S]*\}/);
        if (m) {
          const parsed = JSON.parse(m[0]);
          if (parsed.hook_visual_check || parsed.audio_pronunciation_check) {
            return { report: parsed, engine: 'Antigravity原生多模态看片+听音 (Flash)' };
          }
        }
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    if (convId) {
      fetch(`${base}/UpdateConversation`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ conversationId: convId, annotations: { archived: true } }),
      }).catch(() => {});
    }
  }
}

function buildLocalFallbackQa(techSpecs, dropoffSec) {
  let visualScore = techSpecs.isVertical ? 84 : 68;
  if (techSpecs.width < 720) visualScore -= 12;
  let audioScore = techSpecs.audioCodec ? 82 : 40;
  if (techSpecs.meanVolumeDb !== null && techSpecs.meanVolumeDb < -24) audioScore -= 12;
  if (techSpecs.maxVolumeDb !== null && techSpecs.maxVolumeDb >= -0.2) audioScore -= 10;

  return {
    visual_score: Math.max(40, visualScore),
    audio_score: Math.max(40, audioScore),
    overall_score: Math.round((visualScore + audioScore) / 2),
    hook_visual_check: techSpecs.isVertical
      ? `分辨率 ${techSpecs.width}x${techSpecs.height}（竖屏合规，${techSpecs.fps}fps），已抽取关键帧至本地缓存供目视核对底部/右侧安全区。`
      : `当前非竖屏（${techSpecs.width}x${techSpecs.height}），抖音信息流强烈建议 1080x1920 竖屏构图，上下留白区易削弱前 3 秒视觉冲击。`,
    audio_pronunciation_check: techSpecs.audioCodec
      ? `音轨编码 ${techSpecs.audioCodec}（${techSpecs.sampleRate}Hz），平均响度 ${techSpecs.meanVolumeDb ?? '未测'} dB，峰值 ${techSpecs.maxVolumeDb ?? '未测'} dB。`
      : '未检测到音轨，请确认导出参数。',
    dropoff_frame_diagnosis: dropoffSec
      ? `已精准锁定后台最大流失第 ${dropoffSec} 秒抽帧，请核对此时画面是否停顿过长或信息密度不足。`
      : '已完成首秒、3秒、中段、结尾 4 帧抽检。',
    fix_actions: techSpecs.techIssues.length > 0
      ? techSpecs.techIssues.map((x, i) => `${i + 1}. ${x}`).join('\n')
      : '1. 保持 1080x1920 竖屏与 -14dB 左右人声响度；\n2. 核对前 3 秒大字标题位于画面中上部安全区；\n3. 抽查数字与英文专业名词发音清晰度。',
  };
}

/**
 * 端到端执行本地原片多模态视听质检
 */
export async function runMultimodalMediaQa({ videoPath, work = null, dataDir }) {
  if (!videoPath || !fs.existsSync(videoPath)) {
    throw new Error(`本地视频文件不存在：${videoPath || '(空)'}`);
  }

  const safeId = `qa_${String(work?.aweme_id || path.basename(videoPath, path.extname(videoPath))).replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const qaDir = path.join(dataDir, 'cache', safeId);
  const retSummary = work?.retention_curve?.length >= 3 ? analyzeRetentionCurve(work.retention_curve) : null;
  const dropoffSec = retSummary?.maxDrop?.drop >= 10 ? retSummary.maxDrop.sec : null;

  const techSpecs = await probeVideoTechSpecs(videoPath);
  const { frames, audioPath, audioBytes } = await extractKeyframesAndAudio(videoPath, qaDir, techSpecs.durationSec, dropoffSec);
  const promptText = buildQaPromptText(work?.title || path.basename(videoPath), techSpecs, frames, audioPath, dropoffSec);
  const outJsonPath = path.join(qaDir, 'qa_report.json');

  let aiRes = null;
  try {
    aiRes = await tryGeminiMultimodalQa(promptText, frames, audioPath);
  } catch {}
  if (!aiRes) {
    try {
      aiRes = await tryAntigravityMultimodalQa(promptText, frames, audioPath, outJsonPath);
    } catch {}
  }

  const report = aiRes?.report || buildLocalFallbackQa(techSpecs, dropoffSec);
  const engine = aiRes?.engine || '本地 FFprobe 视听工程体检（保底）';

  return {
    ok: true,
    videoPath,
    engine,
    checkedAt: new Date().toISOString(),
    dropoffSec,
    techSpecs,
    frames: frames.map((f) => ({ key: f.key, label: f.label, sec: f.sec, path: f.path })),
    audioBytes,
    report: {
      visual_score: Number(report.visual_score || 80),
      audio_score: Number(report.audio_score || 80),
      overall_score: Number(report.overall_score || 80),
      hook_visual_check: String(report.hook_visual_check || ''),
      audio_pronunciation_check: String(report.audio_pronunciation_check || ''),
      dropoff_frame_diagnosis: String(report.dropoff_frame_diagnosis || ''),
      fix_actions: String(report.fix_actions || ''),
    },
    message: `已完成「${engine}」视听质检（综合 ${report.overall_score || 80} 分｜画面 ${report.visual_score || 80}｜配音 ${report.audio_score || 80}｜抽取 ${frames.length} 关键帧）。`,
  };
}
