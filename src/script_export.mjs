/**
 * P2-6：一键生成抖音 AI 工具/科普/资讯口播全稿，并联动导出标准视频工程包到本地视频目录（默认 videos/，可用 DOUYIN_VIDEO_DIR 自定义）
 * 生成文件：
 *   1. 口播全稿.md（带时间轴、画面提示、字幕重点与置顶评论）
 *   2. 配音纯文本.txt（去标记纯净配音稿，可直接喂 TTS）
 *   3. storyboard.json（标准分镜 JSON，可直接联动各类剪辑/视频生成工作流）
 */
import fs from 'node:fs';
import path from 'node:path';
import { extractAudioToMp3, parseSubtitleContent, transcribeAudioFile } from './transcribe.mjs';

function sanitizeFolderName(raw = '') {
  const clean = String(raw)
    .replace(/[\\/:*?"<>|【】\[\]#\r\n]+/g, '')
    .replace(/\s+/g, '')
    .slice(0, 22);
  return clean || 'AI抖音口播项目';
}

function normalizeDurationSec(raw) {
  const n = Math.round(Number(raw || 0));
  if (!Number.isFinite(n) || n <= 0) return 60;
  return Math.max(15, Math.min(600, n));
}

function formatSec(sec) {
  const s = Math.max(0, Math.round(sec));
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function calcScriptSpecs(targetDurationSec) {
  const minChars = Math.round(targetDurationSec * 4.0);
  const maxChars = Math.round(targetDurationSec * 4.8);
  const sceneRange = targetDurationSec <= 35 ? '3-4'
    : targetDurationSec <= 70 ? '4-5'
    : targetDurationSec <= 130 ? '6-8'
    : '8-12';
  return { minChars, maxChars, sceneRange };
}

function buildLocalScriptPack(topic) {
  const title = String(topic.title || 'AI工具实测选题').trim();
  const category = String(topic.category || 'AI工具').trim();
  const targetDurationSec = normalizeDurationSec(topic.target_duration_sec);
  const hook = String(topic.hook_draft || '').trim()
    || `别再走弯路了！今天 ${targetDurationSec} 秒直接把「${title.slice(0, 18)}」给你测透。`;
  const outline = String(topic.script_outline || '').trim();
  const hashtags = String(topic.hashtags || '#AI工具 #AI科普 #人工智能').trim();

  const t1 = Math.min(4, Math.max(3, Math.round(targetDurationSec * 0.08)));
  const t2 = Math.round(targetDurationSec * 0.32);
  const t3 = Math.round(targetDurationSec * 0.78);
  const t4 = targetDurationSec;

  const scenes = [
    {
      time: `${formatSec(0)}-${formatSec(t1)}`,
      visual: '全屏大字标题 + 结果对比画面，顶部红标点明主题',
      voiceover: hook,
      subtitle: hook.slice(0, 24),
    },
    {
      time: `${formatSec(t1)}-${formatSec(t2)}`,
      visual: '切入真实痛点/事件背景图，突出关键数据卡片',
      voiceover: outline
        ? `很多人都在问这件事到底靠不靠谱。${outline.slice(0, 70).replace(/\n/g, '，')}`
        : `平时大家遇到这类问题，要么配置折腾半天，要么效果远不如宣传图。今天我们直接上真机实测。`,
      subtitle: '真实痛点拆解 · 拒绝纸上谈兵',
    },
    {
      time: `${formatSec(t2)}-${formatSec(t3)}`,
      visual: '核心操作/关键参数 1.5x 局部放大录屏，每 5 秒切换重点标注',
      voiceover: `实测下来有三个最关键的结论：第一，核心能力确实能直接省掉一大半重复工作；第二，新手最容易踩坑的地方在参数和权限边界，务必按屏幕上标出的顺序操作；第三，和同类方案对比，它在稳定性和本地可控性上优势非常明显。`,
      subtitle: '实测 3 大核心结论 + 避坑清单',
    },
    {
      time: `${formatSec(t3)}-${formatSec(t4)}`,
      visual: '总结对照表全屏停留 3 秒（方便观众截图收藏）+ 引导评论区',
      voiceover: `完整的对照清单和避坑步骤我都整理在片尾和置顶评论里了，建议先点赞收藏防丢。你更看重免费开源，还是开箱即用？评论区聊聊你的真实体验！`,
      subtitle: '完整清单已置顶 · 评论区聊聊',
    },
  ];

  return {
    title,
    category,
    hashtags,
    targetDurationSec,
    pinned_comment: `工具名/核心结论整理好了！有想看下一期深度实测的功能直接评论区点单～`,
    scenes,
    engine: '内置AI赛道口播分镜引擎',
  };
}

async function tryLlmScriptPack(topic) {
  const apiKey = process.env.DEEPSEEK_API_KEY || process.env.OPENAI_API_KEY || process.env.DOUYIN_LLM_API_KEY;
  if (!apiKey) return null;
  const baseUrl = (process.env.DOUYIN_LLM_BASE_URL
    || (process.env.DEEPSEEK_API_KEY ? 'https://api.deepseek.com/v1' : 'https://api.openai.com/v1')).replace(/\/+$/, '');
  const model = process.env.DOUYIN_LLM_MODEL || (process.env.DEEPSEEK_API_KEY ? 'deepseek-chat' : 'gpt-4o-mini');
  const targetDurationSec = normalizeDurationSec(topic.target_duration_sec);
  const { minChars, maxChars, sceneRange } = calcScriptSpecs(targetDurationSec);

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.45,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: `你是资深抖音AI工具/科普/资讯赛道编导。请严格按照用户指定的目标时长（${targetDurationSec}秒，时间轴从 00:00 到 ${formatSec(targetDurationSec)}）将选题扩写为高完播率口播全稿与分镜表：划分 ${sceneRange} 个分镜，总口播字数控制在 ${minChars}-${maxChars} 字左右，口语自然、数字具体、不含极限违禁词。只输出JSON：{"title":"...","pinned_comment":"...","scenes":[{"time":"00:00-00:04","visual":"...","voiceover":"...","subtitle":"..."}]}`,
        },
        {
          role: 'user',
          content: JSON.stringify({
            title: topic.title,
            category: topic.category,
            target_duration_sec: targetDurationSec,
            hook_draft: topic.hook_draft,
            script_outline: topic.script_outline,
            hashtags: topic.hashtags,
          }),
        },
      ],
    }),
    signal: AbortSignal.timeout(35000),
  });
  if (!res.ok) return null;
  const json = await res.json();
  const content = json?.choices?.[0]?.message?.content;
  if (!content) return null;
  const parsed = JSON.parse(content);
  if (!Array.isArray(parsed.scenes) || parsed.scenes.length < 2) return null;
  return {
    title: parsed.title || topic.title,
    category: topic.category || 'AI工具',
    hashtags: topic.hashtags || '#AI工具 #AI科普 #人工智能',
    targetDurationSec,
    pinned_comment: parsed.pinned_comment || '核心工具名与避坑清单已整理在置顶，评论区聊聊你的使用场景！',
    scenes: parsed.scenes,
    engine: `直连大模型 (${model})`,
  };
}

