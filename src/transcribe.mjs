/**
 * 他人爆款「口播逐字稿」多级自动提取引擎（零新增重型依赖）：
 * Level 1: 抖音官方原生字幕轨（cla_info / caption_infos — 支持 JSON / WebVTT / SRT，0 成本毫秒级）
 * Level 2: 无水印视频直链下载 + 本机 FFmpeg 抽取 16kHz 单声道 MP3 + 多模态音频转写自动路由：
 *   - 2a) GEMINI_API_KEY 直连 Gemini 2.5 Flash 原生音频转写
 *   - 2b) OPENAI_API_KEY 直连 Whisper API 转写
 *   - 2c) Antigravity 原生后台轻量 flash 多模态听音（免 Key 本机直出，跑完自动归档临时会话）
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const FFMPEG_CANDIDATES = [
  process.env.FFMPEG_PATH,
  'ffmpeg',
].filter(Boolean);

export function findFfmpeg() {
  for (const p of FFMPEG_CANDIDATES) {
    if (p === 'ffmpeg') return p;
    if (fs.existsSync(p)) return p;
  }
  return 'ffmpeg';
}

function formatClock(msOrSec, isMs = true) {
  const totalSec = Math.max(0, Math.floor(isMs ? Number(msOrSec || 0) / 1000 : Number(msOrSec || 0)));
  const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
  const ss = String(totalSec % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

/**
 * 解析抖音官方字幕文件内容（兼容 JSON utterances / WebVTT / SRT）
 */
export function parseSubtitleContent(rawText = '') {
  const txt = String(rawText || '').trim();
  if (!txt) return '';

  // 1) JSON 格式（抖音 cla_info 常见：{ utterances: [{ start_time, text }] } 或 { body: [{ from, content }] }）
  if (txt.startsWith('{') || txt.startsWith('[')) {
    try {
      const json = JSON.parse(txt);
      const list = Array.isArray(json)
        ? json
        : (json.utterances || json.body || json.captions || json.data?.utterances || []);
      if (Array.isArray(list) && list.length > 0) {
        const lines = list
          .map((u) => {
            const text = String(u.text || u.content || u.transcript || '').trim();
            if (!text) return '';
            const t = u.start_time ?? u.start ?? u.from ?? 0;
            const isMs = Number(t) > 1000 || u.start_time !== undefined;
            return `[${formatClock(t, isMs)}] ${text}`;
          })
          .filter(Boolean);
        if (lines.length > 0) return lines.join('\n');
      }
    } catch {
      // fall through to VTT/SRT
    }
  }

  // 2) WebVTT / SRT 格式
  const blocks = txt.replace(/\r/g, '').split(/\n{2,}/);
  const out = [];
  for (const b of blocks) {
    const lines = b.split('\n').map((l) => l.trim()).filter(Boolean);
    const tsIdx = lines.findIndex((l) => l.includes('-->'));
    if (tsIdx >= 0) {
      const m = lines[tsIdx].match(/(\d{1,2}:)?(\d{2}:\d{2})/);
      const stamp = m ? m[2] : '00:00';
      const body = lines.slice(tsIdx + 1).join(' ').replace(/<[^>]+>/g, '').trim();
      if (body) out.push(`[${stamp}] ${body}`);
    }
  }
  return out.length > 0 ? out.join('\n') : '';
}

export async function fetchDouyinSubtitleText(subtitleUrl) {
  if (!subtitleUrl || !/^https?:\/\//i.test(subtitleUrl)) return '';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(subtitleUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Referer: 'https://www.douyin.com/',
      },
      signal: controller.signal,
    });
    if (!res.ok) return '';
    const text = await res.text();
    return parseSubtitleContent(text);
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 下载远程视频（或直接读取本地视频）并用本机 FFmpeg 抽取轻量 16kHz 单声道 MP3
 */
