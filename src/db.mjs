/**
 * 抖音运营数据仓（基于 Node 24 原生 node:sqlite）
 * 核心隔离原则：
 * - works / reviews: 仅存「我自己的作品」及抖音创作者后台自带的官方流量曲线（official_trend_json）
 * - external_breakdowns / benchmarks: 专门存「别人的单条作品拆解」与对标账号，与自家数据彻底分开
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export class DouyinOpsDB {
  constructor(dataDir) {
    this.dataDir = dataDir;
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.dbPath = path.join(this.dataDir, 'douyin_ops.db');
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.initSchema();
  }

  initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS works (
        aweme_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        category TEXT DEFAULT 'AI工具',
        publish_time TEXT,
        duration_sec REAL DEFAULT 0,
        play_count INTEGER DEFAULT 0,
        digg_count INTEGER DEFAULT 0,
        comment_count INTEGER DEFAULT 0,
        collect_count INTEGER DEFAULT 0,
        share_count INTEGER DEFAULT 0,
        finish_rate REAL DEFAULT 0,
        five_sec_rate REAL DEFAULT 0,
        avg_watch_sec REAL DEFAULT 0,
        new_followers INTEGER DEFAULT 0,
        official_trend_json TEXT DEFAULT '[]',
        traffic_source_json TEXT DEFAULT '[]',
        retention_curve_json TEXT DEFAULT '[]',
        search_keywords_json TEXT DEFAULT '{}',
        local_video_path TEXT DEFAULT '',
        media_qa_json TEXT DEFAULT '{}',
        cover_url TEXT DEFAULT '',
        is_demo INTEGER DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS external_breakdowns (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        aweme_id TEXT UNIQUE,
        source_url TEXT NOT NULL,
        author_name TEXT DEFAULT '',
        author_followers INTEGER DEFAULT 0,
        title TEXT NOT NULL,
        category TEXT DEFAULT 'AI工具',
        publish_time TEXT DEFAULT '',
        duration_sec REAL DEFAULT 0,
        digg_count INTEGER DEFAULT 0,
        comment_count INTEGER DEFAULT 0,
        collect_count INTEGER DEFAULT 0,
        share_count INTEGER DEFAULT 0,
        hashtags TEXT DEFAULT '',
        top_comments_json TEXT DEFAULT '[]',
        auto_metrics_json TEXT DEFAULT '{}',
        hook_breakdown TEXT DEFAULT '',
        structure_breakdown TEXT DEFAULT '',
        my_adaptation_plan TEXT DEFAULT '',
        transcript TEXT DEFAULT '',
        transcript_source TEXT DEFAULT '',
        video_download_url TEXT DEFAULT '',
        subtitle_url TEXT DEFAULT '',
        is_demo INTEGER DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS comments (
        comment_id TEXT PRIMARY KEY,
        aweme_id TEXT DEFAULT '',
        work_title TEXT DEFAULT '',
        author_name TEXT DEFAULT '',
        content TEXT NOT NULL,
        digg_count INTEGER DEFAULT 0,
        create_time TEXT,
        bucket TEXT DEFAULT 'normal',
        reply_draft TEXT DEFAULT '',
        replied INTEGER DEFAULT 0,
        pinned INTEGER DEFAULT 0,
        is_demo INTEGER DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS benchmarks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        nickname TEXT NOT NULL,
        sec_uid TEXT DEFAULT '',
        profile_url TEXT NOT NULL UNIQUE,
        niche_tag TEXT DEFAULT 'AI工具',
        follower_count INTEGER DEFAULT 0,
        median_digg INTEGER DEFAULT 0,
        last_scanned_at TEXT DEFAULT '',
        notes TEXT DEFAULT '',
        is_demo INTEGER DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS benchmark_videos (
        aweme_id TEXT PRIMARY KEY,
        benchmark_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        publish_time TEXT DEFAULT '',
        digg_count INTEGER DEFAULT 0,
        comment_count INTEGER DEFAULT 0,
        collect_count INTEGER DEFAULT 0,
        share_count INTEGER DEFAULT 0,
        boom_ratio REAL DEFAULT 1.0,
        video_url TEXT DEFAULT '',
        hook_notes TEXT DEFAULT '',
        is_demo INTEGER DEFAULT 0,
        FOREIGN KEY (benchmark_id) REFERENCES benchmarks(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS reviews (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        aweme_id TEXT DEFAULT '',
        work_title TEXT NOT NULL,
        diagnosis_summary TEXT NOT NULL,
        hook_analysis TEXT DEFAULT '',
        multimodal_notes TEXT DEFAULT '',
        action_items TEXT DEFAULT '',
        score INTEGER DEFAULT 0,
        created_at TEXT NOT NULL,
        is_demo INTEGER DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS topics (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        category TEXT DEFAULT 'AI工具',
        source TEXT DEFAULT '人工',
        hook_draft TEXT DEFAULT '',
        script_outline TEXT DEFAULT '',
        hashtags TEXT DEFAULT '#AI工具 #人工智能',
        status TEXT DEFAULT 'idea',
        precheck_score INTEGER DEFAULT 0,
        precheck_notes TEXT DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        is_demo INTEGER DEFAULT 0
      );
    `);

    // 兼容平滑迁移：为已有 works / topics 表补齐新增字段
    const cols = this.db.prepare('PRAGMA table_info(works)').all().map((c) => c.name);
    if (!cols.includes('official_trend_json')) {
      this.db.exec("ALTER TABLE works ADD COLUMN official_trend_json TEXT DEFAULT '[]';");
    }
    if (!cols.includes('traffic_source_json')) {
      this.db.exec("ALTER TABLE works ADD COLUMN traffic_source_json TEXT DEFAULT '[]';");
    }
    if (!cols.includes('retention_curve_json')) {
      this.db.exec("ALTER TABLE works ADD COLUMN retention_curve_json TEXT DEFAULT '[]';");
    }
    if (!cols.includes('search_keywords_json')) {
      this.db.exec("ALTER TABLE works ADD COLUMN search_keywords_json TEXT DEFAULT '{}';");
    }
    if (!cols.includes('media_qa_json')) {
      this.db.exec("ALTER TABLE works ADD COLUMN media_qa_json TEXT DEFAULT '{}';");
    }
    const topicCols = this.db.prepare('PRAGMA table_info(topics)').all().map((c) => c.name);
    if (!topicCols.includes('video_path')) {
      this.db.exec("ALTER TABLE topics ADD COLUMN video_path TEXT DEFAULT '';");
    }
    if (!topicCols.includes('schedule_time')) {
      this.db.exec("ALTER TABLE topics ADD COLUMN schedule_time TEXT DEFAULT '';");
    }
    if (!topicCols.includes('publish_status')) {
      this.db.exec("ALTER TABLE topics ADD COLUMN publish_status TEXT DEFAULT '';");
    }
    if (!topicCols.includes('export_dir')) {
      this.db.exec("ALTER TABLE topics ADD COLUMN export_dir TEXT DEFAULT '';");
    }
    const commentCols = this.db.prepare('PRAGMA table_info(comments)').all().map((c) => c.name);
    if (!commentCols.includes('pinned')) {
      this.db.exec('ALTER TABLE comments ADD COLUMN pinned INTEGER DEFAULT 0;');
    }
    const extCols = this.db.prepare('PRAGMA table_info(external_breakdowns)').all().map((c) => c.name);
    if (!extCols.includes('transcript')) {
      this.db.exec("ALTER TABLE external_breakdowns ADD COLUMN transcript TEXT DEFAULT '';");
    }
    if (!extCols.includes('transcript_source')) {
      this.db.exec("ALTER TABLE external_breakdowns ADD COLUMN transcript_source TEXT DEFAULT '';");
    }
    if (!extCols.includes('video_download_url')) {
      this.db.exec("ALTER TABLE external_breakdowns ADD COLUMN video_download_url TEXT DEFAULT '';");
    }
    if (!extCols.includes('subtitle_url')) {
      this.db.exec("ALTER TABLE external_breakdowns ADD COLUMN subtitle_url TEXT DEFAULT '';");
    }
  }

  hasAnyRealData() {
    const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM works WHERE is_demo = 0').get();
    return (row?.cnt || 0) > 0;
  }

  hasDemoData() {
    const w = this.db.prepare('SELECT COUNT(*) AS cnt FROM works WHERE is_demo = 1').get()?.cnt || 0;
    const e = this.db.prepare('SELECT COUNT(*) AS cnt FROM external_breakdowns WHERE is_demo = 1').get()?.cnt || 0;
    return w > 0 || e > 0;
  }

  seedDemoDataIfEmpty() {
    const totalWorks = this.db.prepare('SELECT COUNT(*) AS cnt FROM works').get()?.cnt || 0;
    if (totalWorks > 0) {
      // 如果旧库里只有旧版 demo 数据（无官方曲线或无外部拆解），自动补齐一次
      const extCnt = this.db.prepare('SELECT COUNT(*) AS cnt FROM external_breakdowns').get()?.cnt || 0;
      const demoWithoutTrend = this.db.prepare("SELECT COUNT(*) AS cnt FROM works WHERE is_demo = 1 AND (official_trend_json IS NULL OR official_trend_json = '[]')").get()?.cnt || 0;
      if (extCnt === 0 && this.hasDemoData()) {
        this.clearDemoData();
        this.seedDemoData();
        return true;
      }
      if (demoWithoutTrend > 0) {
        this.clearDemoData();
        this.seedDemoData();
        return true;
      }
      return false;
    }
    this.seedDemoData();
    return true;
  }

  seedDemoData() {
    const now = new Date();
    const iso = (hoursAgo) => new Date(now.getTime() - hoursAgo * 3600 * 1000).toISOString();

    // 预置 5 条自家作品（用于验证默认只显示最近 3 条、早期 2 条自动折叠隐藏！）
    const demoWorks = [
      {
        aweme_id: 'demo_w1',
        title: '别再付费买PPT了！这个免费本地AI工具3分钟直出发布会级演示文稿',
        category: 'AI工具',
        publish_time: iso(18),
        duration_sec: 58,
        play_count: 84200,
        digg_count: 3420,
        comment_count: 418,
        collect_count: 5890,
        share_count: 960,
        finish_rate: 31.4,
        five_sec_rate: 64.2,
        avg_watch_sec: 27.6,
        new_followers: 612,
        official_trend: [
          { label: '1h', play_count: 2800 },
          { label: '3h', play_count: 9600 },
          { label: '6h', play_count: 24500 },
          { label: '12h', play_count: 56800 },
          { label: '18h', play_count: 84200 },
        ],
        traffic_source: [
          { name: '推荐页', ratio: 76.2, diff: 4.5 },
          { name: '搜索', ratio: 16.4, diff: 6.2 },
          { name: '关注/朋友页', ratio: 5.1, diff: -1.2 },
          { name: '个人主页', ratio: 2.3, diff: 0.3 },
        ],
        retention_curve: [
          { sec: 0, label: '00:00', rate: 100, similar_rate: 100 },
          { sec: 1, label: '00:01', rate: 89.2, similar_rate: 84.0 },
          { sec: 2, label: '00:02', rate: 76.5, similar_rate: 66.1 },
          { sec: 3, label: '00:03', rate: 70.1, similar_rate: 56.8 },
          { sec: 5, label: '00:05', rate: 64.2, similar_rate: 46.5 },
          { sec: 10, label: '00:10', rate: 53.4, similar_rate: 35.2 },
          { sec: 20, label: '00:20', rate: 43.8, similar_rate: 25.4 },
          { sec: 35, label: '00:35', rate: 36.1, similar_rate: 18.7 },
          { sec: 58, label: '00:58', rate: 31.4, similar_rate: 12.2 },
        ],
        search_keywords: {
          show_from: [
            { keyword: '免费AI做PPT', ratio: 46.2 },
            { keyword: '本地AI工具推荐', ratio: 28.5 },
            { keyword: 'PPT自动生成神器', ratio: 14.8 },
          ],
          inspire_search: [
            { keyword: '本地AI做PPT部署教程', ratio: 68.0 },
          ],
        },
      },
      {
        aweme_id: 'demo_w2',
        title: '突发！国产开源新模型连夜刷榜，3个真实场景实测到底值不值得换',
        category: 'AI资讯',
        publish_time: iso(42),
        duration_sec: 72,
        play_count: 26800,
        digg_count: 890,
        comment_count: 164,
        collect_count: 1120,
        share_count: 210,
        finish_rate: 22.8,
        five_sec_rate: 48.5,
        avg_watch_sec: 24.1,
        new_followers: 145,
        official_trend: [
          { label: '2h', play_count: 3100 },
          { label: '6h', play_count: 11200 },
          { label: '12h', play_count: 19400 },
          { label: '24h', play_count: 24900 },
          { label: '42h', play_count: 26800 },
        ],
        traffic_source: [
          { name: '推荐页', ratio: 68 },
          { name: '热点/搜索', ratio: 22 },
          { name: '关注/主页', ratio: 10 },
        ],
      },
      {
        aweme_id: 'demo_w3',
        title: '一图看懂MCP协议到底是什么：为什么说它是AI Agent的USB-C接口',
        category: 'AI科普',
        publish_time: iso(90),
        duration_sec: 85,
        play_count: 49500,
        digg_count: 2150,
        comment_count: 235,
        collect_count: 4310,
        share_count: 680,
        finish_rate: 28.9,
        five_sec_rate: 57.1,
        avg_watch_sec: 36.2,
        new_followers: 420,
        official_trend: [
          { label: '4h', play_count: 4200 },
          { label: '12h', play_count: 15800 },
          { label: '24h', play_count: 31000 },
          { label: '48h', play_count: 43200 },
          { label: '72h', play_count: 49500 },
        ],
        traffic_source: [
          { name: '推荐页', ratio: 61 },
          { name: '搜索（MCP协议）', ratio: 31 },
          { name: '关注/主页', ratio: 8 },
        ],
      },
      {
        aweme_id: 'demo_w4_old',
        title: '【早期归档】本地部署AI语音克隆踩坑实录：显存不够怎么救',
        category: 'AI工具',
        publish_time: iso(190),
        duration_sec: 66,
        play_count: 15300,
        digg_count: 520,
        comment_count: 68,
        collect_count: 980,
        share_count: 115,
        finish_rate: 24.1,
        five_sec_rate: 51.0,
        avg_watch_sec: 22.0,
        new_followers: 86,
        official_trend: [
          { label: '6h', play_count: 5100 },
          { label: '24h', play_count: 12400 },
          { label: '72h', play_count: 15300 },
        ],
        traffic_source: [{ name: '搜索', ratio: 54 }, { name: '推荐页', ratio: 46 }],
      },
      {
        aweme_id: 'demo_w5_old',
        title: '【早期归档】RAG和微调到底怎么选？3分钟给技术小白讲清楚',
        category: 'AI科普',
        publish_time: iso(260),
        duration_sec: 78,
        play_count: 19800,
        digg_count: 760,
        comment_count: 91,
        collect_count: 1540,
        share_count: 190,
        finish_rate: 26.3,
        five_sec_rate: 53.2,
        avg_watch_sec: 28.4,
        new_followers: 112,
        official_trend: [
          { label: '6h', play_count: 6200 },
          { label: '24h', play_count: 14800 },
          { label: '72h', play_count: 19800 },
        ],
        traffic_source: [{ name: '推荐页', ratio: 62 }, { name: '搜索', ratio: 38 }],
      },
    ];

    const insertWork = this.db.prepare(`
      INSERT OR REPLACE INTO works (
        aweme_id, title, category, publish_time, duration_sec, play_count, digg_count,
        comment_count, collect_count, share_count, finish_rate, five_sec_rate,
        avg_watch_sec, new_followers, official_trend_json, traffic_source_json,
        retention_curve_json, search_keywords_json, is_demo, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
    `);

    for (const w of demoWorks) {
      insertWork.run(
        w.aweme_id, w.title, w.category, w.publish_time, w.duration_sec,
        w.play_count, w.digg_count, w.comment_count, w.collect_count, w.share_count,
        w.finish_rate, w.five_sec_rate, w.avg_watch_sec, w.new_followers,
        JSON.stringify(w.official_trend), JSON.stringify(w.traffic_source),
        JSON.stringify(w.retention_curve || []), JSON.stringify(w.search_keywords || {}),
        now.toISOString()
      );
    }

    // 预置 1 条「他人爆款单品拆解」示例（与我的作品彻底分开！）
    this.db.prepare(`
      INSERT OR REPLACE INTO external_breakdowns (
        aweme_id, source_url, author_name, author_followers, title, category, publish_time,
        duration_sec, digg_count, comment_count, collect_count, share_count, hashtags,
        top_comments_json, auto_metrics_json, hook_breakdown, structure_breakdown, my_adaptation_plan,
        transcript, transcript_source, is_demo, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `).run(
      'ext_demo_1',
      'https://www.douyin.com/video/7400000000000000001',
      '阿星AI效率局（他人示例）',
      412000,
      '打工人下班救星！把Excel丢给这个免费AI，10秒自动找出财务漏算的3万块',
      'AI工具',
      iso(36),
      52,
      24600,
      1820,
      36900,
      5410,
      '#AI办公 #Excel技巧 #AI工具 #效率神器',
      JSON.stringify([
        { user: '财务小敏', text: '把公司敏感表格传上去安全吗？有没有本地离线版？', digg: 640 },
        { user: '运营老李', text: '试过了确实快，就是复杂合并单元格会识别错', digg: 285 },
      ]),
      JSON.stringify({
        collectToDigg: 1.5,
        shareToDigg: 0.22,
        commentToDigg: 0.07,
        engagementTag: '超高收藏工具爆款（藏赞比 1.50）',
      }),
      '第 1 秒直接亮“找出漏算的 3 万块”具体金钱结果，比干讲“AI 分析表格”点击率高一个量级。',
      '0-3s 结果锚点（省钱/查错）-> 3-20s 杂乱表格一键生成透视表实录 -> 20-40s 展示提示词公式 -> 40-52s 引导收藏防丢。',
      '【我方差异化像素级借力】他评论区第1高赞痛点是“公司财务表格不敢上传云端”！我们直接出一期《完全断网也能跑！本地开源AI查Excel错账实测》，精准接住他的外溢需求。',
      '[00:00] 别再熬夜一行行核对Excel了！今天把这张3000行财务明细丢给这个免费AI，10秒直接标出漏算的3万块。\n[00:12] 第一步直接拖入表格，输入我屏幕上的这句查错提示词，它会自动识别重复单据和公式断链。\n[00:28] 重点来了，它还会顺手生成一张带异常高亮的透视汇总表，一键导出就能发老板。\n[00:44] 工具名字和查错提示词我都整理好了，先点赞收藏，免得下班前找不到！',
      '示例逐字稿',
      now.toISOString(),
      now.toISOString()
    );

    const demoComments = [
      ['demo_c1', 'demo_w1', demoWorks[0].title, '小陈效率控', '求工具名字和安装教程！Windows 电脑配置低能本地跑吗？', 86, iso(14), 'lead', '工具名已置顶在评论区第一条，Windows 核显也能跑，明天出一期 60 秒保姆级安装视频～'],
      ['demo_c2', 'demo_w1', demoWorks[0].title, '阿林做设计', '能不能测评一下它和 Gamma、Kimi PPT 的对比？到底哪个排版最稳', 54, iso(12), 'question', '好选题！我把这三款拿同一份大纲盲测一下，下期直接出对比表格。'],
      ['demo_c3', 'demo_w2', demoWorks[1].title, '键盘侠007', '又在吹，实际写代码还不是一堆报错，纯属标题党', 19, iso(20), 'debate', '实测确实在复杂重构上还有短板（视频第45秒有演示翻车片段），你平时主要写什么语言？我下期拿真实仓库测。'],
      ['demo_c4', 'demo_w3', demoWorks[2].title, '产品经理老周', '终于听懂 MCP 了！那它和以前的 Function Calling 到底差在哪？', 73, iso(70), 'question', '一句话总结：Function Calling 是每家自己造充电口，MCP 是统一 Type-C 标准。下期画张图把两者拆透！'],
    ];
    const insertComment = this.db.prepare(`
      INSERT OR REPLACE INTO comments (
        comment_id, aweme_id, work_title, author_name, content, digg_count,
        create_time, bucket, reply_draft, replied, is_demo, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?)
    `);
    for (const c of demoComments) {
      insertComment.run(...c, now.toISOString());
    }

    const insertBench = this.db.prepare(`
      INSERT OR REPLACE INTO benchmarks (
        nickname, sec_uid, profile_url, niche_tag, follower_count, median_digg, last_scanned_at, notes, is_demo
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);
    insertBench.run(
      'AI工具实测研究所（示例）', 'demo_sec_1', 'https://www.douyin.com/user/demo-ai-lab',
      'AI工具', 286000, 1800, iso(6), '强在“前3秒对比冲击 + 收藏型清单”'
    );
    const benchRow = this.db.prepare("SELECT id FROM benchmarks WHERE profile_url = 'https://www.douyin.com/user/demo-ai-lab'").get();
    if (benchRow) {
      const insertBV = this.db.prepare(`
        INSERT OR REPLACE INTO benchmark_videos (
          aweme_id, benchmark_id, title, publish_time, digg_count, comment_count,
          collect_count, share_count, boom_ratio, video_url, hook_notes, is_demo
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
      `);
      insertBV.run(
        'demo_bv1', benchRow.id, '2026热门5个免费本地AI神器，第3个直接省掉每年2000块会员费',
        iso(40), 11200, 940, 18600, 2400, 6.22, 'https://www.douyin.com/video/demo_bv1',
        '反差痛点（省2000元）+ 悬念留钩（第3个最狠），收藏/点赞比高达 1.66'
      );
    }

    this.db.prepare(`
      INSERT INTO reviews (aweme_id, work_title, diagnosis_summary, hook_analysis, multimodal_notes, action_items, score, created_at, is_demo)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
    `).run(
      'demo_w1',
      demoWorks[0].title,
      '收藏率高达 7.0%（远超 AI 工具赛道 3% 基准），推荐页自然流占比 76%，搜索长尾“AI做PPT”占 16%。',
      '前 3 秒用“省掉会员费 + 3分钟直出”切中痛点，5秒完播 64.2% 表现优秀。',
      '【示例多模态观察】第 18-32 秒录屏鼠标移动过慢且未放大局部按钮，导致中段流失。',
      '1. 下期直接接评论区高频问题出《Windows 核显 60 秒保姆级安装》；2. 录屏演示统一加 1.5x 局部放大与高亮框。',
      86,
      iso(10)
    );

    const insertTopic = this.db.prepare(`
      INSERT INTO topics (title, category, source, hook_draft, script_outline, hashtags, status, precheck_score, precheck_notes, created_at, updated_at, is_demo)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);
    insertTopic.run(
      '完全断网也能跑！本地开源AI查Excel错账实测，财务敏感表不用上传云端',
      'AI工具', '他人爆款拆解',
      '千万别把公司财务表随便传网页AI！教你装个完全离线的本地表格核对神器，断网10秒揪出错账！',
      '0-3s 安全痛点警示 -> 3-25s 拔掉网线实测查错账 -> 25-45s 一键安装配置说明 -> 45-55s 引导收藏',
      '#AI工具 #AI办公 #Excel技巧 #本地部署',
      'scripting', 94, '精准承接竞品评论区隐私痛点，无高危限流词', iso(3), iso(2)
    );
  }

  clearDemoData() {
    this.db.exec(`
      DELETE FROM works WHERE is_demo = 1;
      DELETE FROM external_breakdowns WHERE is_demo = 1;
      DELETE FROM comments WHERE is_demo = 1;
      DELETE FROM benchmark_videos WHERE is_demo = 1;
      DELETE FROM benchmarks WHERE is_demo = 1;
      DELETE FROM reviews WHERE is_demo = 1;
      DELETE FROM topics WHERE is_demo = 1;
    `);
  }

  upsertWorks(items) {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(`
      INSERT INTO works (
        aweme_id, title, category, publish_time, duration_sec, play_count, digg_count,
        comment_count, collect_count, share_count, finish_rate, five_sec_rate,
        avg_watch_sec, new_followers, official_trend_json, traffic_source_json,
        retention_curve_json, search_keywords_json, cover_url, is_demo, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
      ON CONFLICT(aweme_id) DO UPDATE SET
        title = excluded.title,
        play_count = excluded.play_count,
        digg_count = excluded.digg_count,
        comment_count = excluded.comment_count,
        collect_count = excluded.collect_count,
        share_count = excluded.share_count,
        finish_rate = CASE WHEN excluded.finish_rate > 0 THEN excluded.finish_rate ELSE works.finish_rate END,
        five_sec_rate = CASE WHEN excluded.five_sec_rate > 0 THEN excluded.five_sec_rate ELSE works.five_sec_rate END,
        avg_watch_sec = CASE WHEN excluded.avg_watch_sec > 0 THEN excluded.avg_watch_sec ELSE works.avg_watch_sec END,
        new_followers = CASE WHEN excluded.new_followers > 0 THEN excluded.new_followers ELSE works.new_followers END,
        official_trend_json = CASE WHEN excluded.official_trend_json != '[]' THEN excluded.official_trend_json ELSE works.official_trend_json END,
        traffic_source_json = CASE WHEN excluded.traffic_source_json != '[]' THEN excluded.traffic_source_json ELSE works.traffic_source_json END,
        retention_curve_json = CASE WHEN excluded.retention_curve_json != '[]' THEN excluded.retention_curve_json ELSE works.retention_curve_json END,
        search_keywords_json = CASE WHEN excluded.search_keywords_json != '{}' THEN excluded.search_keywords_json ELSE works.search_keywords_json END,
        cover_url = CASE WHEN excluded.cover_url != '' THEN excluded.cover_url ELSE works.cover_url END,
        is_demo = 0,
        updated_at = excluded.updated_at
    `);

    const cleanTruncated = this.db.prepare(
      "DELETE FROM works WHERE aweme_id LIKE ? AND aweme_id != ? AND aweme_id LIKE '%000'"
    );
    const migrateReviews = this.db.prepare(
      "UPDATE reviews SET aweme_id = ? WHERE aweme_id LIKE ? AND aweme_id != ? AND aweme_id LIKE '%000'"
    );

    for (const item of items) {
      const idStr = String(item.aweme_id);
      if (idStr.length >= 18 && !idStr.endsWith('000')) {
        const prefix = `${idStr.slice(0, 15)}%`;
        migrateReviews.run(idStr, prefix, idStr);
        cleanTruncated.run(prefix, idStr);
      }
      const pubTime = item.publish_time || now;
      const trendStr = Array.isArray(item.official_trend)
        ? JSON.stringify(item.official_trend)
        : (item.official_trend_json || '[]');
      const sourceStr = Array.isArray(item.traffic_source)
        ? JSON.stringify(item.traffic_source)
        : (item.traffic_source_json || '[]');
      const retentionStr = Array.isArray(item.retention_curve)
        ? JSON.stringify(item.retention_curve)
        : (item.retention_curve_json || '[]');
      const hasSearchKw = item.search_keywords && typeof item.search_keywords === 'object'
        && ((item.search_keywords.show_from?.length || 0) > 0 || (item.search_keywords.inspire_search?.length || 0) > 0);
      const searchKwStr = hasSearchKw
        ? JSON.stringify(item.search_keywords)
        : (item.search_keywords_json || '{}');

      stmt.run(
        String(item.aweme_id),
        String(item.title || '未命名作品'),
        item.category || 'AI工具',
        pubTime,
        Number(item.duration_sec || 0),
        Number(item.play_count || 0),
        Number(item.digg_count || 0),
        Number(item.comment_count || 0),
        Number(item.collect_count || 0),
        Number(item.share_count || 0),
        Number(item.finish_rate || 0),
        Number(item.five_sec_rate || 0),
        Number(item.avg_watch_sec || 0),
        Number(item.new_followers || 0),
        trendStr,
        sourceStr,
        retentionStr,
        searchKwStr,
        String(item.cover_url || ''),
        now
      );
    }
    return items.length;
  }

  markCommentAction(commentId, { reply_draft, replied, pinned } = {}) {
    const now = new Date().toISOString();
    const row = this.db.prepare('SELECT * FROM comments WHERE comment_id = ?').get(String(commentId));
    if (!row) return null;
    const nextDraft = reply_draft !== undefined ? String(reply_draft) : (row.reply_draft || '');
    const nextReplied = replied !== undefined ? (replied ? 1 : 0) : Number(row.replied || 0);
    const nextPinned = pinned !== undefined ? (pinned ? 1 : 0) : Number(row.pinned || 0);
    this.db.prepare('UPDATE comments SET reply_draft = ?, replied = ?, pinned = ?, updated_at = ? WHERE comment_id = ?')
      .run(nextDraft, nextReplied, nextPinned, now, String(commentId));
    return this.db.prepare('SELECT * FROM comments WHERE comment_id = ?').get(String(commentId));
  }

  updateWorkMedia(awemeId, { local_video_path, media_qa } = {}) {
    const now = new Date().toISOString();
    const row = this.db.prepare('SELECT local_video_path, media_qa_json FROM works WHERE aweme_id = ?').get(String(awemeId));
    if (!row) return null;
    const nextPath = local_video_path !== undefined ? String(local_video_path) : (row.local_video_path || '');
    const nextQa = media_qa !== undefined
      ? (typeof media_qa === 'string' ? media_qa : JSON.stringify(media_qa))
      : (row.media_qa_json || '{}');
    this.db.prepare('UPDATE works SET local_video_path = ?, media_qa_json = ?, updated_at = ? WHERE aweme_id = ?')
      .run(nextPath, nextQa, now, String(awemeId));
    return this.db.prepare('SELECT * FROM works WHERE aweme_id = ?').get(String(awemeId));
  }

  upsertExternalBreakdown(item) {
    const now = new Date().toISOString();
    const awemeId = String(item.aweme_id || `ext_${Date.now()}`);
    const topCommentsStr = Array.isArray(item.top_comments)
      ? JSON.stringify(item.top_comments)
      : (item.top_comments_json || '[]');
    const metricsStr = item.auto_metrics
      ? JSON.stringify(item.auto_metrics)
      : (item.auto_metrics_json || '{}');

    this.db.prepare(`
      INSERT INTO external_breakdowns (
        aweme_id, source_url, author_name, author_followers, title, category, publish_time,
        duration_sec, digg_count, comment_count, collect_count, share_count, hashtags,
        top_comments_json, auto_metrics_json, hook_breakdown, structure_breakdown, my_adaptation_plan,
        transcript, transcript_source, video_download_url, subtitle_url,
        is_demo, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
      ON CONFLICT(aweme_id) DO UPDATE SET
        source_url = CASE WHEN excluded.source_url != '' THEN excluded.source_url ELSE external_breakdowns.source_url END,
        author_name = CASE WHEN excluded.author_name != '' THEN excluded.author_name ELSE external_breakdowns.author_name END,
        author_followers = CASE WHEN excluded.author_followers > 0 THEN excluded.author_followers ELSE external_breakdowns.author_followers END,
        title = CASE WHEN excluded.title != '' THEN excluded.title ELSE external_breakdowns.title END,
        digg_count = CASE WHEN excluded.digg_count > 0 THEN excluded.digg_count ELSE external_breakdowns.digg_count END,
        comment_count = CASE WHEN excluded.comment_count > 0 THEN excluded.comment_count ELSE external_breakdowns.comment_count END,
        collect_count = CASE WHEN excluded.collect_count > 0 THEN excluded.collect_count ELSE external_breakdowns.collect_count END,
        share_count = CASE WHEN excluded.share_count > 0 THEN excluded.share_count ELSE external_breakdowns.share_count END,
        hashtags = CASE WHEN excluded.hashtags != '' THEN excluded.hashtags ELSE external_breakdowns.hashtags END,
        top_comments_json = CASE WHEN excluded.top_comments_json != '[]' THEN excluded.top_comments_json ELSE external_breakdowns.top_comments_json END,
        auto_metrics_json = CASE WHEN excluded.auto_metrics_json != '{}' THEN excluded.auto_metrics_json ELSE external_breakdowns.auto_metrics_json END,
        hook_breakdown = CASE WHEN excluded.hook_breakdown != '' THEN excluded.hook_breakdown ELSE external_breakdowns.hook_breakdown END,
        structure_breakdown = CASE WHEN excluded.structure_breakdown != '' THEN excluded.structure_breakdown ELSE external_breakdowns.structure_breakdown END,
        my_adaptation_plan = CASE WHEN excluded.my_adaptation_plan != '' THEN excluded.my_adaptation_plan ELSE external_breakdowns.my_adaptation_plan END,
        transcript = CASE WHEN excluded.transcript != '' THEN excluded.transcript ELSE external_breakdowns.transcript END,
        transcript_source = CASE WHEN excluded.transcript_source != '' THEN excluded.transcript_source ELSE external_breakdowns.transcript_source END,
        video_download_url = CASE WHEN excluded.video_download_url != '' THEN excluded.video_download_url ELSE external_breakdowns.video_download_url END,
        subtitle_url = CASE WHEN excluded.subtitle_url != '' THEN excluded.subtitle_url ELSE external_breakdowns.subtitle_url END,
        is_demo = 0,
        updated_at = excluded.updated_at
    `).run(
      awemeId,
      String(item.source_url || ''),
      String(item.author_name || '未知创作者'),
      Number(item.author_followers || 0),
      String(item.title || '未提取到标题'),
      String(item.category || 'AI工具'),
      String(item.publish_time || ''),
      Number(item.duration_sec || 0),
      Number(item.digg_count || 0),
      Number(item.comment_count || 0),
      Number(item.collect_count || 0),
      Number(item.share_count || 0),
      String(item.hashtags || ''),
      topCommentsStr,
      metricsStr,
      String(item.hook_breakdown || ''),
      String(item.structure_breakdown || ''),
      String(item.my_adaptation_plan || ''),
      String(item.transcript || ''),
      String(item.transcript_source || ''),
      String(item.video_download_url || ''),
      String(item.subtitle_url || ''),
      now,
      now
    );

    return this.db.prepare('SELECT * FROM external_breakdowns WHERE aweme_id = ?').get(awemeId);
  }

  deleteExternalBreakdown(id) {
    this.db.prepare('DELETE FROM external_breakdowns WHERE id = ?').run(Number(id));
  }

  upsertComments(items) {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(`
      INSERT INTO comments (
        comment_id, aweme_id, work_title, author_name, content, digg_count,
        create_time, bucket, reply_draft, replied, is_demo, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
      ON CONFLICT(comment_id) DO UPDATE SET
        digg_count = excluded.digg_count,
        bucket = CASE WHEN comments.bucket = 'normal' THEN excluded.bucket ELSE comments.bucket END,
        updated_at = excluded.updated_at
    `);
    for (const c of items) {
      stmt.run(
        String(c.comment_id),
        String(c.aweme_id || ''),
        String(c.work_title || ''),
        String(c.author_name || '抖音用户'),
        String(c.content || ''),
        Number(c.digg_count || 0),
        c.create_time || now,
        c.bucket || 'normal',
        String(c.reply_draft || ''),
        c.replied ? 1 : 0,
        now
      );
    }
    return items.length;
  }

  markCommentAction(commentId, { reply_draft, replied, pinned } = {}) {
    const now = new Date().toISOString();
    const row = this.db.prepare('SELECT * FROM comments WHERE comment_id = ?').get(String(commentId));
    if (!row) return null;
    const nextDraft = reply_draft !== undefined ? String(reply_draft) : (row.reply_draft || '');
    const nextReplied = replied !== undefined ? (replied ? 1 : 0) : Number(row.replied || 0);
    const nextPinned = pinned !== undefined ? (pinned ? 1 : 0) : Number(row.pinned || 0);
    this.db.prepare('UPDATE comments SET reply_draft = ?, replied = ?, pinned = ?, updated_at = ? WHERE comment_id = ?')
      .run(nextDraft, nextReplied, nextPinned, now, String(commentId));
    return this.db.prepare('SELECT * FROM comments WHERE comment_id = ?').get(String(commentId));
  }

  updateWorkMedia(awemeId, { local_video_path, media_qa } = {}) {
    const now = new Date().toISOString();
    const row = this.db.prepare('SELECT local_video_path, media_qa_json FROM works WHERE aweme_id = ?').get(String(awemeId));
    if (!row) return null;
    const nextPath = local_video_path !== undefined ? String(local_video_path) : (row.local_video_path || '');
    const nextQa = media_qa !== undefined
      ? (typeof media_qa === 'string' ? media_qa : JSON.stringify(media_qa))
      : (row.media_qa_json || '{}');
    this.db.prepare('UPDATE works SET local_video_path = ?, media_qa_json = ?, updated_at = ? WHERE aweme_id = ?')
      .run(nextPath, nextQa, now, String(awemeId));
    return this.db.prepare('SELECT * FROM works WHERE aweme_id = ?').get(String(awemeId));
  }

  updateCommentBucket(commentId, bucket, replyDraft) {
    const now = new Date().toISOString();
    if (typeof replyDraft === 'string') {
      this.db.prepare('UPDATE comments SET bucket = ?, reply_draft = ?, updated_at = ? WHERE comment_id = ?')
        .run(bucket, replyDraft, now, commentId);
    } else {
      this.db.prepare('UPDATE comments SET bucket = ?, updated_at = ? WHERE comment_id = ?')
        .run(bucket, now, commentId);
    }
  }

  addBenchmark({ nickname, profile_url, niche_tag = 'AI工具', notes = '' }) {
    this.db.prepare(`
      INSERT INTO benchmarks (nickname, profile_url, niche_tag, notes, is_demo)
      VALUES (?, ?, ?, ?, 0)
      ON CONFLICT(profile_url) DO UPDATE SET
        nickname = excluded.nickname,
        niche_tag = excluded.niche_tag,
        notes = excluded.notes,
        is_demo = 0
    `).run(nickname, profile_url, niche_tag, notes);
    return this.db.prepare('SELECT * FROM benchmarks WHERE profile_url = ?').get(profile_url);
  }

  deleteBenchmark(id) {
    this.db.prepare('DELETE FROM benchmarks WHERE id = ?').run(Number(id));
  }

  saveBenchmarkScan(benchmarkId, { nickname, sec_uid, follower_count, videos }) {
    const now = new Date().toISOString();
    const diggs = videos.map((v) => Number(v.digg_count || 0)).sort((a, b) => a - b);
    const median = diggs.length ? diggs[Math.floor(diggs.length / 2)] : 1;
    const safeMedian = Math.max(median, 1);

    this.db.prepare(`
      UPDATE benchmarks SET
        nickname = CASE WHEN ? != '' THEN ? ELSE nickname END,
        sec_uid = CASE WHEN ? != '' THEN ? ELSE sec_uid END,
        follower_count = CASE WHEN ? > 0 THEN ? ELSE follower_count END,
        median_digg = ?,
        last_scanned_at = ?,
        is_demo = 0
      WHERE id = ?
    `).run(
      nickname || '', nickname || '',
      sec_uid || '', sec_uid || '',
      Number(follower_count || 0), Number(follower_count || 0),
      median, now, Number(benchmarkId)
    );

    const insertV = this.db.prepare(`
      INSERT OR REPLACE INTO benchmark_videos (
        aweme_id, benchmark_id, title, publish_time, digg_count, comment_count,
        collect_count, share_count, boom_ratio, video_url, hook_notes, is_demo
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
    `);
    for (const v of videos) {
      const ratio = Math.round((Number(v.digg_count || 0) / safeMedian) * 100) / 100;
      insertV.run(
        String(v.aweme_id),
        Number(benchmarkId),
        String(v.title || '无标题'),
        String(v.publish_time || ''),
        Number(v.digg_count || 0),
        Number(v.comment_count || 0),
        Number(v.collect_count || 0),
        Number(v.share_count || 0),
        ratio,
        String(v.video_url || ''),
        String(v.hook_notes || '')
      );
    }
    return { median_digg: median, video_count: videos.length };
  }

  saveReview({ aweme_id = '', work_title, diagnosis_summary, hook_analysis = '', multimodal_notes = '', action_items = '', score = 0 }) {
    const now = new Date().toISOString();
    const res = this.db.prepare(`
      INSERT INTO reviews (aweme_id, work_title, diagnosis_summary, hook_analysis, multimodal_notes, action_items, score, created_at, is_demo)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)
    `).run(aweme_id, work_title, diagnosis_summary, hook_analysis, multimodal_notes, action_items, Number(score || 0), now);
    return { id: Number(res.lastInsertRowid), created_at: now };
  }

  deleteReview(id) {
    this.db.prepare('DELETE FROM reviews WHERE id = ?').run(Number(id));
  }

  upsertTopic(topic) {
    const now = new Date().toISOString();
    if (topic.id) {
      this.db.prepare(`
        UPDATE topics SET
          title = ?, category = ?, source = ?, hook_draft = ?, script_outline = ?,
          hashtags = ?, status = ?, precheck_score = ?, precheck_notes = ?,
          video_path = ?, schedule_time = ?, publish_status = ?, updated_at = ?, is_demo = 0
        WHERE id = ?
      `).run(
        topic.title, topic.category || 'AI工具', topic.source || '人工',
        topic.hook_draft || '', topic.script_outline || '',
        topic.hashtags || '#AI工具 #人工智能', topic.status || 'idea',
        Number(topic.precheck_score || 0), topic.precheck_notes || '',
        String(topic.video_path || ''), String(topic.schedule_time || ''),
        String(topic.publish_status || ''), now, Number(topic.id)
      );
      return { id: Number(topic.id) };
    }
    const res = this.db.prepare(`
      INSERT INTO topics (title, category, source, hook_draft, script_outline, hashtags, status, precheck_score, precheck_notes, video_path, schedule_time, publish_status, created_at, updated_at, is_demo)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
    `).run(
      topic.title, topic.category || 'AI工具', topic.source || '人工',
      topic.hook_draft || '', topic.script_outline || '',
      topic.hashtags || '#AI工具 #人工智能', topic.status || 'idea',
      Number(topic.precheck_score || 0), topic.precheck_notes || '',
      String(topic.video_path || ''), String(topic.schedule_time || ''),
      String(topic.publish_status || ''), now, now
    );
    return { id: Number(res.lastInsertRowid) };
  }

  updateTopicPublishStatus(id, publishStatus, status) {
    const now = new Date().toISOString();
    if (status) {
      this.db.prepare('UPDATE topics SET publish_status = ?, status = ?, updated_at = ? WHERE id = ?')
        .run(String(publishStatus), String(status), now, Number(id));
    } else {
      this.db.prepare('UPDATE topics SET publish_status = ?, updated_at = ? WHERE id = ?')
        .run(String(publishStatus), now, Number(id));
    }
  }

  deleteTopic(id) {
    this.db.prepare('DELETE FROM topics WHERE id = ?').run(Number(id));
  }

  updateTopicScriptExport(id, { hook_draft, script_outline, export_dir, status = 'scripting' }) {
    const now = new Date().toISOString();
    this.db.prepare('UPDATE topics SET hook_draft = ?, script_outline = ?, export_dir = ?, status = ?, updated_at = ? WHERE id = ?')
      .run(String(hook_draft || ''), String(script_outline || ''), String(export_dir || ''), String(status), now, Number(id));
    return this.db.prepare('SELECT * FROM topics WHERE id = ?').get(Number(id));
  }

  getDashboardState() {
    const rawWorks = this.db.prepare('SELECT * FROM works ORDER BY publish_time DESC LIMIT 50').all();
    const works = rawWorks.map((w) => {
      const sk = safeParseJson(w.search_keywords_json, {});
      return {
        ...w,
        official_trend: safeParseJson(w.official_trend_json, []),
        traffic_source: safeParseJson(w.traffic_source_json, []),
        retention_curve: safeParseJson(w.retention_curve_json, []),
        search_keywords: {
          show_from: Array.isArray(sk?.show_from) ? sk.show_from : [],
          inspire_search: Array.isArray(sk?.inspire_search) ? sk.inspire_search : [],
        },
        media_qa: safeParseJson(w.media_qa_json, null),
      };
    });

    const rawExternal = this.db.prepare('SELECT * FROM external_breakdowns ORDER BY updated_at DESC LIMIT 60').all();
    const externalBreakdowns = rawExternal.map((e) => ({
      ...e,
      top_comments: safeParseJson(e.top_comments_json, []),
      auto_metrics: safeParseJson(e.auto_metrics_json, {}),
    }));

    const comments = this.db.prepare('SELECT * FROM comments ORDER BY digg_count DESC, create_time DESC LIMIT 120').all();
    const benchmarks = this.db.prepare('SELECT * FROM benchmarks ORDER BY id DESC').all();
    const benchmarkVideos = this.db.prepare('SELECT * FROM benchmark_videos ORDER BY boom_ratio DESC, digg_count DESC LIMIT 120').all();
    const reviews = this.db.prepare('SELECT * FROM reviews ORDER BY created_at DESC LIMIT 50').all();
    const topics = this.db.prepare('SELECT * FROM topics ORDER BY updated_at DESC LIMIT 80').all();

    return {
      dbPath: this.dbPath,
      hasDemoData: this.hasDemoData(),
      hasRealData: this.hasAnyRealData(),
      works,
      externalBreakdowns,
      comments,
      benchmarks,
      benchmarkVideos,
      reviews,
      topics,
    };
  }
}

function safeParseJson(str, fallback) {
  if (!str) return fallback;
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}