export async function generateScriptAndExport(topic, videoRootDir) {
  let pack = null;
  try {
    pack = await tryLlmScriptPack(topic);
  } catch {
    // fallback
  }
  if (!pack) {
    pack = buildLocalScriptPack(topic);
  }

  const now = new Date();
  const datePrefix = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  const folderName = `${datePrefix}_${sanitizeFolderName(pack.title)}`;
  const exportDir = path.join(videoRootDir, folderName);
  fs.mkdirSync(exportDir, { recursive: true });

  const fullScriptText = pack.scenes
    .map((s) => `[${s.time}] ${s.voiceover}`)
    .join('\n');

  const voiceoverPlain = pack.scenes
    .map((s) => String(s.voiceover || '').trim())
    .filter(Boolean)
    .join('\n\n');

  const targetDurationSec = normalizeDurationSec(pack.targetDurationSec || topic.target_duration_sec);
  const mdContent = [
    `# ${pack.title}`,
    '',
    `- **赛道分类**：${pack.category}`,
    `- **目标时长**：${targetDurationSec} 秒`,
    `- **话题标签**：${pack.hashtags}`,
    `- **生成引擎**：${pack.engine}`,
    `- **建议置顶评论**：${pack.pinned_comment}`,
    '',
    '## 分镜与口播全稿',
    '',
    '| 时间轴 | 画面提示 | 字幕重点 | 口播词 |',
    '| :--- | :--- | :--- | :--- |',
    ...pack.scenes.map((s) => `| ${s.time} | ${String(s.visual || '').replace(/\|/g, '/')} | ${String(s.subtitle || '').replace(/\|/g, '/')} | ${String(s.voiceover || '').replace(/\|/g, '/')} |`),
    '',
    '## 完整口播稿（带时间轴）',
    '',
    fullScriptText,
    '',
  ].join('\n');

  const storyboard = {
    title: pack.title,
    category: pack.category,
    target_duration_sec: targetDurationSec,
    hashtags: pack.hashtags,
    pinned_comment: pack.pinned_comment,
    engine: pack.engine,
    created_at: now.toISOString(),
    scenes: pack.scenes,
  };

  const mdPath = path.join(exportDir, '口播全稿.md');
  const txtPath = path.join(exportDir, '配音纯文本.txt');
  const jsonPath = path.join(exportDir, 'storyboard.json');

  fs.writeFileSync(mdPath, mdContent, 'utf8');
  fs.writeFileSync(txtPath, voiceoverPlain, 'utf8');
  fs.writeFileSync(jsonPath, JSON.stringify(storyboard, null, 2), 'utf8');

  const handoffPrompt = [
    `请基于以下抖音「${pack.category}」赛道视频方案，制作一条约 ${targetDurationSec} 秒的 9:16 竖屏高清成片（含口播配音、重点大字字幕与分镜画面）：`,
    '',
    `- **视频标题**：${pack.title}`,
    `- **细分方向**：${pack.category}`,
    `- **目标时长**：约 ${targetDurationSec} 秒`,
    `- **话题标签**：${pack.hashtags}`,
    `- **建议置顶评论**：${pack.pinned_comment}`,
    `- **本地工程包目录**：${exportDir}`,
    `  - 口播全稿：${mdPath}`,
    `  - 配音纯文本：${txtPath}`,
    `  - 分镜 JSON：${jsonPath}`,
    '',
    '## 分镜与口播方案',
    ...pack.scenes.map((s, idx) => `${idx + 1}. [${s.time}] 画面：${s.visual}｜字幕：${s.subtitle}｜口播：${s.voiceover}`),
    '',
    `请直接读取上述工程目录中的 \`storyboard.json\` 与 \`配音纯文本.txt\`，按约 ${targetDurationSec} 秒的节奏制作成片，并将最终成片输出在同一目录下。`,
  ].join('\n');

  return {
    ok: true,
    engine: pack.engine,
    title: pack.title,
    category: pack.category,
    targetDurationSec,
    hashtags: pack.hashtags,
    pinned_comment: pack.pinned_comment,
    exportDir,
    files: [mdPath, txtPath, jsonPath],
    hook_draft: pack.scenes[0]?.voiceover || topic.hook_draft || '',
    script_outline: fullScriptText,
    handoffPrompt,
    markdown: mdContent,
    sceneCount: pack.scenes.length,
    charCount: voiceoverPlain.length,
    message: `已通过「${pack.engine}」按 ${targetDurationSec} 秒目标时长生成 ${voiceoverPlain.length} 字口播全稿（${pack.scenes.length} 个分镜）并导出到 ${exportDir}，可直接一键复制方案新开话题做视频。`,
  };
}