export async function extractAudioToMp3(videoSource, cacheDir, safeId) {
  fs.mkdirSync(cacheDir, { recursive: true });
  let localVideoPath = videoSource;

  if (/^https?:\/\//i.test(videoSource)) {
    localVideoPath = path.join(cacheDir, `${safeId}.mp4`);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    try {
      const res = await fetch(videoSource, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Referer: 'https://www.douyin.com/',
        },
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`视频直链下载失败（HTTP ${res.status}）`);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 4096) {
        throw new Error('下载到的视频内容过小，可能直链已过期');
      }
      fs.writeFileSync(localVideoPath, buf);
    } finally {
      clearTimeout(timer);
    }
  } else if (!fs.existsSync(localVideoPath)) {
    throw new Error(`本地视频文件不存在：${localVideoPath}`);
  }

  const mp3Path = path.join(cacheDir, `${safeId}.mp3`);
  const ffmpeg = findFfmpeg();
  await execFileAsync(ffmpeg, [
    '-y',
    '-i', localVideoPath,
    '-vn',
    '-ac', '1',
    '-ar', '16000',
    '-b:a', '32k',
    '-t', '300',
    mp3Path,
  ], { timeout: 30000 });

  if (!fs.existsSync(mp3Path) || fs.statSync(mp3Path).size < 1024) {
    throw new Error('FFmpeg 抽取音频失败（视频可能无音轨）');
  }
  return {
    audioPath: mp3Path,
    audioBytes: fs.statSync(mp3Path).size,
  };
}

async function tryGeminiAudioTranscribe(audioPath) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  const b64 = fs.readFileSync(audioPath).toString('base64');
  const model = process.env.DOUYIN_ASR_MODEL || 'gemini-2.5-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{
        parts: [
          {
            text: '请精准听写这段中文短视频口播音频，输出带 [MM:SS] 时间戳的分段逐字稿（每 5-12 秒换一行），保留数字和英文专业名词，不要加任何开场白或总结。',
          },
          { inlineData: { mimeType: 'audio/mp3', data: b64 } },
        ],
      }],
    }),
  });
  if (!res.ok) return null;
  const json = await res.json();
  const text = json?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';
  return text.length >= 10 ? { transcript: text, source: `Gemini多模态音频转写 (${model})` } : null;
}

async function tryOpenAiWhisperTranscribe(audioPath) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return null;
  const form = new FormData();
  const blob = new Blob([fs.readFileSync(audioPath)], { type: 'audio/mpeg' });
  form.append('file', blob, path.basename(audioPath));
  form.append('model', 'whisper-1');
  form.append('language', 'zh');
  form.append('response_format', 'verbose_json');
  const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
  });
  if (!res.ok) return null;
  const json = await res.json();
  if (Array.isArray(json.segments) && json.segments.length > 0) {
    const lines = json.segments.map((s) => `[${formatClock(s.start, false)}] ${String(s.text || '').trim()}`).filter(Boolean);
    return { transcript: lines.join('\n'), source: 'OpenAI Whisper 转写' };
  }
  const text = String(json.text || '').trim();
  return text.length >= 10 ? { transcript: text, source: 'OpenAI Whisper 转写' } : null;
}