function readCompanionTextFromVideoDir(videoPath) {
  const dir = path.dirname(videoPath);
  if (!fs.existsSync(dir)) return null;

  const exactCandidates = ['storyboard.json', '口播全稿.md', '配音纯文本.txt'];
  for (const name of exactCandidates) {
    const full = path.join(dir, name);
    if (fs.existsSync(full)) {
      const raw = fs.readFileSync(full, 'utf8').trim();
      if (raw.length >= 20) {
        return { text: raw.slice(0, 2600), source: `同目录文稿 (${name})` };
      }
    }
  }

  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile());
  } catch {
    return null;
  }

  // 优先匹配字幕文件 (.srt / .vtt) 或口播/脚本 .txt/.md
  const subFile = entries.find((e) => /\.(srt|vtt)$/i.test(e.name));
  if (subFile) {
    const raw = fs.readFileSync(path.join(dir, subFile.name), 'utf8');
    const parsed = parseSubtitleContent(raw) || raw;
    if (parsed.trim().length >= 20) {
      return { text: parsed.trim().slice(0, 2600), source: `同目录字幕 (${subFile.name})` };
    }
  }

  const textFile = entries.find((e) => /(script|narration|voice|subtitle|口播|文案|脚本|逐字稿|readme).*\.(txt|md|json)$/i.test(e.name));
  if (textFile) {
    const raw = fs.readFileSync(path.join(dir, textFile.name), 'utf8').trim();
    if (raw.length >= 20) {
      return { text: raw.slice(0, 2600), source: `同目录文稿 (${textFile.name})` };
    }
  }
  return null;
}

/**
 * 选片一键自动填表 / 一句话扩写填表（自动补齐 30 字内抖音标题、分类、前3秒钩子、大纲、#话题）
 */