async function tryAntigravityAudioTranscribe(audioPath, outTxtPath) {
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
    if (fs.existsSync(outTxtPath)) fs.unlinkSync(outTxtPath);
    const prompt = [
      '不要寒暄，立即执行以下 2 步后结束：',
      `1. 调用 read_file 试听音频文件：${audioPath}`,
      `2. 调用 write_file（Overwrite=true）把精准中文口播逐字稿写入：${outTxtPath}`,
      '格式要求：按 [MM:SS] 分段（每 5-12 秒一行），准确保留数字与英文产品/模型名，只写纯逐字稿正文，不加标题和多余说明。',
    ].join('\n');

    const body = {
      title: '抖音音频逐字稿转写(自动)',
      model: 'flash',
      tags: ['douyin-ops-asr'],
      prompt: [{ text: prompt }],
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

    const deadline = Date.now() + 55000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1500));
      if (fs.existsSync(outTxtPath)) {
        const text = fs.readFileSync(outTxtPath, 'utf8').trim();
        if (text.length >= 10) {
          return { transcript: text, source: 'Antigravity多模态听音 (Flash)' };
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

export async function transcribeAudioFile(audioPath, cacheDir, safeId) {
  const outTxtPath = path.join(cacheDir, `${safeId}.transcript.txt`);

  // 2a) Gemini 音频直连
  try {
    const g = await tryGeminiAudioTranscribe(audioPath);
    if (g) return g;
  } catch {}

  // 2b) OpenAI Whisper 直连
  try {
    const w = await tryOpenAiWhisperTranscribe(audioPath);
    if (w) return w;
  } catch {}

  // 2c) Antigravity 原生多模态音频引擎（免 Key）
  try {
    const a = await tryAntigravityAudioTranscribe(audioPath, outTxtPath);
    if (a) return a;
  } catch {}

  return null;
}

/**
 * 端到端提取他人爆款作品口播逐字稿并落库
 */
export async function extractExternalTranscript(db, driver, id, dataDir, localVideoOverride = '') {
  const state = db.getDashboardState();
  const item = state.externalBreakdowns.find((x) => Number(x.id) === Number(id));
  if (!item) throw new Error('未找到指定的他人作品记录');

  const cacheDir = path.join(dataDir, 'cache');
  const safeId = `ext_${String(item.aweme_id || item.id).replace(/[^a-zA-Z0-9_-]/g, '')}`;
  let subtitleUrl = item.subtitle_url || '';
  let videoUrl = localVideoOverride || item.video_download_url || '';

  // Level 1: 若已有官方字幕 URL，直接零成本秒取
  if (!localVideoOverride && subtitleUrl) {
    const subText = await fetchDouyinSubtitleText(subtitleUrl);
    if (subText.length >= 15) {
      const updated = db.upsertExternalBreakdown({
        ...item,
        transcript: subText,
        transcript_source: '抖音官方字幕轨',
      });
      return { ok: true, item: updated, source: '抖音官方字幕轨', message: `已从抖音官方字幕轨提取口播逐字稿（${subText.length} 字）。` };
    }
  }

  // 若缺少视频直链且有源链接，先自动重新解析一次获取最新字幕/直链
  if (!videoUrl && item.source_url && !item.is_demo) {
    const parsed = await driver.parseExternalVideo(item.source_url);
    if (parsed.ok && parsed.video) {
      subtitleUrl = parsed.video.subtitle_url || '';
      videoUrl = parsed.video.video_download_url || '';
      if (subtitleUrl) {
        const subText = await fetchDouyinSubtitleText(subtitleUrl);
        if (subText.length >= 15) {
          const updated = db.upsertExternalBreakdown({
            ...item,
            ...parsed.video,
            transcript: subText,
            transcript_source: '抖音官方字幕轨',
          });
          return { ok: true, item: updated, source: '抖音官方字幕轨', message: `已从抖音官方字幕轨提取口播逐字稿（${subText.length} 字）。` };
        }
      }
    }
  }

  if (!videoUrl) {
    return {
      ok: false,
      item,
      message: item.is_demo
        ? '示例作品无真实视频直链，请先粘贴任意真实抖音视频链接抓取后再提取口播逐字稿。'
        : '未获取到该视频的无水印播放直链或官方字幕（可能原视频已下架或触发风控），也可直接传入本地视频路径进行提取。',
    };
  }

  // Level 2: 下载/读取视频 + FFmpeg 抽 16kHz 单声道 MP3 + 多模态转写
  const { audioPath, audioBytes } = await extractAudioToMp3(videoUrl, cacheDir, safeId);
  const res = await transcribeAudioFile(audioPath, cacheDir, safeId);
  if (res?.transcript) {
    const updated = db.upsertExternalBreakdown({
      ...item,
      video_download_url: /^https?:\/\//i.test(videoUrl) ? videoUrl : item.video_download_url,
      subtitle_url: subtitleUrl || item.subtitle_url,
      transcript: res.transcript,
      transcript_source: res.source,
    });
    return {
      ok: true,
      item: updated,
      source: res.source,
      audioPath,
      audioBytes,
      message: `已通过「${res.source}」提取口播逐字稿（${res.transcript.length} 字，音频 ${(audioBytes / 1024).toFixed(1)} KB）。`,
    };
  }

  return {
    ok: false,
    item,
    audioPath,
    audioBytes,
    message: `已用 FFmpeg 抽取音频（${(audioBytes / 1024).toFixed(1)} KB → ${audioPath}），但当前未配置 GEMINI_API_KEY / OPENAI_API_KEY 且未能连上 Antigravity 多模态转写通道。可在对话中让我直接听取该音频并写入逐字稿。`,
  };
}