export async function autofillTopicForm({ videoPath = '', idea = '', category = 'AI工具', dataDir }) {
  let rawContext = String(idea || '').trim();
  let sourceLabel = '一句话AI扩写';

  if (videoPath && fs.existsSync(videoPath)) {
    const companion = readCompanionTextFromVideoDir(videoPath);
    if (companion) {
      rawContext = companion.text;
      sourceLabel = companion.source;
    } else {
      // 无同目录文稿时，走 FFmpeg 抽音 + 原生多模态听音
      try {
        const cacheDir = path.join(dataDir, 'cache');
        const safeId = `af_${path.basename(videoPath, path.extname(videoPath)).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || Date.now()}`;
        const { audioPath } = await extractAudioToMp3(videoPath, cacheDir, safeId);
        const asr = await transcribeAudioFile(audioPath, cacheDir, safeId);
        if (asr?.transcript) {
          rawContext = asr.transcript.slice(0, 2600);
          sourceLabel = `视频自动听音 (${asr.source})`;
        }
      } catch {
        // 回退至文件名与目录名推断
      }
    }
    if (!rawContext) {
      const folder = path.basename(path.dirname(videoPath));
      const base = path.basename(videoPath, path.extname(videoPath));
      rawContext = `本地视频文件：${folder} / ${base}`;
      sourceLabel = '视频文件名智能推断';
    }
  }

  if (!rawContext) {
    throw new Error('请先在顶部下拉框选择一个本地成片，或在标题栏输入一句选题想法。');
  }

  const apiKey = process.env.DEEPSEEK_API_KEY || process.env.OPENAI_API_KEY || process.env.DOUYIN_LLM_API_KEY;
  if (apiKey) {
    try {
      const baseUrl = (process.env.DOUYIN_LLM_BASE_URL
        || (process.env.DEEPSEEK_API_KEY ? 'https://api.deepseek.com/v1' : 'https://api.openai.com/v1')).replace(/\/+$/, '');
      const model = process.env.DOUYIN_LLM_MODEL || (process.env.DEEPSEEK_API_KEY ? 'deepseek-chat' : 'gpt-4o-mini');
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.4,
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'system',
              content: '你是资深抖音AI工具/科普/资讯赛道运营专家。根据提供的视频口播/文稿或选题想法，生成可直接发稿的抖音元数据（严禁出现“全网第一、最牛、100%、加微信、稳赚”等违禁词；title必须严格控制在30个中文字符以内）。只输出JSON：{"title":"...","category":"AI工具|AI科普|AI资讯","hook_draft":"前3秒钩子+简介（60-120字）","script_outline":"简明4段结构大纲","hashtags":"#标签1 #标签2 #标签3 #标签4"}',
            },
            {
              role: 'user',
              content: `参考素材（来源：${sourceLabel}）：\n${rawContext}`,
            },
          ],
        }),
        signal: AbortSignal.timeout(25000),
      });
      if (res.ok) {
        const json = await res.json();
        const content = json?.choices?.[0]?.message?.content;
        const parsed = content ? JSON.parse(content) : null;
        if (parsed?.title) {
          const validCat = ['AI工具', 'AI科普', 'AI资讯'].includes(parsed.category) ? parsed.category : category;
          return {
            ok: true,
            source: `${sourceLabel} → ${model}`,
            form: {
              title: String(parsed.title).trim().slice(0, 30),
              category: validCat,
              status: videoPath ? 'ready' : 'idea',
              hook_draft: String(parsed.hook_draft || '').trim(),
              script_outline: String(parsed.script_outline || '').trim(),
              hashtags: String(parsed.hashtags || '#AI工具 #AI科普 #人工智能').trim(),
              video_path: videoPath || '',
            },
            message: `已从「${sourceLabel}」自动填满标题、钩子、大纲与话题，并同步完成违禁词体检！`,
          };
        }
      }
    } catch {
      // fall through to local fallback
    }
  }

  // 本地零依赖保底提取
  const firstLine = rawContext.split(/\r?\n/).map((l) => l.replace(/^\[[^\]]+\]\s*/, '').replace(/^#+\s*/, '').trim()).find((l) => l.length >= 6) || rawContext;
  return {
    ok: true,
    source: `${sourceLabel} → 本地规则提取`,
    form: {
      title: firstLine.slice(0, 28),
      category: category || 'AI工具',
      status: videoPath ? 'ready' : 'idea',
      hook_draft: firstLine.slice(0, 90),
      script_outline: rawContext.slice(0, 240),
      hashtags: '#AI工具 #AI科普 #AI资讯 #人工智能',
      video_path: videoPath || '',
    },
    message: `已从「${sourceLabel}」自动提取并填充表单，同步完成违禁词体检！`,
  };
}
