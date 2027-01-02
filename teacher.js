/**
 * =========================================================
 * JIEDEEDU - TEACHER PRESENTATION STUDIO (teacher.js)
 * Blank / HSK-Basic / HSK01-HSK06 slide builder, live
 * fullscreen stage, pen drawing canvas & typed notes.
 * =========================================================
 */
(function () {
  'use strict';

  const TEMPLATE_CATALOG = [
    {
      level: 'Raw',
      code: 'Blank / Raw',
      title: 'Start from Scratch',
      description: 'Clean blank slide canvas ready for any custom Mandarin lesson.',
      accentTheme: 'warm-paper'
    },
    {
      level: 'HSK-Basic',
      code: 'HSK-Basic',
      title: 'Pinyin, Tones & Starter Greetings',
      description: '5 slides covering 4 tones, survival greetings, numbers 1-10, and drill.',
      accentTheme: 'jade-studio'
    },
    {
      level: 'HSK01',
      code: 'HSK 01',
      title: 'Everyday Introductions & Ordering',
      description: '5 slides with HSK 1 vocabulary, cafe dialogue, grammar (是/有/吗) & speaking.',
      accentTheme: 'classic-crimson'
    },
    {
      level: 'HSK02',
      code: 'HSK 02',
      title: 'Daily Plans & Comparisons',
      description: '5 slides with HSK 2 connectors (因为/所以, 比), dialogue & pair prompt.',
      accentTheme: 'cobalt-ink'
    },
    {
      level: 'HSK03',
      code: 'HSK 03',
      title: 'Study Habits & 环境/变化',
      description: '5 slides featuring 把 sentences, 越来越 patterns, dialogue & discussion.',
      accentTheme: 'jade-studio'
    },
    {
      level: 'HSK04',
      code: 'HSK 04',
      title: 'Workplace, Society & Discourse',
      description: '5 slides covering HSK 4 collocations, interview role-play & 不仅……而且…….',
      accentTheme: 'cobalt-ink'
    },
    {
      level: 'HSK05',
      code: 'HSK 05',
      title: 'Idioms (成语) & Commentary',
      description: '4 slides for intermediate-advanced reading, idioms, and structured commentary.',
      accentTheme: 'classic-crimson'
    },
    {
      level: 'HSK06',
      code: 'HSK 06',
      title: 'Mastery Rhetoric & Seminar',
      description: '4 slides for nuanced expression analysis and seminar discussion.',
      accentTheme: 'warm-paper'
    }
  ];

  const INK_COLORS = [
    { id: 'black', label: 'Ink Black', hex: '#0f172a' },
    { id: 'red', label: 'Crimson Red', hex: '#dc2626' },
    { id: 'blue', label: 'Royal Blue', hex: '#2563eb' },
    { id: 'jade', label: 'Jade Green', hex: '#059669' },
    { id: 'amber', label: 'Amber Gold', hex: '#d97706' }
  ];

  const FONT_OPTIONS = [
    { id: 'sans', label: 'Plus Jakarta Sans', css: "'Plus Jakarta Sans', 'Inter', system-ui, sans-serif" },
    { id: 'kaiti', label: 'KaiTi (楷体)', css: "var(--font-kaiti, 'KaiTi', 'STKaiti', serif)" },
    { id: 'serif', label: 'Noto Serif SC', css: "'Noto Serif SC', Georgia, serif" },
    { id: 'mono', label: 'Monospace', css: "ui-monospace, 'SFMono-Regular', Menlo, monospace" }
  ];

  const SHAPE_OPTIONS = [
    { id: 'rect', label: 'Rectangle', icon: '▭' },
    { id: 'rounded', label: 'Rounded Box', icon: '▢' },
    { id: 'circle', label: 'Circle / Oval', icon: '◯' },
    { id: 'arrow', label: 'Arrow', icon: '➜' },
    { id: 'callout', label: 'Callout', icon: '💬' },
    { id: 'line', label: 'Line', icon: '╱' }
  ];

  const TEXT_COLORS = ['#0f172a', '#ffffff', '#b91c1c', '#0f766e', '#1d4ed8', '#d97706', '#7c3aed', '#475569'];

  function escapeHTML(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function uidShort(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function clampPct(n, min, max) {
    const val = Number(n);
    if (!Number.isFinite(val)) return min;
    return Math.min(max, Math.max(min, Number(val.toFixed(2))));
  }

  function sanitizeSlideMediaUrl(raw) {
    const clean = String(raw || '').trim();
    if (!clean) return '';
    if (/^(javascript|vbscript|file):/i.test(clean)) return '';
    if (/^data:/i.test(clean)) {
      if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(clean)) return clean;
      if (/^data:audio\/(mpeg|mp3|wav|ogg|aac|mp4);base64,/i.test(clean)) return clean;
      return '';
    }
    if (/^(https?:\/\/|\/|assets\/|blob:)/i.test(clean)) return clean;
    if (!clean.includes(':') && /^[a-z0-9._\-/%]+$/i.test(clean)) return clean;
    return '';
  }

  function resolveSlideMediaSrc(raw) {
    const safe = sanitizeSlideMediaUrl(raw);
    if (!safe) return '';
    if (/^(data:|blob:)/i.test(safe)) return safe;
    if (window.LinguaBackend && typeof window.LinguaBackend.assetUrl === 'function') {
      try {
        const resolved = window.LinguaBackend.assetUrl(safe);
        if (resolved) return resolved;
      } catch (_) {}
    }
    return safe;
  }

  function resolveFontCss(fontId) {
    const found = FONT_OPTIONS.find((f) => f.id === fontId);
    return found ? found.css : FONT_OPTIONS[0].css;
  }

  function normalizeTemplateLevel(raw) {
    const clean = String(raw || 'Raw').trim();
    const hskMatch = clean.match(/^(?:hsk|hks)[\s_-]*0*([1-6])$/i);
    if (hskMatch && hskMatch[1]) return `HSK0${hskMatch[1]}`;
    if (/basic/i.test(clean)) return 'HSK-Basic';
    return TEMPLATE_CATALOG.some((t) => t.level === clean) ? clean : 'Raw';
  }

  function makeSlide(overrides) {
    const base = Object.assign(
      {
        id: uidShort('sl'),
        layout: 'blank',
        canvasMode: undefined,
        accentTheme: 'jade-studio',
        backgroundColor: '',
        kicker: 'Mandarin Lesson',
        heading: 'Slide Title',
        hanzi: '',
        pinyin: '',
        meaning: '',
        items: [],
        elements: undefined,
        speakerNotes: '',
        inkStrokes: [],
        typedNotes: []
      },
      overrides || {}
    );
    if (Array.isArray(base.elements)) {
      base.elements = base.elements.map((el) => Object.assign({}, el));
    }
    return base;
  }

  function buildTemplateSlides(rawLevel) {
    const level = normalizeTemplateLevel(rawLevel);
    if (level === 'Raw') {
      return [
        makeSlide({
          layout: 'blank',
          accentTheme: 'warm-paper',
          kicker: 'Custom Presentation · Slide 01',
          heading: 'New Mandarin Lesson',
          hanzi: '欢迎来到中文课堂',
          pinyin: 'Huānyíng láidào Zhōngwén kètáng',
          meaning: 'Edit this slide in the inspector on the right, or add vocabulary/dialogue slides below.',
          items: [
            { cn: '重点词汇', py: 'zhòngdiǎn cíhuì', en: 'Add key words or talking points here' }
          ],
          speakerNotes: 'Warm-up question for students before starting today’s topic.'
        })
      ];
    }

    if (level === 'HSK-Basic') {
      return [
        makeSlide({
          layout: 'cover',
          accentTheme: 'jade-studio',
          kicker: 'HSK-Basic · Starter Foundation',
          heading: 'Tones, Pinyin & Essential Greetings',
          hanzi: '你好！欢迎学中文',
          pinyin: 'Nǐ hǎo! Huānyíng xué Zhōngwén',
          meaning: 'Lesson Focus: Mastering the 4 Mandarin tones, survival greetings, and counting 1–10.',
          speakerNotes: 'Open with a 2-minute tone pitch demonstration using hand gestures.'
        }),
        makeSlide({
          layout: 'vocabulary',
          accentTheme: 'jade-studio',
          kicker: 'HSK-Basic · Four Tones Drill',
          heading: '声调练习 · The 4 Mandarin Tones',
          hanzi: 'mā · má · mǎ · mà',
          pinyin: '1st (high flat) · 2nd (rising) · 3rd (dipping) · 4th (falling)',
          meaning: 'Tone changes meaning completely — practice gliding smoothly across pitch contours.',
          items: [
            { cn: '妈 (mā)', py: '1st Tone · 55', en: 'Mother' },
            { cn: '麻 (má)', py: '2nd Tone · 35', en: 'Hemp / Numb' },
            { cn: '马 (mǎ)', py: '3rd Tone · 214', en: 'Horse' },
            { cn: '骂 (mà)', py: '4th Tone · 51', en: 'Scold' }
          ],
          speakerNotes: 'Have the whole class echo mā-má-mǎ-mà together, then cold-call 3 learners.'
        }),
        makeSlide({
          layout: 'vocabulary',
          accentTheme: 'jade-studio',
          kicker: 'HSK-Basic · Core Expressions',
          heading: '常用礼貌用语 · Polite Expressions',
          items: [
            { cn: '你好', py: 'Nǐ hǎo', en: 'Hello' },
            { cn: '谢谢你', py: 'Xièxie nǐ', en: 'Thank you' },
            { cn: '不客气', py: 'Bú kèqi', en: "You're welcome" },
            { cn: '对不起 / 没关系', py: 'Duìbuqǐ / Méi guānxi', en: 'Sorry / No problem' }
          ],
          speakerNotes: 'Point out neutral tone on xièxie and tone sandhi on bú kèqi.'
        }),
        makeSlide({
          layout: 'grammar',
          accentTheme: 'jade-studio',
          kicker: 'HSK-Basic · Numbers 1–10',
          heading: '数字与手势 · Numbers 1 to 10',
          hanzi: '一 二 三 四 五 · 六 七 八 九 十',
          pinyin: 'yī  èr  sān  sì  wǔ  ·  liù  qī  bā  jiǔ  shí',
          meaning: 'Practice finger signs for 6–10 and read phone numbers digit-by-digit.',
          items: [
            { cn: '十一点', py: 'shíyī diǎn', en: '11 o’clock' },
            { cn: '二十五', py: 'èrshí wǔ', en: '25 (two-ten-five)' }
          ],
          speakerNotes: 'Quiz students with random 2-digit numbers on the board.'
        }),
        makeSlide({
          layout: 'dialogue',
          accentTheme: 'jade-studio',
          kicker: 'HSK-Basic · Mini Role-Play',
          heading: '课堂对话 · First Meeting Dialogue',
          items: [
            { speaker: 'A (老师)', cn: '你好！请问你叫什么名字？', py: 'Nǐ hǎo! Qǐngwèn nǐ jiào shénme míngzi?', en: 'Hello! May I ask what your name is?' },
            { speaker: 'B (学生)', cn: '你好！我叫小明。谢谢！', py: 'Nǐ hǎo! Wǒ jiào Xiǎomíng. Xièxie!', en: 'Hello! My name is Xiaoming. Thank you!' }
          ],
          speakerNotes: 'Pair up students for a 60-second greeting circle.'
        })
      ];
    }

    if (level === 'HSK01') {
      return [
        makeSlide({
          layout: 'cover',
          accentTheme: 'classic-crimson',
          kicker: 'HSK 01 · Unit Lesson',
          heading: '日常交流与点餐 · Introductions & Ordering',
          hanzi: '很高兴认识你',
          pinyin: 'Hěn gāoxìng rènshi nǐ',
          meaning: 'HSK 1 Objectives: Introduce nationality & name, ask yes/no questions with 吗, and order tea or coffee.',
          speakerNotes: 'Review previous class characters briefly before introducing today’s dialogue.'
        }),
        makeSlide({
          layout: 'vocabulary',
          accentTheme: 'classic-crimson',
          kicker: 'HSK 01 · Key Vocabulary',
          heading: '生词表 · Core HSK 1 Words',
          items: [
            { cn: '认识', py: 'rènshi (v.)', en: 'to know / meet someone' },
            { cn: '高兴', py: 'gāoxìng (adj.)', en: 'happy, glad' },
            { cn: '喝茶', py: 'hē chá', en: 'to drink tea' },
            { cn: '多少 / 几', py: 'duōshao / jǐ', en: 'how much / how many' }
          ],
          speakerNotes: 'Emphasize 几 for numbers usually under 10 and 多少钱 for price.'
        }),
        makeSlide({
          layout: 'dialogue',
          accentTheme: 'classic-crimson',
          kicker: 'HSK 01 · Situation Dialogue',
          heading: '在茶馆 · At the Tea House',
          items: [
            { speaker: '服务员', cn: '你好！你想喝什么？', py: 'Nǐ hǎo! Nǐ xiǎng hē shénme?', en: 'Hello! What would you like to drink?' },
            { speaker: '安娜', cn: '我想喝一杯热茶。多少钱？', py: 'Wǒ xiǎng hē yì bēi rè chá. Duōshao qián?', en: 'I would like a cup of hot tea. How much is it?' },
            { speaker: '服务员', cn: '十五块钱。请坐！', py: 'Shíwǔ kuài qián. Qǐng zuò!', en: '15 yuan. Please have a seat!' }
          ],
          speakerNotes: 'Have students substitute 茶 with 咖啡 (kāfēi) or 水 (shuǐ).'
        }),
        makeSlide({
          layout: 'grammar',
          accentTheme: 'classic-crimson',
          kicker: 'HSK 01 · Grammar Patterns',
          heading: '核心句型 · 是 / 有 / 吗',
          hanzi: 'Subject + 是 + Noun  |  Sentence + 吗？',
          pinyin: 'Tā shì Zhōngguó rén.  /  Nǐ yǒu Zhōngwén shū ma?',
          meaning: 'Negate 是 with 不是 (bú shì), and negate 有 strictly with 没有 (méiyǒu).',
          items: [
            { cn: '他是老师吗？', py: 'Tā shì lǎoshī ma?', en: 'Is he a teacher?' },
            { cn: '我没有手机。', py: 'Wǒ méiyǒu shǒujī.', en: 'I do not have a phone.' }
          ],
          speakerNotes: 'Common error alert: remind learners never to say 不有!'
        }),
        makeSlide({
          layout: 'blank',
          accentTheme: 'classic-crimson',
          kicker: 'HSK 01 · Speaking Practice',
          heading: '口语任务 · Mini Interview',
          hanzi: '你叫什么名字？你是哪国人？你喜欢喝茶吗？',
          pinyin: 'Nǐ jiào shénme míngzi? Nǐ shì nǎ guó rén? Nǐ xǐhuan hē chá ma?',
          meaning: 'Prompt students to ask 3 questions and write classmate answers on the board.',
          speakerNotes: 'Use the Pen tool on stage to jot down student examples live.'
        })
      ];
    }

    if (level === 'HSK02') {
      return [
        makeSlide({
          layout: 'cover',
          accentTheme: 'cobalt-ink',
          kicker: 'HSK 02 · Intermediate Starter',
          heading: '周末计划与比较 · Weekend Plans & Comparisons',
          hanzi: '今天比昨天暖和多了',
          pinyin: 'Jīntiān bǐ zuótiān nuǎnhuo duō le',
          meaning: 'HSK 2 Objectives: Express cause & effect with 因为……所以…… and compare items with 比.',
          speakerNotes: 'Ask learners what they plan to do this Saturday.'
        }),
        makeSlide({
          layout: 'vocabulary',
          accentTheme: 'cobalt-ink',
          kicker: 'HSK 02 · Key Vocabulary',
          heading: '核心词汇 · High-Frequency Words',
          items: [
            { cn: '准备', py: 'zhǔnbèi (v.)', en: 'to prepare / plan to' },
            { cn: '已经', py: 'yǐjīng (adv.)', en: 'already' },
            { cn: '一起', py: 'yìqǐ (adv.)', en: 'together' },
            { cn: '意思', py: 'yìsi (n.)', en: 'meaning; interest (有意思)' }
          ],
          speakerNotes: 'Highlight placement of 已经 before the verb and 了 at the end.'
        }),
        makeSlide({
          layout: 'dialogue',
          accentTheme: 'cobalt-ink',
          kicker: 'HSK 02 · Conversation',
          heading: '周末去哪儿？ · Weekend Plans',
          items: [
            { speaker: '大卫', cn: '这个周末你准备做什么？', py: 'Zhège zhōumò nǐ zhǔnbèi zuò shénme?', en: 'What are you planning to do this weekend?' },
            { speaker: '小丽', cn: '因为天气很好，所以我准备去公园跑步。', py: 'Yīnwèi tiānqì hěn hǎo, suǒyǐ wǒ zhǔnbèi qù gōngyuán pǎobù.', en: 'Because the weather is great, I plan to go jogging in the park.' }
          ],
          speakerNotes: 'Note that Chinese keeps both 因为 and 所以 together naturally in speech.'
        }),
        makeSlide({
          layout: 'grammar',
          accentTheme: 'cobalt-ink',
          kicker: 'HSK 02 · Grammar Focus',
          heading: '比较句 · Making Comparisons with 比',
          hanzi: 'A + 比 + B + Adjective (+ 一点儿 / 多了)',
          pinyin: 'Gāotiě bǐ gōnggòng qìchē kuài duō le.',
          meaning: 'Never put 很 directly before the adjective in a simple A 比 B sentence.',
          items: [
            { cn: '坐火车比坐汽车快。', py: 'Zuò huǒchē bǐ zuò qìchē kuài.', en: 'Taking the train is faster than taking the bus.' },
            { cn: '今天比昨天冷一点儿。', py: 'Jīntiān bǐ zuótiān lěng yìdiǎnr.', en: 'Today is a bit colder than yesterday.' }
          ],
          speakerNotes: 'Draw a quick two-column comparison chart on canvas.'
        }),
        makeSlide({
          layout: 'blank',
          accentTheme: 'cobalt-ink',
          kicker: 'HSK 02 · Classroom Prompt',
          heading: '造句练习 · Build Your Sentences',
          hanzi: '1. 因为……所以……   2. ……比……',
          pinyin: 'Compare two cities, two foods, or two hobbies in pairs.',
          meaning: 'Encourage each pair to present 2 original Mandarin sentences aloud.',
          speakerNotes: 'Check tonal accuracy and sentence order.'
        })
      ];
    }

    if (level === 'HSK03') {
      return [
        makeSlide({
          layout: 'cover',
          accentTheme: 'jade-studio',
          kicker: 'HSK 03 · Pre-Intermediate',
          heading: '学习习惯与变化 · Habits, Actions & Change',
          hanzi: '把书放在桌子上',
          pinyin: 'Bǎ shū fàng zài zhuōzi shàng',
          meaning: 'HSK 3 Objectives: Use 把 sentences for object placement/result and describe gradual change with 越来越.',
          speakerNotes: 'Warm up with 3 objects on the teacher’s desk.'
        }),
        makeSlide({
          layout: 'vocabulary',
          accentTheme: 'jade-studio',
          kicker: 'HSK 03 · Core Lexicon',
          heading: '重点生词 · Vocabulary Bank',
          items: [
            { cn: '决定', py: 'juédìng (v./n.)', en: 'to decide / decision' },
            { cn: '认真', py: 'rènzhēn (adj.)', en: 'earnest, conscientious' },
            { cn: '变化', py: 'biànhuà (n./v.)', en: 'change, transformation' },
            { cn: '环境', py: 'huánjìng (n.)', en: 'environment, surroundings' }
          ],
          speakerNotes: 'Compare 认真学习 vs 努力学习.'
        }),
        makeSlide({
          layout: 'dialogue',
          accentTheme: 'jade-studio',
          kicker: 'HSK 03 · Campus Dialogue',
          heading: '图书馆复习 · Library Study Session',
          items: [
            { speaker: '林林', cn: '你的中文说得越来越流利了！', py: 'Nǐ de Zhōngwén shuō de yuèláiyuè liúlì le!', en: 'Your Chinese is getting more and more fluent!' },
            { speaker: '马克', cn: '谢谢！我每天都把新词复习一遍。', py: 'Xièxie! Wǒ měitiān dōu bǎ xīncí fùxí yí biàn.', en: 'Thanks! Every day I review the new words once.' }
          ],
          speakerNotes: 'Point out the verb + 得 degree complement before 越来越流利.'
        }),
        makeSlide({
          layout: 'grammar',
          accentTheme: 'jade-studio',
          kicker: 'HSK 03 · Grammar Structure',
          heading: '把字句 · The 把 Disposal Pattern',
          hanzi: 'Subject + 把 + Definite Object + Verb + Result/Location',
          pinyin: 'Qǐng bǎ mén guān shàng.  |  Tā bǎ zuòyè xiě wán le.',
          meaning: 'The object after 把 must be specific or known, and the verb needs a result, direction, or 了.',
          items: [
            { cn: '越来越 + Adj', py: 'yuèláiyuè hǎo', en: 'more and more ... (no 很 needed)' },
            { cn: '把……忘在……', py: 'bǎ yàoshi wàng zài jiā lǐ le', en: 'left the keys at home' }
          ],
          speakerNotes: 'Circle the result complement after the verb on screen.'
        }),
        makeSlide({
          layout: 'blank',
          accentTheme: 'jade-studio',
          kicker: 'HSK 03 · Discussion Task',
          heading: '讨论话题 · Reflecting on Progress',
          hanzi: '最近你的生活有什么变化？',
          pinyin: 'Zuìjìn nǐ de shēnghuó yǒu shénme biànhuà?',
          meaning: 'Share 2 things that are becoming 越来越…… in your city or daily routine.',
          speakerNotes: 'Collect student ideas in a live typed sticky note on the slide.'
        })
      ];
    }

    if (level === 'HSK04') {
      return [
        makeSlide({
          layout: 'cover',
          accentTheme: 'cobalt-ink',
          kicker: 'HSK 04 · Upper-Intermediate',
          heading: '职场沟通与积累 · Workplace & Discourse',
          hanzi: '不仅要积累经验，而且要善于交流',
          pinyin: 'Bùjǐn yào jīlěi jīngyàn, érqiě yào shànyú jiāoliú',
          meaning: 'HSK 4 Objectives: Use formal workplace collocations and compound clauses (不仅……而且……, 无论……都……).',
          speakerNotes: 'Bridge casual HSK 3 speech into formal HSK 4 workplace register.'
        }),
        makeSlide({
          layout: 'vocabulary',
          accentTheme: 'cobalt-ink',
          kicker: 'HSK 04 · Collocations',
          heading: '高频搭配 · High-Frequency Collocations',
          items: [
            { cn: '积累经验', py: 'jīlěi jīngyàn', en: 'accumulate experience' },
            { cn: '负责项目', py: 'fùzé xiàngmù', en: 'be in charge of a project' },
            { cn: '提高效率', py: 'tígāo xiàolǜ', en: 'improve efficiency' },
            { cn: '互相交流', py: 'hùxiāng jiāoliú', en: 'exchange / communicate mutually' }
          ],
          speakerNotes: 'Drill verb-object pairs rather than isolated single words.'
        }),
        makeSlide({
          layout: 'dialogue',
          accentTheme: 'cobalt-ink',
          kicker: 'HSK 04 · Interview Scenario',
          heading: '工作面试 · Job Interview Exchange',
          items: [
            { speaker: '面试官', cn: '你为什么申请这个负责国际交流的职位？', py: 'Nǐ wèishénme shēnqǐng zhège fùzé guójì jiāoliú de zhíwèi?', en: 'Why are you applying for this international communication role?' },
            { speaker: '应聘者', cn: '无论遇到什么困难，我都会认真负责，并不断积累经验。', py: 'Wúlùn yùdào shénme kùnnan, wǒ dōu huì rènzhēn fùzé, bìng búduàn jīlěi jīngyàn.', en: 'No matter what difficulties arise, I stay dedicated and keep building experience.' }
          ],
          speakerNotes: 'Highlight the formal connector 并 (bìng).'
        }),
        makeSlide({
          layout: 'grammar',
          accentTheme: 'cobalt-ink',
          kicker: 'HSK 04 · Complex Clauses',
          heading: '复句结构 · Compound Sentence Connectors',
          hanzi: '不仅……而且……  |  无论……都……',
          pinyin: 'bùjǐn ... érqiě ...  |  wúlùn ... dōu ...',
          meaning: 'Place 不仅 after the subject when both clauses share the same subject; before the subject if subjects differ.',
          items: [
            { cn: '她不仅会说中文，而且写得很好。', py: 'Tā bùjǐn huì shuō Zhōngwén, érqiě xiě de hěn hǎo.', en: 'Same subject: she speaks & writes well.' },
            { cn: '无论刮风还是下雨，他都坚持锻炼。', py: 'Wúlùn guāfēng háishi xiàyǔ, tā dōu jiānchí duànliàn.', en: 'Regardless of wind or rain, he exercises.' }
          ],
          speakerNotes: 'Have learners write one original interview sentence with 无论……都…….'
        }),
        makeSlide({
          layout: 'blank',
          accentTheme: 'cobalt-ink',
          kicker: 'HSK 04 · Speaking Debate',
          heading: '观点表达 · Expressing Opinions',
          hanzi: '团队合作和个人能力，哪一个更重要？',
          pinyin: 'Tuánduì hézuò hé gèrén nénglì, nǎ yí gè gèng zhòngyào?',
          meaning: 'Structure your 1-minute response using 首先 (firstly), 其次 (secondly), and 因此 (therefore).',
          speakerNotes: 'Record key student arguments directly on the slide using typed note cards.'
        })
      ];
    }

    if (level === 'HSK05') {
      return [
        makeSlide({
          layout: 'cover',
          accentTheme: 'classic-crimson',
          kicker: 'HSK 05 · Advanced Fluency',
          heading: '成语与深度阅读 · Idioms & Structured Commentary',
          hanzi: '循序渐进，水到渠成',
          pinyin: 'Xún xù jiàn jìn, shuǐ dào qú chéng',
          meaning: 'Advance step by step, and mastery follows naturally.',
          speakerNotes: 'Introduce cultural background of classical four-character idioms.'
        }),
        makeSlide({
          layout: 'vocabulary',
          accentTheme: 'classic-crimson',
          kicker: 'HSK 05 · Four-Character Idioms',
          heading: '核心成语 · Essential 成语',
          items: [
            { cn: '各抒己见', py: 'gè shū jǐ jiàn', en: 'each expresses their own view' },
            { cn: '不可思议', py: 'bù kě sī yì', en: 'inconceivable, extraordinary' },
            { cn: '显而易见', py: 'xiǎn ér yì jiàn', en: 'self-evident, obvious' },
            { cn: '坚持不懈', py: 'jiān chí bú xiè', en: 'persevere unremittingly' }
          ],
          speakerNotes: 'Model natural placement inside modern commentary sentences.'
        }),
        makeSlide({
          layout: 'grammar',
          accentTheme: 'classic-crimson',
          kicker: 'HSK 05 · Discourse Markers',
          heading: '书面表达 · Formal Connectors',
          hanzi: '之所以……是因为……  |  总而言之',
          pinyin: 'zhī suǒyǐ ... shì yīnwèi ...  |  zǒng ér yán zhī',
          meaning: 'Lead with the outcome before explaining the deeper reason.',
          speakerNotes: 'Demonstrate paragraph restructuring on the board.'
        }),
        makeSlide({
          layout: 'blank',
          accentTheme: 'classic-crimson',
          kicker: 'HSK 05 · Paragraph Synthesis',
          heading: '阅读与评述 · 90-Second Commentary',
          hanzi: '如何平衡人工智能效率与人类创造力？',
          pinyin: 'Present a balanced stance using at least two idioms.',
          meaning: 'Use the slide notes panel to capture key student expressions.',
          speakerNotes: 'Highlight strong lexical choices after each speaker.'
        })
      ];
    }

    // HSK06
    return [
      makeSlide({
        layout: 'cover',
        accentTheme: 'warm-paper',
        kicker: 'HSK 06 · Mastery Seminar',
        heading: '修辞与思辨表达 · Nuance & Seminar Rhetoric',
        hanzi: '言简意赅 · 鞭辟入里',
        pinyin: 'Yán jiǎn yì gāi · biān pì rù lǐ',
        meaning: 'Concise in wording, profound in insight.',
        speakerNotes: 'Focus on stylistic precision and register control.'
      }),
      makeSlide({
        layout: 'vocabulary',
        accentTheme: 'warm-paper',
        kicker: 'HSK 06 · Nuanced Lexicon',
        heading: '高级词汇辨析 · Near-Synonym Distinction',
        items: [
          { cn: '酝酿 vs 筹备', py: 'yùnniàng vs chóubèi', en: 'deliberate quietly vs organize preparations' },
          { cn: '倡导 vs 提倡', py: 'chàngdǎo vs tíchàng', en: 'spearhead/advocate vs encourage' },
          { cn: '潜移默化', py: 'qián yí mò huà', en: 'exert subtle, imperceptible influence' },
          { cn: '相辅相成', py: 'xiāng fǔ xiāng chéng', en: 'complement each other mutually' }
        ],
        speakerNotes: 'Compare collocation restrictions and formality nuances.'
      }),
      makeSlide({
        layout: 'grammar',
        accentTheme: 'warm-paper',
        kicker: 'HSK 06 · Rhetorical Precision',
        heading: '句式炼字 · Concise Written Style',
        hanzi: '倘若……岂非……  |  非但……反而……',
        pinyin: 'tǎngruò ... qǐfēi ...  |  fēidàn ... fǎn’ér ...',
        meaning: 'Elevate formal essays with rhetorical contrast and classical rhythm.',
        speakerNotes: 'Ask students to rewrite a conversational sentence into formal register.'
      }),
      makeSlide({
        layout: 'blank',
        accentTheme: 'warm-paper',
        kicker: 'HSK 06 · Seminar Synthesis',
        heading: '主题研讨论坛 · Open Critique',
        hanzi: '语言传承与全球化语境下的文化认同',
        pinyin: 'Synthesize 3 seminar viewpoints with live board annotations.',
        meaning: 'Annotate directly on stage during live critique.',
        speakerNotes: 'Summarize shared takeaways before concluding class.'
      })
    ];
  }

  function createStarterPresentations(ownerUid, ownerName) {
    const specs = [
      { level: 'HSK-Basic', title: 'HSK-Basic · Tones, Pinyin & Greetings', subject: 'Starter Mandarin Foundation' },
      { level: 'HSK01', title: 'HSK01 · Introductions & Tea House Dialogue', subject: 'HSK 1 Core Curriculum' },
      { level: 'HSK02', title: 'HSK02 · Weekend Plans & 比 Comparisons', subject: 'HSK 2 Core Curriculum' },
      { level: 'HSK04', title: 'HSK04 · Workplace & Compound Clauses', subject: 'HSK 4 Upper-Intermediate' }
    ];
    const nowIso = new Date().toISOString();
    return specs.map((spec, idx) => {
      const slides = buildTemplateSlides(spec.level);
      return {
        id: `tpl_${spec.level.toLowerCase().replace(/[^a-z0-9]/g, '_')}_starter`,
        title: spec.title,
        templateLevel: spec.level,
        subject: spec.subject,
        ownerUid: ownerUid || 'teacher',
        ownerName: ownerName || 'Teacher',
        slideCount: slides.length,
        slides,
        slidesJson: JSON.stringify(slides),
        createdAt: new Date(Date.now() - (idx + 1) * 60000).toISOString(),
        updatedAt: nowIso
      };
    });
  }

  const TEACHER_NAV_ITEMS = [
    { id: 'dashboard', label: 'Dashboard' },
    { id: 'classes', label: 'My Classes' },
    { id: 'progress', label: 'Student Progress' },
    { id: 'extra-exercises', label: 'Extra Exercises' },
    { id: 'student-answers', label: 'Student Answers' },
    { id: 'slides', label: 'Teaching Slides' },
    { id: 'mock-exams', label: 'Mock Exams' },
    { id: 'online', label: 'Online Class' },
    { id: 'guides', label: 'Lesson Guides' }
  ];

  const TEACHER_NAV_ICONS = {
    dashboard:
      '<svg class="teacher-nav-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7.5" height="7.5" rx="2"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="2"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="2"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="2"/></svg>',
    classes:
      '<svg class="teacher-nav-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 19.5a6.5 6.5 0 0 1 13 0"/><path d="M16 5.2a3.2 3.2 0 0 1 0 5.6"/><path d="M18.5 14a5.5 5.5 0 0 1 3 5.5"/></svg>',
    progress:
      '<svg class="teacher-nav-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5h16"/><rect x="6" y="11" width="3" height="6" rx="1"/><rect x="10.5" y="7" width="3" height="10" rx="1"/><rect x="15" y="4" width="3" height="13" rx="1"/></svg>',
    'extra-exercises':
      '<svg class="teacher-nav-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/><rect x="3" y="3" width="18" height="18" rx="3"/></svg>',
    'student-answers':
      '<svg class="teacher-nav-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H8l-4 4V5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2z"/><path d="M9 10l2 2 4-4"/></svg>',
    slides:
      '<svg class="teacher-nav-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12.5" rx="2.5"/><path d="M12 16.5V20M8.5 20h7"/></svg>',
    'mock-exams':
      '<svg class="teacher-nav-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="17" rx="2.5"/><path d="M9 4V2.5h6V4"/><path d="M8.5 11.5l2.2 2.2 4.8-4.7"/><path d="M8.5 16.5h7"/></svg>',
    online:
      '<svg class="teacher-nav-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="6" width="13.5" height="12" rx="2.5"/><path d="M16.5 10l4.5-2.5v9L16.5 14z"/></svg>',
    guides:
      '<svg class="teacher-nav-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 5.5A2.5 2.5 0 0 1 4.5 3H12v18H4.5A2.5 2.5 0 0 1 2 18.5z"/><path d="M22 5.5A2.5 2.5 0 0 0 19.5 3H12v18h7.5a2.5 2.5 0 0 0 2.5-2.5z"/></svg>'
  };

  const TEACHER_SIDEBAR_COLLAPSED_KEY = 'linguapath_teacher_sidebar_collapsed_v1';

  function readTeacherSidebarCollapsed() {
    try {
      return window.localStorage.getItem(TEACHER_SIDEBAR_COLLAPSED_KEY) === '1';
    } catch (_) {
      return false;
    }
  }

  function writeTeacherSidebarCollapsed(collapsed) {
    try {
      window.localStorage.setItem(TEACHER_SIDEBAR_COLLAPSED_KEY, collapsed ? '1' : '0');
    } catch (_) {}
  }

  function isTeachingSlidesHidden() {
    return typeof window !== 'undefined' && window.__JIEDE_HIDE_TEACHING_SLIDES__ === true;
  }

  function getVisibleTeacherNavItems() {
    if (isTeachingSlidesHidden()) {
      return TEACHER_NAV_ITEMS.filter((item) => item.id !== 'slides');
    }
    return TEACHER_NAV_ITEMS;
  }

  function resolveInitialNavFromHash() {
    try {
      const clean = String(window.location.hash || '').replace(/^#/, '').trim().toLowerCase();
      if (getVisibleTeacherNavItems().some((item) => item.id === clean)) {
        return clean;
      }
    } catch (_) {}
    return 'dashboard';
  }

  function sanitizeExternalMeetingUrl(raw) {
    const clean = String(raw || '').trim();
    if (!clean) return '';
    try {
      const parsed = new URL(clean);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.toString();
      }
    } catch (_) {}
    return '';
  }

  function resolveLessonOptionList() {
    const lessons = Array.isArray(appState.workbookLessons) ? appState.workbookLessons : [];
    const sorted = [...lessons].sort((a, b) => {
      const aHsk2 = /hsk\s*0*2/i.test(`${a.course || ''} ${a.level || ''} ${a.id || ''}`) ? 0 : 1;
      const bHsk2 = /hsk\s*0*2/i.test(`${b.course || ''} ${b.level || ''} ${b.id || ''}`) ? 0 : 1;
      if (aHsk2 !== bHsk2) return aHsk2 - bHsk2;
      return String(a.id || '').localeCompare(String(b.id || ''), undefined, { numeric: true });
    });
    return sorted;
  }

  function isPortalAdminUser(authState) {
    if (!authState || !authState.user) return false;
    const email = String(authState.user.email || authState.profile?.email || '').trim().toLowerCase();
    return Boolean(
      authState.isAdmin ||
        authState.user?.role === 'admin' ||
        authState.profile?.role === 'admin' ||
        email === 'syndkyaw@gmail.com'
    );
  }

  function normalizeGuideMatchKey(val) {
    return String(val || '').trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '');
  }

  function isSameGuideLessonId(a, b) {
    const na = normalizeGuideMatchKey(a);
    const nb = normalizeGuideMatchKey(b);
    if (!na || !nb) return false;
    return na === nb || na === `lesson${nb}` || nb === `lesson${na}`;
  }

  function resolveLessonGuidesForCurrentUser() {
    const allLessons = resolveLessonOptionList();
    if (isPortalAdminUser(appState.auth)) {
      return allLessons;
    }

    const teacherUids = new Set(
      [appState.auth?.profile?.uid, appState.auth?.user?.uid]
        .map((v) => String(v || '').trim())
        .filter(Boolean)
    );
    const assignedBatches = (appState.batches || []).filter((b) => {
      if (!b) return false;
      const bTeacherUid = String(b.teacherUid || '').trim();
      if (!bTeacherUid) return false;
      return teacherUids.size === 0 || teacherUids.has(bTeacherUid);
    });

    if (assignedBatches.length === 0) {
      return [];
    }

    return allLessons.filter((lesson) => {
      const lId = String(lesson?.id || '').trim();
      const lTitle = String(lesson?.title || '').trim().toLowerCase();
      const lCourseKey = normalizeGuideMatchKey(lesson?.course || lesson?.level || 'HSK 2');

      return assignedBatches.some((batch) => {
        const bLessonId = String(batch.lessonId || '').trim();
        const bLessonTitle = String(batch.lessonTitle || '').trim().toLowerCase();
        const bCourseKey = normalizeGuideMatchKey(batch.courseLevel || '');

        if (bLessonId) {
          return isSameGuideLessonId(lId, bLessonId);
        }
        if (bLessonTitle) {
          return Boolean(lTitle && lTitle === bLessonTitle);
        }
        // General Course / All Lessons selected on the batch
        return Boolean(bCourseKey && lCourseKey && bCourseKey === lCourseKey);
      });
    });
  }

  const appState = {
    auth: null,
    activeNav: resolveInitialNavFromHash(),
    mobileNavOpen: false,
    sidebarCollapsed: readTeacherSidebarCollapsed(),
    decks: [],
    loadingDecks: false,
    refreshingDecks: false,
    openingDeckId: '',
    decksFetchedAt: 0,
    batches: [],
    studentSummaries: [],
    loadingWorkspace: false,
    refreshingWorkspace: false,
    workspaceFetchedAt: 0,
    workbook: null,
    workbookLessons: [],
    loadingWorkbook: false,
    workbookFetchedAt: 0,
    classBatchFilter: 'all',
    classSearch: '',
    progressBatchFilter: 'all',
    progressLessonFilter: 'all',
    progressSearch: '',
    slidesLessonFilter: 'All',
    onlineSavingBatchId: null,
    guideCourseFilter: 'All',
    guideLessonId: '',
    guideSearch: '',
    guideSubTab: 'overview',
    filterLevel: 'All',
    searchQuery: '',
    activeDeckId: null,
    activeSlideIndex: 0,
    viewMode: 'library', // 'library' | 'studio'
    isPresenting: false,
    notesDrawerOpen: false,
    activeTool: 'pointer', // 'pointer' | 'pen' | 'highlighter' | 'eraser' | 'note'
    inkColor: '#dc2626',
    brushPx: 5,
    saveStatus: 'Saved',
    pendingSaveTimer: null,
    initialSeeded: false,
    selectedElementId: null,
    editingElementId: null,
    shapePickerOpen: false,
    copiedElement: null,
    undoBySlide: {},
    redoBySlide: {}
  };

  function getAuthApi() {
    return window.LinguaAuth || null;
  }

  function parseDeckSlides(deck) {
    if (Array.isArray(deck.slides) && deck.slides.length > 0) return deck.slides;
    try {
      const parsed = JSON.parse(String(deck.slidesJson || '[]'));
      if (Array.isArray(parsed) && parsed.length > 0) {
        deck.slides = parsed.map((s) => makeSlide(s));
        return deck.slides;
      }
    } catch (_) {}
    deck.slides = [makeSlide({})];
    return deck.slides;
  }

  function hydrateDeckRecord(raw) {
    const hasSlidesArray = Array.isArray(raw.slides) && raw.slides.length > 0;
    const hasSlidesJson = typeof raw.slidesJson === 'string' && raw.slidesJson.trim().length > 2;
    const isSummary = Boolean(raw.summaryOnly) && !hasSlidesArray && !hasSlidesJson;
    const deck = {
      id: String(raw.id || raw.presentationId || uidShort('deck')),
      title: String(raw.title || 'Untitled Presentation'),
      templateLevel: normalizeTemplateLevel(raw.templateLevel || raw.level || 'Raw'),
      subject: String(raw.subject || ''),
      lessonId: String(raw.lessonId || '').trim(),
      lessonTitle: String(raw.lessonTitle || '').trim(),
      linkToLessonDownload: Boolean(raw.linkToLessonDownload),
      ownerUid: String(raw.ownerUid || ''),
      ownerName: String(raw.ownerName || 'Teacher'),
      slideCount: Number(raw.slideCount ?? raw.slidesCount) || 0,
      slidesJson: isSummary ? '[]' : String(raw.slidesJson || '[]'),
      summaryOnly: isSummary,
      createdAt: String(raw.createdAt || new Date().toISOString()),
      updatedAt: String(raw.updatedAt || new Date().toISOString()),
      slides: hasSlidesArray ? raw.slides.map((s) => makeSlide(s)) : null
    };
    if (!isSummary) {
      parseDeckSlides(deck);
      deck.slideCount = deck.slides.length;
    }
    return deck;
  }

  function getActiveDeck() {
    return appState.decks.find((d) => d.id === appState.activeDeckId) || null;
  }

  function getActiveSlide() {
    const deck = getActiveDeck();
    if (!deck) return null;
    const slides = parseDeckSlides(deck);
    if (appState.activeSlideIndex < 0) appState.activeSlideIndex = 0;
    if (appState.activeSlideIndex >= slides.length) appState.activeSlideIndex = Math.max(0, slides.length - 1);
    return slides[appState.activeSlideIndex] || null;
  }

  function setSaveStatus(label, isSaving) {
    appState.saveStatus = label;
    document.querySelectorAll('[data-teacher-save-status]').forEach((el) => {
      el.textContent = label;
      el.classList.toggle('is-saving', Boolean(isSaving));
    });
  }

  async function persistDeckNow(deck, silent) {
    if (!deck) return;
    if (deck.summaryOnly) {
      // Safety guardrail: never overwrite a server deck from an unhydrated summary stub
      return;
    }
    const api = getAuthApi();
    if (!api || typeof api.saveTeacherPresentation !== 'function') return;
    parseDeckSlides(deck);
    deck.slideCount = deck.slides.length;
    deck.slidesJson = JSON.stringify(deck.slides);
    deck.updatedAt = new Date().toISOString();
    setSaveStatus('Saving…', true);
    try {
      await api.saveTeacherPresentation({
        id: deck.id,
        title: deck.title,
        templateLevel: deck.templateLevel,
        subject: deck.subject,
        lessonId: deck.lessonId || '',
        lessonTitle: deck.lessonTitle || '',
        linkToLessonDownload: Boolean(deck.linkToLessonDownload && deck.lessonId),
        ownerUid: deck.ownerUid,
        ownerName: deck.ownerName,
        slideCount: deck.slideCount,
        slidesJson: deck.slidesJson,
        createdAt: deck.createdAt
      });
      setSaveStatus('Saved', false);
      if (!silent && window.LinguaAuthUI?.showToast) {
        window.LinguaAuthUI.showToast('Slide deck saved.');
      }
    } catch (err) {
      setSaveStatus('Saved locally', false);
      if (!silent && window.LinguaAuthUI?.showToast) {
        window.LinguaAuthUI.showToast(err instanceof Error ? err.message : 'Save error', 'error');
      }
    }
  }

  function scheduleDeckAutosave(deck) {
    if (!deck) return;
    setSaveStatus('Unsaved changes…', true);
    if (appState.pendingSaveTimer) clearTimeout(appState.pendingSaveTimer);
    appState.pendingSaveTimer = setTimeout(() => {
      appState.pendingSaveTimer = null;
      void persistDeckNow(deck, true);
    }, 650);
  }

  const TEACHER_CACHE_TTL_MS = 60000;
  const LESSON_CACHE_STORAGE_KEY = 'linguapath_cms_lessons_v3';

  function isActiveNavUsingDecks() {
    return appState.activeNav === 'slides' || appState.activeNav === 'dashboard';
  }

  function isActiveNavUsingWorkspace() {
    return ['dashboard', 'classes', 'progress', 'online', 'guides'].includes(appState.activeNav);
  }

  function hydrateCachedPortalData() {
    const api = getAuthApi();
    let changed = false;
    if (api && typeof api.readCachedTeacherPresentations === 'function' && appState.decks.length === 0) {
      const cachedDecks = api.readCachedTeacherPresentations();
      if (Array.isArray(cachedDecks) && cachedDecks.length > 0) {
        appState.decks = cachedDecks.map(hydrateDeckRecord);
        changed = true;
      }
    }
    if (api && typeof api.readCachedTeacherWorkspace === 'function' && appState.batches.length === 0) {
      const cachedWs = api.readCachedTeacherWorkspace();
      if (cachedWs && (cachedWs.batches.length > 0 || cachedWs.studentSummaries.length > 0)) {
        appState.batches = cachedWs.batches;
        appState.studentSummaries = cachedWs.studentSummaries;
        changed = true;
      }
    }
    if (!appState.workbook) {
      try {
        const raw = localStorage.getItem(LESSON_CACHE_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.sheets && Array.isArray(parsed.sheets.Lessons)) {
            appState.workbook = parsed;
            appState.workbookLessons = parsed.sheets.Lessons;
            if (!appState.guideLessonId && appState.workbookLessons.length > 0) {
              const hsk2First = appState.workbookLessons.find((r) => /hsk\s*0*2/i.test(`${r.course || ''} ${r.level || ''} ${r.id || ''}`));
              appState.guideLessonId = String((hsk2First || appState.workbookLessons[0]).id || '');
            }
            changed = true;
          }
        }
      } catch (_) {}
    }
    return changed;
  }

  function renderRefreshStatusBadge(isRefreshing, forceAction) {
    if (isRefreshing) {
      return `<span class="teacher-inline-meta teacher-refresh-badge" role="status" aria-live="polite">Refreshing…</span>`;
    }
    if (forceAction) {
      return `<button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" data-teacher-force-refresh="${escapeHTML(forceAction)}">Refresh</button>`;
    }
    return '';
  }

  function bindForceRefreshButtons(root) {
    root.querySelectorAll('[data-teacher-force-refresh]').forEach((btn) => {
      btn.onclick = () => {
        const scope = btn.getAttribute('data-teacher-force-refresh');
        if (scope === 'decks') void loadDecksForUser({ force: true });
        else if (scope === 'workspace') void loadTeacherPortalWorkspace({ force: true });
        else if (scope === 'all') {
          void loadTeacherPortalWorkspace({ force: true });
          if (!isTeachingSlidesHidden()) void loadDecksForUser({ force: true });
          void loadCurriculumWorkbookForPortal({ force: true });
        }
      };
    });
  }

  async function ensureDeckHydrated(deck) {
    if (!deck) return null;
    if (!deck.summaryOnly && Array.isArray(deck.slides) && deck.slides.length > 0) {
      return deck;
    }
    if (!deck.summaryOnly && typeof deck.slidesJson === 'string' && deck.slidesJson.trim().length > 2) {
      parseDeckSlides(deck);
      deck.slideCount = deck.slides.length;
      return deck;
    }
    const api = getAuthApi();
    if (!api || typeof api.fetchTeacherPresentationById !== 'function') {
      return deck;
    }
    appState.openingDeckId = deck.id;
    renderRoot();
    try {
      const fullRaw = await api.fetchTeacherPresentationById(deck.id);
      if (!fullRaw) {
        throw new Error('Could not load this presentation. Please check your connection and try again.');
      }
      const hydrated = hydrateDeckRecord({ ...fullRaw, summaryOnly: false });
      const idx = appState.decks.findIndex((d) => d.id === deck.id);
      if (idx >= 0) appState.decks[idx] = hydrated;
      else appState.decks.unshift(hydrated);
      return hydrated;
    } finally {
      appState.openingDeckId = '';
      if (isActiveNavUsingDecks()) renderRoot();
    }
  }

  async function loadDecksForUser(opts) {
    const force = Boolean(opts && opts.force);
    const api = getAuthApi();
    if (!api || typeof api.fetchTeacherPresentations !== 'function') return;
    if (!force && appState.decksFetchedAt > 0 && Date.now() - appState.decksFetchedAt < TEACHER_CACHE_TTL_MS) {
      return;
    }
    const hasExisting = appState.decks.length > 0;
    if (hasExisting) {
      appState.refreshingDecks = true;
    } else {
      appState.loadingDecks = true;
    }
    if (isActiveNavUsingDecks()) renderRoot();
    try {
      // Load lightweight summary metadata first; full slides fetch on open/edit/duplicate/export
      const rows = await api.fetchTeacherPresentations({ summary: true });
      let hydrated = (rows || []).map(hydrateDeckRecord);
      if (hydrated.length === 0 && !appState.initialSeeded) {
        appState.initialSeeded = true;
        const userUid = appState.auth?.profile?.uid || appState.auth?.user?.uid || 'teacher';
        const userName = appState.auth?.profile?.username || appState.auth?.user?.displayName || 'Teacher';
        hydrated = createStarterPresentations(userUid, userName);
        for (const d of hydrated) {
          await api.saveTeacherPresentation(d).catch(() => {});
        }
      }
      // Preserve in-memory hydrated slides if timestamps match
      const memById = new Map();
      appState.decks.forEach((d) => {
        if (d && !d.summaryOnly && Array.isArray(d.slides) && d.slides.length > 0) {
          memById.set(d.id, d);
        }
      });
      appState.decks = hydrated.map((d) => {
        if (d.summaryOnly) {
          const prev = memById.get(d.id);
          if (prev && prev.updatedAt === d.updatedAt) {
            return prev;
          }
        }
        return d;
      });
      appState.decksFetchedAt = Date.now();
    } catch (_) {
      // Keep cached decks on screen if a background refresh fails
      if (!hasExisting) appState.decks = [];
    } finally {
      appState.loadingDecks = false;
      appState.refreshingDecks = false;
      if (isActiveNavUsingDecks()) renderRoot();
    }
  }

  async function loadTeacherPortalWorkspace(opts) {
    const force = Boolean(opts && opts.force);
    const api = getAuthApi();
    if (!api || typeof api.fetchTeacherWorkspaceData !== 'function') return;
    if (!force && appState.workspaceFetchedAt > 0 && Date.now() - appState.workspaceFetchedAt < TEACHER_CACHE_TTL_MS) {
      return;
    }
    const hasExisting = appState.batches.length > 0 || appState.studentSummaries.length > 0;
    if (hasExisting) {
      appState.refreshingWorkspace = true;
    } else {
      appState.loadingWorkspace = true;
    }
    if (isActiveNavUsingWorkspace()) renderRoot();
    try {
      const data = await api.fetchTeacherWorkspaceData();
      appState.batches = Array.isArray(data?.batches) ? data.batches : [];
      appState.studentSummaries = Array.isArray(data?.studentSummaries) ? data.studentSummaries : [];
      appState.workspaceFetchedAt = Date.now();
    } catch (_) {
      // Preserve cached data on temporary network failure
      if (!hasExisting) {
        appState.batches = [];
        appState.studentSummaries = [];
      }
    } finally {
      appState.loadingWorkspace = false;
      appState.refreshingWorkspace = false;
      if (isActiveNavUsingWorkspace()) renderRoot();
    }
  }

  async function loadCurriculumWorkbookForPortal(opts) {
    const force = Boolean(opts && opts.force);
    if (!force && appState.workbookFetchedAt > 0 && Date.now() - appState.workbookFetchedAt < TEACHER_CACHE_TTL_MS * 5) {
      return;
    }
    const hadCached = Boolean(appState.workbook && appState.workbookLessons.length > 0);
    appState.loadingWorkbook = !hadCached;
    try {
      let wb = null;
      const api = getAuthApi();
      if (api && typeof api.fetchContentWorkbook === 'function') {
        try {
          wb = await api.fetchContentWorkbook('lessons');
        } catch (_) {}
      }
      if (!wb || !wb.sheets) {
        try {
          const url = window.LinguaBackend?.apiUrl ? window.LinguaBackend.apiUrl('/api/lessons') : '/api/lessons';
          const res = await fetch(url);
          const ct = res && res.headers ? String(res.headers.get('content-type') || '') : '';
          if (res.ok && !/text\/html/i.test(ct)) {
            const payload = await res.json();
            if (payload && payload.sheets) wb = payload;
          }
        } catch (_) {}
      }
      if (!wb || !wb.sheets) {
        try {
          const res = await fetch('data/lessons.json');
          const ct = res && res.headers ? String(res.headers.get('content-type') || '') : '';
          if (res.ok && !/text\/html/i.test(ct)) wb = await res.json();
        } catch (_) {}
      }
      if (wb && wb.sheets) {
        appState.workbook = wb;
        const rows = Array.isArray(wb.sheets.Lessons) ? wb.sheets.Lessons : [];
        appState.workbookLessons = rows;
        appState.workbookFetchedAt = Date.now();
        try {
          localStorage.setItem(LESSON_CACHE_STORAGE_KEY, JSON.stringify(wb));
        } catch (_) {}
        if (!appState.guideLessonId && rows.length > 0) {
          const hsk2First = rows.find((r) => /hsk\s*0*2/i.test(`${r.course || ''} ${r.level || ''} ${r.id || ''}`));
          appState.guideLessonId = String((hsk2First || rows[0]).id || '');
        }
      }
    } finally {
      appState.loadingWorkbook = false;
      if (appState.activeNav === 'guides' || appState.activeNav === 'slides') {
        renderRoot();
      }
    }
  }

  async function exportDeckPdfNow(deck) {
    if (!deck) return;
    const exporter = window.LinguaSlideExporter;
    if (!exporter || typeof exporter.downloadDeckAsPdf !== 'function') {
      window.LinguaAuthUI?.showToast?.('PDF exporter is still loading. Please retry in a moment.', 'error');
      return;
    }
    try {
      const fullDeck = await ensureDeckHydrated(deck);
      if (!fullDeck) return;
      window.LinguaAuthUI?.showToast?.(`Preparing PDF export for "${fullDeck.title}"…`);
      await exporter.downloadDeckAsPdf(fullDeck, `${fullDeck.title || 'teaching-slides'}.pdf`);
      window.LinguaAuthUI?.showToast?.('Teaching Slides exported as PDF.');
    } catch (err) {
      window.LinguaAuthUI?.showToast?.(err instanceof Error ? err.message : 'PDF export failed.', 'error');
    }
  }

  async function exportDeckPptxNow(deck) {
    if (!deck) return;
    const exporter = window.LinguaSlideExporter;
    if (!exporter || typeof exporter.downloadDeckAsPptx !== 'function') {
      window.LinguaAuthUI?.showToast?.('PPTX exporter is still loading. Please retry in a moment.', 'error');
      return;
    }
    try {
      const fullDeck = await ensureDeckHydrated(deck);
      if (!fullDeck) return;
      window.LinguaAuthUI?.showToast?.(`Preparing PPTX export for "${fullDeck.title}"…`);
      await exporter.downloadDeckAsPptx(fullDeck, `${fullDeck.title || 'teaching-slides'}.pptx`);
      window.LinguaAuthUI?.showToast?.('Teaching Slides exported as PPTX.');
    } catch (err) {
      window.LinguaAuthUI?.showToast?.(err instanceof Error ? err.message : 'PPTX export failed.', 'error');
    }
  }

  async function updateDeckLessonTagAndDownload(deck, lessonIdVal, linkFlag) {
    if (!deck) return;
    const lessons = resolveLessonOptionList();
    const cleanId = String(lessonIdVal || '').trim();
    const matched = lessons.find((l) => String(l.id || '').trim() === cleanId) || null;
    if (linkFlag && !cleanId) {
      window.LinguaAuthUI?.showToast?.('Please select an HSK 2 or curriculum lesson before enabling student PDF download.', 'error');
      renderRoot();
      return;
    }
    try {
      const targetDeck = deck.summaryOnly ? await ensureDeckHydrated(deck) : deck;
      if (!targetDeck) return;
      targetDeck.lessonId = cleanId;
      targetDeck.lessonTitle = matched ? String(matched.title || matched.chineseTitle || cleanId) : '';
      targetDeck.linkToLessonDownload = Boolean(linkFlag && cleanId);
      renderRoot();
      await persistDeckNow(targetDeck, true);
      if (window.LinguaAuthUI?.showToast) {
        window.LinguaAuthUI.showToast(
          targetDeck.linkToLessonDownload
            ? `Linked "${targetDeck.title}" to ${targetDeck.lessonTitle || targetDeck.lessonId} for student PDF download.`
            : 'Unlinked from student Lesson Page PDF downloads.'
        );
      }
    } catch (err) {
      window.LinguaAuthUI?.showToast?.(err instanceof Error ? err.message : 'Could not update lesson tag.', 'error');
    }
  }

  function speakChinese(text) {
    const clean = String(text || '').trim();
    if (!clean) return;
    if (window.LinguaAudio && typeof window.LinguaAudio.speak === 'function') {
      window.LinguaAudio.speak(clean, null, null, 0.90);
      return;
    }
    try {
      if ('speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(clean);
        utter.lang = 'zh-CN';
        utter.rate = 0.88;
        window.speechSynthesis.speak(utter);
      }
    } catch (_) {}
  }

  function gatherSlideSpeechText(slide) {
    if (!slide) return '';
    const parts = [];
    if (Array.isArray(slide.elements) && slide.elements.length > 0) {
      slide.elements.forEach((el) => {
        if (el && (el.type === 'textbox' || el.type === 'shape') && el.text) {
          const text = String(el.text);
          if (/[\u4e00-\u9fff]/.test(text)) {
            parts.push(text.replace(/\n+/g, '。'));
          }
        }
      });
      if (parts.length > 0) return parts.join('。');
    }
    if (slide.hanzi) parts.push(slide.hanzi);
    if (Array.isArray(slide.items)) {
      slide.items.forEach((it) => {
        if (it && it.cn) parts.push(it.cn);
      });
    }
    return parts.join('。');
  }

  function themePrimaryColor(themeName) {
    if (themeName === 'classic-crimson') return '#b91c1c';
    if (themeName === 'cobalt-ink') return '#1d4ed8';
    if (themeName === 'warm-paper') return '#b45309';
    return '#0f766e';
  }

  function pushSlideUndo(slide) {
    if (!slide || !slide.id) return;
    const key = slide.id;
    if (!Array.isArray(appState.undoBySlide[key])) appState.undoBySlide[key] = [];
    const snap = JSON.stringify({
      elements: Array.isArray(slide.elements) ? slide.elements : [],
      backgroundColor: slide.backgroundColor || '',
      accentTheme: slide.accentTheme || 'jade-studio'
    });
    const stack = appState.undoBySlide[key];
    if (stack.length === 0 || stack[stack.length - 1] !== snap) {
      stack.push(snap);
      if (stack.length > 25) stack.shift();
    }
    appState.redoBySlide[key] = [];
  }

  function undoSlideChanges(slide, deck) {
    if (!slide || !slide.id) return false;
    const stack = appState.undoBySlide[slide.id];
    if (!Array.isArray(stack) || stack.length === 0) return false;
    if (!Array.isArray(appState.redoBySlide[slide.id])) appState.redoBySlide[slide.id] = [];
    appState.redoBySlide[slide.id].push(
      JSON.stringify({
        elements: Array.isArray(slide.elements) ? slide.elements : [],
        backgroundColor: slide.backgroundColor || '',
        accentTheme: slide.accentTheme || 'jade-studio'
      })
    );
    const prev = JSON.parse(stack.pop());
    slide.elements = Array.isArray(prev.elements) ? prev.elements : [];
    slide.backgroundColor = prev.backgroundColor || '';
    slide.accentTheme = prev.accentTheme || slide.accentTheme;
    slide.canvasMode = 'freeform';
    appState.selectedElementId = null;
    appState.editingElementId = null;
    scheduleDeckAutosave(deck);
    return true;
  }

  function redoSlideChanges(slide, deck) {
    if (!slide || !slide.id) return false;
    const stack = appState.redoBySlide[slide.id];
    if (!Array.isArray(stack) || stack.length === 0) return false;
    if (!Array.isArray(appState.undoBySlide[slide.id])) appState.undoBySlide[slide.id] = [];
    appState.undoBySlide[slide.id].push(
      JSON.stringify({
        elements: Array.isArray(slide.elements) ? slide.elements : [],
        backgroundColor: slide.backgroundColor || '',
        accentTheme: slide.accentTheme || 'jade-studio'
      })
    );
    const next = JSON.parse(stack.pop());
    slide.elements = Array.isArray(next.elements) ? next.elements : [];
    slide.backgroundColor = next.backgroundColor || '';
    slide.accentTheme = next.accentTheme || slide.accentTheme;
    slide.canvasMode = 'freeform';
    appState.selectedElementId = null;
    appState.editingElementId = null;
    scheduleDeckAutosave(deck);
    return true;
  }

  // Convert legacy/template/AI slides cleanly into unified freeform elements[] on first render/edit
  function materializeSlideElements(slide, deck) {
    if (!slide) return [];
    if (slide.canvasMode === 'freeform' && Array.isArray(slide.elements)) {
      return slide.elements;
    }
    if (Array.isArray(slide.elements) && slide.elements.length > 0) {
      slide.canvasMode = 'freeform';
      return slide.elements;
    }

    const elements = [];
    let z = 1;
    const primaryHex = themePrimaryColor(slide.accentTheme);
    const items = Array.isArray(slide.items) ? slide.items : [];
    const layout = String(slide.layout || 'blank');

    // Top kicker label
    if (slide.kicker) {
      elements.push({
        id: uidShort('el'),
        type: 'textbox',
        xPct: 5,
        yPct: 4.5,
        wPct: 68,
        hPct: 7,
        zIndex: z++,
        text: String(slide.kicker),
        fontFamily: 'sans',
        fontSizePt: 11,
        color: primaryHex,
        backgroundColor: 'transparent',
        bold: true,
        italic: false,
        underline: false,
        align: 'left'
      });
    }

    // Level pill top right
    if (deck?.templateLevel && deck.templateLevel !== 'Raw') {
      elements.push({
        id: uidShort('el'),
        type: 'textbox',
        xPct: 75,
        yPct: 4.5,
        wPct: 20,
        hPct: 7,
        zIndex: z++,
        text: String(deck.templateLevel),
        fontFamily: 'sans',
        fontSizePt: 11,
        color: primaryHex,
        backgroundColor: 'transparent',
        bold: true,
        italic: false,
        underline: false,
        align: 'right'
      });
    }

    let cursorY = 12;

    if (slide.heading) {
      elements.push({
        id: uidShort('el'),
        type: 'textbox',
        xPct: 5,
        yPct: cursorY,
        wPct: 90,
        hPct: layout === 'cover' ? 14 : 11,
        zIndex: z++,
        text: String(slide.heading),
        fontFamily: 'sans',
        fontSizePt: layout === 'cover' ? 28 : 22,
        color: '#0f172a',
        backgroundColor: 'transparent',
        bold: true,
        italic: false,
        underline: false,
        align: layout === 'cover' ? 'center' : 'left'
      });
      cursorY += layout === 'cover' ? 15 : 11.5;
    }

    if (slide.hanzi) {
      const hanziLines = Math.max(1, Math.ceil(String(slide.hanzi).length / 18));
      const hPct = layout === 'cover' ? 18 : Math.min(18, 9 + hanziLines * 3.5);
      elements.push({
        id: uidShort('el'),
        type: 'textbox',
        xPct: 5,
        yPct: cursorY,
        wPct: 90,
        hPct,
        zIndex: z++,
        text: String(slide.hanzi),
        fontFamily: 'kaiti',
        fontSizePt: layout === 'cover' ? 36 : items.length > 0 ? 23 : 30,
        color: '#111827',
        backgroundColor: 'transparent',
        bold: true,
        italic: false,
        underline: false,
        align: layout === 'cover' ? 'center' : 'left'
      });
      cursorY += hPct + 1;
    }

    if (slide.pinyin) {
      elements.push({
        id: uidShort('el'),
        type: 'textbox',
        xPct: 5,
        yPct: cursorY,
        wPct: 90,
        hPct: 7.5,
        zIndex: z++,
        text: String(slide.pinyin),
        fontFamily: 'sans',
        fontSizePt: 14,
        color: '#b91c1c',
        backgroundColor: 'transparent',
        bold: true,
        italic: false,
        underline: false,
        align: layout === 'cover' ? 'center' : 'left'
      });
      cursorY += 8;
    }

    if (slide.meaning) {
      const mH = items.length > 0 ? 10 : 14;
      elements.push({
        id: uidShort('el'),
        type: 'textbox',
        xPct: 5,
        yPct: cursorY,
        wPct: 90,
        hPct: mH,
        zIndex: z++,
        text: String(slide.meaning),
        fontFamily: 'sans',
        fontSizePt: 13.5,
        color: '#334155',
        backgroundColor: 'transparent',
        bold: false,
        italic: false,
        underline: false,
        align: layout === 'cover' ? 'center' : 'left'
      });
      cursorY += mH + 2;
    }

    if (items.length > 0) {
      const areaTop = Math.min(62, Math.max(28, cursorY + 1));
      const areaHeight = Math.max(22, 91 - areaTop);

      if (layout === 'dialogue') {
        const count = Math.min(items.length, 5);
        const rowH = Math.max(10, (areaHeight - (count - 1) * 2) / count);
        items.slice(0, 5).forEach((row, i) => {
          const lineText = `${row.speaker ? row.speaker + ': ' : ''}${row.cn || ''}${row.py ? '\n' + row.py : ''}${row.en ? '\n' + row.en : ''}`;
          elements.push({
            id: uidShort('el'),
            type: 'shape',
            shapeKind: 'rounded',
            xPct: 5,
            yPct: Number((areaTop + i * (rowH + 2)).toFixed(2)),
            wPct: 90,
            hPct: Number(rowH.toFixed(2)),
            zIndex: z++,
            fillColor: '#ffffff',
            strokeColor: '#cbd5e1',
            strokeWidth: 1,
            text: lineText.trim(),
            fontFamily: 'kaiti',
            fontSizePt: items.length > 3 ? 13 : 15,
            color: '#0f172a',
            bold: false,
            italic: false,
            underline: false,
            align: 'left'
          });
        });
      } else {
        const optionLabels = ['A', 'B', 'C', 'D', 'E', 'F'];
        const cols = items.length <= 2 ? Math.max(1, items.length) : 2;
        const rows = Math.ceil(items.length / cols);
        const cardW = cols === 1 ? 90 : 43.5;
        const gapX = 3;
        const gapY = 2.5;
        const cardH = Math.max(12, Math.min(34, (areaHeight - (rows - 1) * gapY) / rows));
        items.slice(0, 6).forEach((row, i) => {
          const colIdx = i % cols;
          const rowIdx = Math.floor(i / cols);
          const prefix = layout === 'quiz' ? `${optionLabels[i] || i + 1}. ` : '';
          const cardText = `${prefix}${row.cn || ''}${row.py ? '\n' + row.py : ''}${row.en ? '\n' + row.en : ''}`.trim();
          elements.push({
            id: uidShort('el'),
            type: 'shape',
            shapeKind: 'rounded',
            xPct: Number((5 + colIdx * (cardW + gapX)).toFixed(2)),
            yPct: Number((areaTop + rowIdx * (cardH + gapY)).toFixed(2)),
            wPct: cardW,
            hPct: Number(cardH.toFixed(2)),
            zIndex: z++,
            fillColor: '#ffffff',
            strokeColor: layout === 'quiz' ? '#38bdf8' : '#cbd5e1',
            strokeWidth: layout === 'quiz' ? 2 : 1,
            text: cardText,
            fontFamily: 'kaiti',
            fontSizePt: rows >= 3 ? 13 : 15.5,
            color: '#0f172a',
            bold: false,
            italic: false,
            underline: false,
            align: 'left'
          });
        });
      }
    }

    slide.elements = elements;
    slide.canvasMode = 'freeform';
    return slide.elements;
  }

  function renderShapeSvgMarkup(el) {
    const kind = String(el.shapeKind || 'rect');
    const fill = el.fillColor && el.fillColor !== 'transparent' ? escapeHTML(el.fillColor) : 'none';
    const stroke = el.strokeColor ? escapeHTML(el.strokeColor) : '#334155';
    const sw = Math.max(0, Math.min(10, Number(el.strokeWidth ?? 2)));

    if (kind === 'arrow') {
      return `
        <svg class="teacher-shape-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <polygon points="2,34 66,34 66,14 98,50 66,86 66,66 2,66" fill="${fill === 'none' ? '#0d9488' : fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round" />
        </svg>
      `;
    }
    if (kind === 'line') {
      return `
        <svg class="teacher-shape-svg" viewBox="0 0 100 20" preserveAspectRatio="none" aria-hidden="true">
          <line x1="2" y1="10" x2="98" y2="10" stroke="${stroke}" stroke-width="${Math.max(2, sw * 2)}" stroke-linecap="round" />
        </svg>
      `;
    }
    if (kind === 'callout') {
      return `
        <svg class="teacher-shape-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <path d="M6,6 H94 A4,4 0 0 1 98,10 V72 A4,4 0 0 1 94,76 H34 L18,94 L22,76 H6 A4,4 0 0 1 2,72 V10 A4,4 0 0 1 6,6 Z" fill="${fill === 'none' ? '#fef9c3' : fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round" />
        </svg>
      `;
    }
    return '';
  }

  function renderElementInnerHTML(el, isSelected, isEditing, editableStage) {
    const type = String(el.type || 'textbox');
    const xPct = clampPct(el.xPct ?? 10, 0, 96);
    const yPct = clampPct(el.yPct ?? 10, 0, 96);
    const wPct = clampPct(el.wPct ?? 30, 4, 100);
    const hPct = clampPct(el.hPct ?? 14, 2, 100);
    const zIndex = Number(el.zIndex) || 1;
    const selectedCls = editableStage && isSelected ? 'is-selected' : '';
    const editingCls = editableStage && isEditing ? 'is-editing' : '';

    let contentHtml = '';
    if (type === 'image') {
      const safeSrc = sanitizeSlideMediaUrl(el.src);
      const displaySrc = resolveSlideMediaSrc(el.src);
      const fit = el.objectFit === 'cover' ? 'cover' : 'contain';
      const br = Number(el.borderRadius) || 0;
      const op = el.opacity != null ? Number(el.opacity) : 1;
      contentHtml = safeSrc
        ? `<img class="teacher-obj-image" src="${escapeHTML(displaySrc)}" data-lp-media-raw="${escapeHTML(safeSrc)}" alt="${escapeHTML(el.alt || 'Slide image')}" draggable="false" style="object-fit:${fit}; border-radius:${br}px; opacity:${op};" />`
        : `<div class="teacher-obj-broken">Image unavailable</div>`;
    } else if (type === 'audio') {
      const safeSrc = sanitizeSlideMediaUrl(el.src);
      const displaySrc = resolveSlideMediaSrc(el.src);
      const title = el.title || 'Audio Clip';
      contentHtml = `
        <div class="teacher-audio-widget" data-audio-widget="${escapeHTML(el.id)}">
          <button type="button" class="teacher-audio-play-btn" data-audio-toggle="${escapeHTML(el.id)}" aria-label="Play or pause audio">▶</button>
          <div class="teacher-audio-meta">
            <div class="teacher-audio-title">${escapeHTML(title)}</div>
            <div class="teacher-audio-sub" data-audio-time="${escapeHTML(el.id)}">Click ▶ to play</div>
          </div>
          ${safeSrc ? `<audio preload="metadata" src="${escapeHTML(displaySrc)}" data-lp-media-raw="${escapeHTML(safeSrc)}" data-audio-el="${escapeHTML(el.id)}"></audio>` : ''}
        </div>
      `;
    } else {
      const fontCss = resolveFontCss(el.fontFamily || 'sans');
      const pt = Math.max(9, Math.min(96, Number(el.fontSizePt) || 18));
      const color = escapeHTML(el.color || '#0f172a');
      const align = ['left', 'center', 'right'].includes(el.align) ? el.align : 'left';
      const weight = el.bold ? '700' : '500';
      const fStyle = el.italic ? 'italic' : 'normal';
      const deco = el.underline ? 'underline' : 'none';
      const textStyle = `font-family:${fontCss}; font-size:clamp(9px, calc(${pt} * 0.135cqw), 140px); color:${color}; text-align:${align}; font-weight:${weight}; font-style:${fStyle}; text-decoration:${deco};`;

      if (type === 'shape') {
        const kind = String(el.shapeKind || 'rect');
        const svg = renderShapeSvgMarkup(el);
        const boxFill = el.fillColor && el.fillColor !== 'transparent' ? escapeHTML(el.fillColor) : 'transparent';
        const stroke = escapeHTML(el.strokeColor || '#475569');
        const sw = Math.max(0, Math.min(10, Number(el.strokeWidth ?? 2)));
        const cssShapeStyle = svg
          ? ''
          : `background:${boxFill}; border:${sw}px solid ${stroke}; border-radius:${kind === 'circle' ? '999px' : kind === 'rounded' ? '12px' : '4px'};`;

        contentHtml = `
          <div class="teacher-obj-shape shape-${escapeHTML(kind)}" style="${cssShapeStyle}">
            ${svg}
            ${
              editableStage && isEditing
                ? `<textarea class="teacher-inline-editor" data-inline-editor="${escapeHTML(el.id)}" style="${textStyle}">${escapeHTML(el.text || '')}</textarea>`
                : `<div class="teacher-obj-text teacher-obj-shape-text" style="${textStyle}">${escapeHTML(el.text || '')}</div>`
            }
          </div>
        `;
      } else {
        const bg = el.backgroundColor && el.backgroundColor !== 'transparent' ? escapeHTML(el.backgroundColor) : 'transparent';
        contentHtml = `
          <div class="teacher-obj-textbox" style="background:${bg};">
            ${
              editableStage && isEditing
                ? `<textarea class="teacher-inline-editor" data-inline-editor="${escapeHTML(el.id)}" style="${textStyle}">${escapeHTML(el.text || '')}</textarea>`
                : `<div class="teacher-obj-text" style="${textStyle}">${escapeHTML(el.text || '')}</div>`
            }
          </div>
        `;
      }
    }

    const handlesHtml =
      editableStage && isSelected && !isEditing
        ? `
        <span class="teacher-resize-handle h-nw" data-resize-handle="nw"></span>
        <span class="teacher-resize-handle h-n" data-resize-handle="n"></span>
        <span class="teacher-resize-handle h-ne" data-resize-handle="ne"></span>
        <span class="teacher-resize-handle h-e" data-resize-handle="e"></span>
        <span class="teacher-resize-handle h-se" data-resize-handle="se"></span>
        <span class="teacher-resize-handle h-s" data-resize-handle="s"></span>
        <span class="teacher-resize-handle h-sw" data-resize-handle="sw"></span>
        <span class="teacher-resize-handle h-w" data-resize-handle="w"></span>
      `
        : '';

    return `
      <div class="teacher-canvas-obj type-${escapeHTML(type)} ${selectedCls} ${editingCls}"
           data-obj-id="${escapeHTML(el.id)}"
           style="left:${xPct}%; top:${yPct}%; width:${wPct}%; height:${hPct}%; z-index:${zIndex};">
        ${contentHtml}
        ${handlesHtml}
      </div>
    `;
  }

  // --- Unified Freeform Slide Surface + Objects Renderer ---
  function renderSlideContentHTML(deck, slide, slideIdx, totalSlides, editableStage) {
    const elements = materializeSlideElements(slide, deck);
    const themeClass = slide.backgroundColor ? '' : `theme-${escapeHTML(slide.accentTheme || 'jade-studio')}`;
    const bgStyle = slide.backgroundColor ? `background:${escapeHTML(slide.backgroundColor)};` : '';
    const slideNumStr = `${String(slideIdx + 1).padStart(2, '0')} / ${String(totalSlides).padStart(2, '0')}`;
    const ordered = [...elements].sort((a, b) => (Number(a.zIndex) || 1) - (Number(b.zIndex) || 1));
    const interactive = Boolean(editableStage);

    return `
      <div class="teacher-slide-surface ${themeClass}" style="${bgStyle}">
        <div class="teacher-objects-layer ${interactive ? 'is-editable' : ''}" data-objects-layer>
          ${ordered
            .map((el) =>
              renderElementInnerHTML(
                el,
                interactive && appState.selectedElementId === el.id,
                interactive && appState.editingElementId === el.id,
                interactive
              )
            )
            .join('')}
        </div>
        <div class="teacher-snap-guide-v" hidden></div>
        <div class="teacher-snap-guide-h" hidden></div>
        <div class="teacher-slide-footer-overlay">
          <span>${escapeHTML(deck.title || 'JiedeEdu Teacher Studio')}</span>
          <span>${slideNumStr}</span>
        </div>
      </div>
    `;
  }

  function wireStageAudioPlayers(frameEl) {
    if (!frameEl) return;
    frameEl.querySelectorAll('[data-audio-toggle]').forEach((btn) => {
      const id = btn.getAttribute('data-audio-toggle');
      const audioEl = frameEl.querySelector(`[data-audio-el="${CSS.escape(id)}"]`);
      const timeLabel = frameEl.querySelector(`[data-audio-time="${CSS.escape(id)}"]`);
      if (!audioEl) {
        btn.disabled = true;
        return;
      }

      const syncLabel = () => {
        btn.textContent = audioEl.paused ? '▶' : '⏸';
        if (timeLabel) {
          const cur = Math.floor(audioEl.currentTime || 0);
          const dur = Number.isFinite(audioEl.duration) ? Math.floor(audioEl.duration) : 0;
          const fmt = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
          timeLabel.textContent = dur > 0 ? `${fmt(cur)} / ${fmt(dur)}` : audioEl.paused ? 'Click ▶ to play' : 'Playing…';
        }
      };

      audioEl.onloadedmetadata = syncLabel;
      audioEl.ontimeupdate = syncLabel;
      audioEl.onended = syncLabel;

      btn.onpointerdown = (e) => e.stopPropagation();
      btn.onclick = (e) => {
        e.stopPropagation();
        frameEl.querySelectorAll('audio').forEach((other) => {
          if (other !== audioEl && !other.paused) other.pause();
        });
        if (audioEl.paused) {
          void audioEl.play().catch(() => {});
        } else {
          audioEl.pause();
        }
        syncLabel();
      };
    });
  }

  function redrawCanvasStrokes(canvas, slide) {
    if (!canvas || !slide) return;
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(1, rect.width || canvas.clientWidth || 800);
    const cssH = Math.max(1, rect.height || canvas.clientHeight || 450);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const strokes = Array.isArray(slide.inkStrokes) ? slide.inkStrokes : [];
    for (const stroke of strokes) {
      const pts = Array.isArray(stroke?.points) ? stroke.points : [];
      if (pts.length === 0) continue;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = stroke.color || '#dc2626';
      ctx.globalAlpha = stroke.tool === 'highlighter' ? 0.34 : 1;
      const basePx = Math.max(2, (Number(stroke.widthNorm) || 0.005) * cssW);
      ctx.lineWidth = stroke.tool === 'highlighter' ? basePx * 2.8 : basePx;

      ctx.beginPath();
      const firstX = pts[0].x * cssW;
      const firstY = pts[0].y * cssH;
      if (pts.length === 1) {
        ctx.arc(firstX, firstY, ctx.lineWidth * 0.5, 0, Math.PI * 2);
        ctx.fillStyle = stroke.color || '#dc2626';
        ctx.fill();
      } else {
        ctx.moveTo(firstX, firstY);
        for (let i = 1; i < pts.length - 1; i++) {
          const midX = ((pts[i].x + pts[i + 1].x) * 0.5) * cssW;
          const midY = ((pts[i].y + pts[i + 1].y) * 0.5) * cssH;
          ctx.quadraticCurveTo(pts[i].x * cssW, pts[i].y * cssH, midX, midY);
        }
        const last = pts[pts.length - 1];
        ctx.lineTo(last.x * cssW, last.y * cssH);
        ctx.stroke();
      }
      ctx.restore();
    }
    ctx.restore();
  }

  function bindPowerPointStageObjects(frameEl, deck, slide, onCommit) {
    if (!frameEl || !deck || !slide) return;
    const objLayer = frameEl.querySelector('[data-objects-layer]');
    if (!objLayer) return;
    const guideV = frameEl.querySelector('.teacher-snap-guide-v');
    const guideH = frameEl.querySelector('.teacher-snap-guide-h');

    wireStageAudioPlayers(frameEl);

    if (appState.activeTool !== 'pointer') {
      objLayer.style.pointerEvents = 'none';
      return;
    }
    objLayer.style.pointerEvents = 'auto';

    // Focus any inline editor currently mounted
    const inlineTa = objLayer.querySelector('[data-inline-editor]');
    if (inlineTa) {
      const elId = inlineTa.getAttribute('data-inline-editor');
      const targetEl = (slide.elements || []).find((x) => x.id === elId);
      requestAnimationFrame(() => {
        inlineTa.focus();
        try {
          const len = inlineTa.value.length;
          inlineTa.setSelectionRange(len, len);
        } catch (_) {}
      });
      inlineTa.onpointerdown = (e) => e.stopPropagation();
      inlineTa.onclick = (e) => e.stopPropagation();
      inlineTa.oninput = () => {
        if (targetEl) {
          targetEl.text = inlineTa.value;
          scheduleDeckAutosave(deck);
        }
      };
      const finishInline = () => {
        if (appState.editingElementId === elId) {
          appState.editingElementId = null;
          onCommit('inline-done');
        }
      };
      inlineTa.onblur = finishInline;
      inlineTa.onkeydown = (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          finishInline();
        }
      };
    }

    // Background click deselects
    objLayer.onpointerdown = (e) => {
      if (e.target === objLayer) {
        if (appState.editingElementId || appState.selectedElementId) {
          appState.editingElementId = null;
          appState.selectedElementId = null;
          onCommit('deselect');
        }
      }
    };

    objLayer.querySelectorAll('[data-obj-id]').forEach((boxEl) => {
      const objId = boxEl.getAttribute('data-obj-id');
      const model = (slide.elements || []).find((x) => x.id === objId);
      if (!model) return;

      boxEl.ondblclick = (e) => {
        if (e.target.closest('[data-resize-handle]') || e.target.closest('[data-audio-toggle]')) return;
        if (model.type === 'textbox' || model.type === 'shape') {
          e.stopPropagation();
          pushSlideUndo(slide);
          appState.selectedElementId = objId;
          appState.editingElementId = objId;
          onCommit('start-inline');
        }
      };

      boxEl.onpointerdown = (e) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        if (e.target.closest('[data-inline-editor]') || e.target.closest('[data-audio-toggle]')) return;
        e.stopPropagation();

        const handleEl = e.target.closest('[data-resize-handle]');
        const resizeDir = handleEl ? handleEl.getAttribute('data-resize-handle') : null;

        if (appState.editingElementId && appState.editingElementId !== objId) {
          appState.editingElementId = null;
        }

        const wasSelected = appState.selectedElementId === objId;
        appState.selectedElementId = objId;

        const stageRect = frameEl.getBoundingClientRect();
        const startX = e.clientX;
        const startY = e.clientY;
        const origX = Number(model.xPct) || 0;
        const origY = Number(model.yPct) || 0;
        const origW = Number(model.wPct) || 20;
        const origH = Number(model.hPct) || 12;
        let moved = false;
        let undoPushed = false;

        try { boxEl.setPointerCapture(e.pointerId); } catch (_) {}

        boxEl.onpointermove = (ev) => {
          const dxPx = ev.clientX - startX;
          const dyPx = ev.clientY - startY;
          if (!moved && Math.hypot(dxPx, dyPx) < 3) return;
          if (!undoPushed) {
            pushSlideUndo(slide);
            undoPushed = true;
          }
          moved = true;

          const dxPct = (dxPx / Math.max(1, stageRect.width)) * 100;
          const dyPct = (dyPx / Math.max(1, stageRect.height)) * 100;

          if (resizeDir) {
            let nx = origX;
            let ny = origY;
            let nw = origW;
            let nh = origH;
            if (resizeDir.includes('e')) nw = clampPct(origW + dxPct, 4, 100 - origX);
            if (resizeDir.includes('s')) nh = clampPct(origH + dyPct, 2, 100 - origY);
            if (resizeDir.includes('w')) {
              const clampedDx = Math.min(origW - 4, Math.max(-origX, dxPct));
              nx = Number((origX + clampedDx).toFixed(2));
              nw = Number((origW - clampedDx).toFixed(2));
            }
            if (resizeDir.includes('n')) {
              const clampedDy = Math.min(origH - 2, Math.max(-origY, dyPct));
              ny = Number((origY + clampedDy).toFixed(2));
              nh = Number((origH - clampedDy).toFixed(2));
            }
            model.xPct = nx;
            model.yPct = ny;
            model.wPct = nw;
            model.hPct = nh;
          } else {
            let nx = clampPct(origX + dxPct, 0, Math.max(0, 100 - origW));
            let ny = clampPct(origY + dyPct, 0, Math.max(0, 100 - origH));

            // Snap to horizontal or vertical slide center within 1.4%
            const centerX = nx + origW / 2;
            const centerY = ny + origH / 2;
            let snapX = false;
            let snapY = false;
            if (Math.abs(centerX - 50) <= 1.4) {
              nx = Number((50 - origW / 2).toFixed(2));
              snapX = true;
            }
            if (Math.abs(centerY - 50) <= 1.4) {
              ny = Number((50 - origH / 2).toFixed(2));
              snapY = true;
            }
            if (guideV) guideV.hidden = !snapX;
            if (guideH) guideH.hidden = !snapY;

            model.xPct = nx;
            model.yPct = ny;
          }

          boxEl.style.left = `${model.xPct}%`;
          boxEl.style.top = `${model.yPct}%`;
          boxEl.style.width = `${model.wPct}%`;
          boxEl.style.height = `${model.hPct}%`;
        };

        const finishMove = (ev) => {
          try { boxEl.releasePointerCapture(ev.pointerId); } catch (_) {}
          boxEl.onpointermove = null;
          boxEl.onpointerup = null;
          boxEl.onpointercancel = null;
          if (guideV) guideV.hidden = true;
          if (guideH) guideH.hidden = true;
          if (moved) {
            scheduleDeckAutosave(deck);
            onCommit('transform');
          } else if (!wasSelected) {
            onCommit('select');
          }
        };
        boxEl.onpointerup = finishMove;
        boxEl.onpointercancel = finishMove;
      };
    });
  }

  function bindSlideInteractiveStage(frameEl, deck, slide, onMutate) {
    if (!frameEl || !deck || !slide) return;
    const canvas = frameEl.querySelector('.teacher-ink-canvas');
    const notesLayer = frameEl.querySelector('.teacher-notes-layer');
    if (!canvas || !notesLayer) return;

    const isDrawTool =
      appState.activeTool === 'pen' ||
      appState.activeTool === 'highlighter' ||
      appState.activeTool === 'eraser' ||
      appState.activeTool === 'note';
    canvas.classList.toggle('is-drawing', isDrawTool);

    wireStageAudioPlayers(frameEl);
    requestAnimationFrame(() => redrawCanvasStrokes(canvas, slide));

    let drawingStroke = null;

    function normPointFromEvent(e) {
      const rect = canvas.getBoundingClientRect();
      const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
      const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / Math.max(1, rect.height)));
      return { x: Number(x.toFixed(4)), y: Number(y.toFixed(4)) };
    }

    function eraseNearPoint(pt) {
      if (!Array.isArray(slide.inkStrokes) || slide.inkStrokes.length === 0) return false;
      const radiusSq = 0.028 * 0.028;
      const before = slide.inkStrokes.length;
      slide.inkStrokes = slide.inkStrokes.filter((stroke) => {
        const pts = Array.isArray(stroke.points) ? stroke.points : [];
        return !pts.some((p) => {
          const dx = p.x - pt.x;
          const dy = p.y - pt.y;
          return dx * dx + dy * dy <= radiusSq;
        });
      });
      return slide.inkStrokes.length !== before;
    }

    canvas.onpointerdown = (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const pt = normPointFromEvent(e);

      if (appState.activeTool === 'note') {
        if (!Array.isArray(slide.typedNotes)) slide.typedNotes = [];
        const newNote = {
          id: uidShort('note'),
          xPct: Math.round(Math.min(72, Math.max(4, pt.x * 100))),
          yPct: Math.round(Math.min(72, Math.max(6, pt.y * 100))),
          text: ''
        };
        slide.typedNotes.push(newNote);
        appState.activeTool = 'pointer';
        onMutate('note-added', newNote.id);
        return;
      }

      if (appState.activeTool === 'eraser') {
        try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
        if (eraseNearPoint(pt)) {
          redrawCanvasStrokes(canvas, slide);
          scheduleDeckAutosave(deck);
        }
        drawingStroke = { erasing: true };
        return;
      }

      if (appState.activeTool === 'pen' || appState.activeTool === 'highlighter') {
        try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
        const rect = canvas.getBoundingClientRect();
        const widthNorm = Math.max(0.002, appState.brushPx / Math.max(320, rect.width));
        drawingStroke = {
          id: uidShort('ink'),
          tool: appState.activeTool,
          color: appState.inkColor,
          widthNorm: Number(widthNorm.toFixed(5)),
          points: [pt]
        };
        if (!Array.isArray(slide.inkStrokes)) slide.inkStrokes = [];
        slide.inkStrokes.push(drawingStroke);
        redrawCanvasStrokes(canvas, slide);
      }
    };

    canvas.onpointermove = (e) => {
      if (!drawingStroke) return;
      const pt = normPointFromEvent(e);
      if (drawingStroke.erasing) {
        if (eraseNearPoint(pt)) {
          redrawCanvasStrokes(canvas, slide);
          scheduleDeckAutosave(deck);
        }
        return;
      }
      const pts = drawingStroke.points;
      const last = pts[pts.length - 1];
      if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 0.003) {
        pts.push(pt);
        redrawCanvasStrokes(canvas, slide);
      }
    };

    const finishPointer = (e) => {
      if (!drawingStroke) return;
      try { canvas.releasePointerCapture(e.pointerId); } catch (_) {}
      const wasErasing = Boolean(drawingStroke.erasing);
      drawingStroke = null;
      if (!wasErasing) {
        scheduleDeckAutosave(deck);
      }
    };
    canvas.onpointerup = finishPointer;
    canvas.onpointercancel = finishPointer;

    // Render and wire draggable inline-editable typed notes
    function renderNotesCallouts(focusNoteId) {
      const notes = Array.isArray(slide.typedNotes) ? slide.typedNotes : [];
      notesLayer.innerHTML = notes
        .map(
          (n) => `
        <div class="teacher-typed-callout" data-callout-id="${escapeHTML(n.id)}" style="left:${Number(n.xPct) || 10}%; top:${Number(n.yPct) || 12}%;">
          <div class="teacher-typed-callout-head" data-callout-drag="${escapeHTML(n.id)}">
            <span>Note</span>
            <button type="button" class="teacher-typed-callout-del" data-callout-del="${escapeHTML(n.id)}" title="Remove note">✕</button>
          </div>
          <textarea data-callout-text="${escapeHTML(n.id)}" placeholder="Type classroom note…">${escapeHTML(n.text || '')}</textarea>
        </div>
      `
        )
        .join('');

      notesLayer.querySelectorAll('[data-callout-text]').forEach((ta) => {
        const nid = ta.getAttribute('data-callout-text');
        if (focusNoteId && nid === focusNoteId) {
          requestAnimationFrame(() => ta.focus());
        }
        ta.oninput = () => {
          const item = (slide.typedNotes || []).find((x) => x.id === nid);
          if (item) {
            item.text = ta.value;
            scheduleDeckAutosave(deck);
          }
        };
      });

      notesLayer.querySelectorAll('[data-callout-del]').forEach((btn) => {
        btn.onclick = (e) => {
          e.stopPropagation();
          const nid = btn.getAttribute('data-callout-del');
          slide.typedNotes = (slide.typedNotes || []).filter((x) => x.id !== nid);
          scheduleDeckAutosave(deck);
          renderNotesCallouts();
        };
      });

      notesLayer.querySelectorAll('[data-callout-drag]').forEach((handle) => {
        const nid = handle.getAttribute('data-callout-drag');
        handle.onpointerdown = (e) => {
          if (e.target.closest('[data-callout-del]')) return;
          e.preventDefault();
          const card = notesLayer.querySelector(`[data-callout-id="${CSS.escape(nid)}"]`);
          const noteObj = (slide.typedNotes || []).find((x) => x.id === nid);
          if (!card || !noteObj) return;
          const stageRect = frameEl.getBoundingClientRect();
          const startX = e.clientX;
          const startY = e.clientY;
          const origXPct = Number(noteObj.xPct) || 10;
          const origYPct = Number(noteObj.yPct) || 12;
          try { handle.setPointerCapture(e.pointerId); } catch (_) {}

          handle.onpointermove = (ev) => {
            const dxPct = ((ev.clientX - startX) / Math.max(1, stageRect.width)) * 100;
            const dyPct = ((ev.clientY - startY) / Math.max(1, stageRect.height)) * 100;
            noteObj.xPct = Math.round(Math.min(78, Math.max(2, origXPct + dxPct)));
            noteObj.yPct = Math.round(Math.min(78, Math.max(4, origYPct + dyPct)));
            card.style.left = `${noteObj.xPct}%`;
            card.style.top = `${noteObj.yPct}%`;
          };

          const endDrag = (ev) => {
            try { handle.releasePointerCapture(ev.pointerId); } catch (_) {}
            handle.onpointermove = null;
            handle.onpointerup = null;
            handle.onpointercancel = null;
            scheduleDeckAutosave(deck);
          };
          handle.onpointerup = endDrag;
          handle.onpointercancel = endDrag;
        };
      });
    }

    renderNotesCallouts(frameEl.dataset.focusNoteId || '');
    delete frameEl.dataset.focusNoteId;
  }

  function buildAnnotationControlsHTML(includeNavControls) {
    const tools = [
      { id: 'pointer', label: 'Pointer' },
      { id: 'pen', label: 'Pen' },
      { id: 'highlighter', label: 'Highlighter' },
      { id: 'eraser', label: 'Eraser' },
      { id: 'note', label: '+ Type Note' }
    ];
    return `
      ${tools
        .map(
          (t) =>
            `<button type="button" class="teacher-tool-btn ${appState.activeTool === t.id ? 'is-active' : ''}" data-set-tool="${t.id}">${escapeHTML(t.label)}</button>`
        )
        .join('')}
      <div style="display:inline-flex; align-items:center; gap:5px; padding:0 4px;">
        ${INK_COLORS.map(
          (c) =>
            `<button type="button" class="teacher-color-swatch ${appState.inkColor === c.hex ? 'is-active' : ''}" style="background:${c.hex};" data-set-color="${c.hex}" title="${escapeHTML(c.label)}" aria-label="${escapeHTML(c.label)}"></button>`
        ).join('')}
      </div>
      <label style="display:inline-flex; align-items:center; gap:6px; font-size:0.78rem; font-weight:700;">
        <span>Size</span>
        <input type="range" min="2" max="20" value="${Number(appState.brushPx) || 5}" data-set-brush style="width:70px;" />
        <span data-brush-val style="font-variant-numeric:tabular-nums; min-width:20px;">${Number(appState.brushPx) || 5}</span>
      </label>
      <button type="button" class="teacher-tool-btn" data-undo-ink>Undo</button>
      <button type="button" class="teacher-tool-btn" data-clear-ink>Clear Ink</button>
      <button type="button" class="teacher-tool-btn" data-speak-slide>🔊 Speak</button>
      ${
        includeNavControls
          ? `<button type="button" class="teacher-tool-btn ${appState.notesDrawerOpen ? 'is-active' : ''}" data-toggle-notes-drawer>Notes</button>`
          : ''
      }
    `;
  }

  function wireAnnotationToolbar(containerEl, deck, slide, onRefresh) {
    if (!containerEl) return;
    containerEl.querySelectorAll('[data-set-tool]').forEach((btn) => {
      btn.onclick = () => {
        appState.activeTool = btn.getAttribute('data-set-tool') || 'pointer';
        onRefresh();
      };
    });
    containerEl.querySelectorAll('[data-set-color]').forEach((btn) => {
      btn.onclick = () => {
        appState.inkColor = btn.getAttribute('data-set-color') || '#dc2626';
        if (appState.activeTool !== 'pen' && appState.activeTool !== 'highlighter') {
          appState.activeTool = 'pen';
        }
        onRefresh();
      };
    });
    const brushInput = containerEl.querySelector('[data-set-brush]');
    const brushLabel = containerEl.querySelector('[data-brush-val]');
    if (brushInput) {
      brushInput.oninput = () => {
        appState.brushPx = Math.max(2, Math.min(20, Number(brushInput.value) || 5));
        if (brushLabel) brushLabel.textContent = String(appState.brushPx);
      };
    }
    const undoBtn = containerEl.querySelector('[data-undo-ink]');
    if (undoBtn) {
      undoBtn.onclick = () => {
        if (Array.isArray(slide.inkStrokes) && slide.inkStrokes.length > 0) {
          slide.inkStrokes.pop();
          scheduleDeckAutosave(deck);
          onRefresh();
        }
      };
    }
    const clearBtn = containerEl.querySelector('[data-clear-ink]');
    if (clearBtn) {
      clearBtn.onclick = () => {
        if (Array.isArray(slide.inkStrokes) && slide.inkStrokes.length > 0) {
          slide.inkStrokes = [];
          scheduleDeckAutosave(deck);
          onRefresh();
        }
      };
    }
    const speakBtn = containerEl.querySelector('[data-speak-slide]');
    if (speakBtn) {
      speakBtn.onclick = () => speakChinese(gatherSlideSpeechText(slide));
    }
  }

  // --- Template / Blank Deck Creator Modal ---
  function openCreateModal(preselectedLevel) {
    const backdrop = document.getElementById('teacherModalBackdrop');
    const dialog = document.getElementById('teacherModalDialog');
    if (!backdrop || !dialog) return;
    let chosenLevel = normalizeTemplateLevel(preselectedLevel || 'HSK-Basic');
    const defaultTitle =
      chosenLevel === 'Raw' ? 'Untitled Mandarin Deck' : `${chosenLevel} · Classroom Lesson`;

    dialog.innerHTML = `
      <div style="display:flex; align-items:flex-start; justify-content:space-between; gap:12px; margin-bottom:16px;">
        <div>
          <span class="teacher-eyebrow">Teaching Slides Builder</span>
          <h2 style="margin:2px 0 4px; font-size:1.3rem;">Create Teaching Slide Deck</h2>
          <p style="margin:0; font-size:0.88rem; color:var(--text-muted, #64748b);">Choose Blank (Raw) or start from an editable HSK template.</p>
        </div>
        <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" id="tplModalCloseBtn">✕</button>
      </div>
      <form id="teacherNewDeckForm">
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:12px; margin-bottom:14px;">
          <div class="teacher-inspector-field">
            <label for="newDeckTitleInput">Presentation Title *</label>
            <input type="text" class="teacher-inspector-input" id="newDeckTitleInput" required value="${escapeHTML(defaultTitle)}" />
          </div>
          <div class="teacher-inspector-field">
            <label for="newDeckSubjectInput">Class / Subtitle (Optional)</label>
            <input type="text" class="teacher-inspector-input" id="newDeckSubjectInput" placeholder="e.g. Tuesday Evening Group" />
          </div>
        </div>
        <div style="font-size:0.8rem; font-weight:700; color:var(--text-muted, #475569); margin-bottom:8px;">Select Level Template or Blank</div>
        <div class="teacher-template-grid" id="tplPickerCards" style="margin-bottom:18px;">
          ${TEMPLATE_CATALOG.map(
            (tpl) => `
            <button type="button" class="teacher-tpl-card ${tpl.level === chosenLevel ? 'is-selected' : ''}" data-pick-level="${escapeHTML(tpl.level)}" style="${tpl.level === chosenLevel ? 'border-color:#0d9488; box-shadow:0 0 0 2px rgba(13,148,136,0.22);' : ''}">
              <span class="teacher-tpl-code">${escapeHTML(tpl.code)}</span>
              <span class="teacher-tpl-title">${escapeHTML(tpl.title)}</span>
              <span class="teacher-tpl-meta">${escapeHTML(tpl.description)}</span>
            </button>
          `
          ).join('')}
        </div>
        <div style="display:flex; justify-content:flex-end; gap:10px;">
          <button type="button" class="teacher-btn teacher-btn-secondary" id="tplModalCancelBtn">Cancel</button>
          <button type="submit" class="teacher-btn teacher-btn-primary">Create &amp; Open Studio</button>
        </div>
      </form>
    `;

    backdrop.hidden = false;
    backdrop.setAttribute('aria-hidden', 'false');

    const closeModal = () => {
      backdrop.hidden = true;
      backdrop.setAttribute('aria-hidden', 'true');
    };
    document.getElementById('tplModalCloseBtn').onclick = closeModal;
    document.getElementById('tplModalCancelBtn').onclick = closeModal;
    backdrop.onclick = (e) => {
      if (e.target === backdrop) closeModal();
    };

    const titleInput = document.getElementById('newDeckTitleInput');
    dialog.querySelectorAll('[data-pick-level]').forEach((btn) => {
      btn.onclick = () => {
        chosenLevel = btn.getAttribute('data-pick-level') || 'Raw';
        dialog.querySelectorAll('[data-pick-level]').forEach((b) => {
          const isMatch = b.getAttribute('data-pick-level') === chosenLevel;
          b.style.borderColor = isMatch ? '#0d9488' : '';
          b.style.boxShadow = isMatch ? '0 0 0 2px rgba(13,148,136,0.22)' : '';
        });
        if (titleInput && (!titleInput.dataset.userEdited || titleInput.dataset.userEdited !== '1')) {
          titleInput.value =
            chosenLevel === 'Raw' ? 'Untitled Mandarin Deck' : `${chosenLevel} · Classroom Lesson`;
        }
      };
    });
    if (titleInput) {
      titleInput.oninput = () => {
        titleInput.dataset.userEdited = '1';
      };
    }

    document.getElementById('teacherNewDeckForm').onsubmit = async (e) => {
      e.preventDefault();
      const title = (document.getElementById('newDeckTitleInput')?.value || '').trim() || 'Untitled Presentation';
      const subject = (document.getElementById('newDeckSubjectInput')?.value || '').trim();
      const slides = buildTemplateSlides(chosenLevel);
      const userUid = appState.auth?.profile?.uid || appState.auth?.user?.uid || 'teacher';
      const userName = appState.auth?.profile?.username || appState.auth?.user?.displayName || 'Teacher';
      const newDeck = hydrateDeckRecord({
        id: uidShort('pres'),
        title,
        templateLevel: chosenLevel,
        subject,
        ownerUid: userUid,
        ownerName: userName,
        slideCount: slides.length,
        slides,
        slidesJson: JSON.stringify(slides),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });
      appState.decks.unshift(newDeck);
      appState.activeDeckId = newDeck.id;
      appState.activeSlideIndex = 0;
      appState.viewMode = 'studio';
      closeModal();
      renderRoot();
      await persistDeckNow(newDeck, true);
    };
  }

  // --- AI Lesson Slide Deck Generator Modal ---
  function openAiGeneratorModal(preselectedCourse) {
    const backdrop = document.getElementById('teacherModalBackdrop');
    const dialog = document.getElementById('teacherModalDialog');
    if (!backdrop || !dialog) return;

    const coursePresets = ['HSK-Basic', 'HSK1', 'HSK2', 'HSK3', 'HSK4', 'HSK5', 'HSK6'];
    const initialCourse = String(preselectedCourse || 'HSK2').trim() || 'HSK2';
    let isGenerating = false;

    dialog.innerHTML = `
      <div style="display:flex; align-items:flex-start; justify-content:space-between; gap:12px; margin-bottom:16px;">
        <div>
          <span class="teacher-eyebrow">Dual AI · Lesson Architect</span>
          <h2 style="margin:2px 0 4px; font-size:1.3rem;">AI Generate Lesson Slides (20–30 Slides)</h2>
          <p style="margin:0; font-size:0.88rem; color:var(--text-muted, #64748b);">Choose Cloudflare Workers AI (automatically falls back to Gemini if unreachable) or generate directly with free-tier Gemini.</p>
        </div>
        <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" id="aiModalCloseBtn">✕</button>
      </div>

      <form id="teacherAiGenForm">
        <div style="margin-bottom:12px;">
          <div style="font-size:0.78rem; font-weight:700; color:var(--text-muted, #475569); margin-bottom:6px;">AI Provider</div>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;" id="aiProviderSelector" role="radiogroup" aria-label="AI Provider">
            <button type="button" class="teacher-ai-chip is-active" data-ai-provider="cloudflare" aria-pressed="true" style="text-align:center; padding:8px 10px;">Cloudflare AI · Auto-Fallback</button>
            <button type="button" class="teacher-ai-chip" data-ai-provider="gemini" aria-pressed="false" style="text-align:center; padding:8px 10px;">Gemini AI (Direct)</button>
          </div>
          <div id="aiProviderHint" style="font-size:0.75rem; color:var(--text-muted, #64748b); margin-top:5px;">Uses Llama 3.3 70B on Cloudflare Workers AI first; automatically switches to Gemini if Cloudflare is unavailable.</div>
        </div>

        <div style="margin-bottom:12px;">
          <div style="font-size:0.78rem; font-weight:700; color:var(--text-muted, #475569); margin-bottom:6px;">Quick Course Select</div>
          <div class="teacher-ai-chip-row" id="aiCourseChips">
            ${coursePresets
              .map(
                (preset) =>
                  `<button type="button" class="teacher-ai-chip ${preset.toLowerCase() === initialCourse.toLowerCase() ? 'is-active' : ''}" data-ai-course-chip="${escapeHTML(preset)}">${escapeHTML(preset)}</button>`
              )
              .join('')}
          </div>
        </div>

        <div style="display:grid; grid-template-columns:1fr 1fr; gap:12px; margin-bottom:12px;">
          <div class="teacher-inspector-field">
            <label for="aiCourseInput">Course Level *</label>
            <input type="text" class="teacher-inspector-input" id="aiCourseInput" required maxlength="80" value="${escapeHTML(initialCourse)}" placeholder="e.g. HSK2, HSK-Basic, Business Chinese" />
          </div>
          <div class="teacher-inspector-field">
            <label for="aiThemeSelect">Slide Visual Theme</label>
            <select class="teacher-inspector-select" id="aiThemeSelect">
              <option value="jade-studio">Jade Studio (Teal &amp; Ivory)</option>
              <option value="classic-crimson">Classic Crimson</option>
              <option value="cobalt-ink">Cobalt Ink</option>
              <option value="warm-paper">Warm Paper</option>
            </select>
          </div>
        </div>

        <div class="teacher-inspector-field" style="margin-bottom:12px;">
          <label for="aiLessonTitleInput">Lesson Title *</label>
          <input type="text" class="teacher-inspector-input" id="aiLessonTitleInput" required maxlength="160" placeholder="e.g. 还是打车去北大吧" />
        </div>

        <div class="teacher-inspector-field" style="margin-bottom:14px;">
          <label for="aiFocusNotesInput">Teaching Focus / Notes (Optional)</label>
          <textarea class="teacher-inspector-textarea" id="aiFocusNotesInput" maxlength="400" placeholder="e.g. Highlight polite suggestions with 还是……吧, taxi dialogue, and 2 grammar drills."></textarea>
        </div>

        <div class="teacher-ai-error" id="aiGenErrorBox" role="alert" hidden></div>
        <div class="teacher-ai-loading" id="aiGenLoadingBox" hidden>
          <span class="teacher-ai-spinner" aria-hidden="true"></span>
          <span id="aiGenLoadingText">Generating 20–30 Mandarin slides with Cloudflare Workers AI (Gemini backup ready)… this usually takes 20–60 seconds.</span>
        </div>

        <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:14px;">
          <button type="button" class="teacher-btn teacher-btn-secondary" id="aiModalCancelBtn">Cancel</button>
          <button type="submit" class="teacher-btn teacher-btn-ai" id="aiGenerateSubmitBtn">✨ Generate 20–30 Slides</button>
        </div>
      </form>
    `;

    backdrop.hidden = false;
    backdrop.setAttribute('aria-hidden', 'false');

    const closeModal = () => {
      if (isGenerating) return;
      backdrop.hidden = true;
      backdrop.setAttribute('aria-hidden', 'true');
    };
    document.getElementById('aiModalCloseBtn').onclick = closeModal;
    document.getElementById('aiModalCancelBtn').onclick = closeModal;
    backdrop.onclick = (e) => {
      if (e.target === backdrop) closeModal();
    };

    const courseInput = document.getElementById('aiCourseInput');
    const titleInput = document.getElementById('aiLessonTitleInput');
    const focusInput = document.getElementById('aiFocusNotesInput');
    const themeSelect = document.getElementById('aiThemeSelect');
    const errBox = document.getElementById('aiGenErrorBox');
    const loadBox = document.getElementById('aiGenLoadingBox');
    const loadText = document.getElementById('aiGenLoadingText');
    const providerHint = document.getElementById('aiProviderHint');
    const submitBtn = document.getElementById('aiGenerateSubmitBtn');
    const cancelBtn = document.getElementById('aiModalCancelBtn');
    const closeBtn = document.getElementById('aiModalCloseBtn');
    const providerBtns = dialog.querySelectorAll('[data-ai-provider]');

    let selectedProvider = 'cloudflare';
    const syncProviderUi = () => {
      providerBtns.forEach((btn) => {
        const val = String(btn.getAttribute('data-ai-provider') || 'cloudflare');
        const active = val === selectedProvider;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      if (providerHint) {
        providerHint.textContent = selectedProvider === 'cloudflare'
          ? 'Uses Llama 3.3 70B on Cloudflare Workers AI first; automatically switches to Gemini if Cloudflare is unavailable.'
          : 'Calls free-tier Gemini directly without trying Cloudflare Workers AI first.';
      }
      if (loadText) {
        loadText.textContent = selectedProvider === 'cloudflare'
          ? 'Generating 20–30 Mandarin slides with Cloudflare Workers AI (Gemini backup ready)… this usually takes 20–60 seconds.'
          : 'Generating 20–30 Mandarin slides directly with Gemini… this usually takes 20–60 seconds.';
      }
    };
    providerBtns.forEach((btn) => {
      btn.onclick = () => {
        if (isGenerating) return;
        selectedProvider = btn.getAttribute('data-ai-provider') === 'gemini' ? 'gemini' : 'cloudflare';
        syncProviderUi();
      };
    });
    syncProviderUi();

    function syncChips() {
      const cur = String(courseInput?.value || '').trim().toLowerCase();
      dialog.querySelectorAll('[data-ai-course-chip]').forEach((chip) => {
        const val = String(chip.getAttribute('data-ai-course-chip') || '').toLowerCase();
        chip.classList.toggle('is-active', Boolean(cur) && val === cur);
      });
    }

    dialog.querySelectorAll('[data-ai-course-chip]').forEach((chip) => {
      chip.onclick = () => {
        if (isGenerating || !courseInput) return;
        courseInput.value = chip.getAttribute('data-ai-course-chip') || 'HSK2';
        syncChips();
      };
    });
    if (courseInput) {
      courseInput.oninput = syncChips;
    }
    if (titleInput) {
      requestAnimationFrame(() => titleInput.focus());
    }

    document.getElementById('teacherAiGenForm').onsubmit = async (e) => {
      e.preventDefault();
      if (isGenerating) return;
      const course = String(courseInput?.value || '').trim();
      const lessonTitle = String(titleInput?.value || '').trim();
      const focusNotes = String(focusInput?.value || '').trim();
      const accentTheme = String(themeSelect?.value || 'jade-studio').trim();

      if (!course || !lessonTitle) {
        errBox.textContent = 'Please enter both Course Level and Lesson Title.';
        errBox.hidden = false;
        return;
      }

      const api = getAuthApi();
      if (!api || typeof api.generateTeacherAiSlides !== 'function') {
        errBox.textContent = 'AI slide generator service is still loading. Please try again in a moment.';
        errBox.hidden = false;
        return;
      }

      isGenerating = true;
      errBox.hidden = true;
      loadBox.hidden = false;
      submitBtn.disabled = true;
      submitBtn.textContent = 'Generating…';
      cancelBtn.disabled = true;
      closeBtn.disabled = true;
      courseInput.disabled = true;
      titleInput.disabled = true;
      focusInput.disabled = true;
      themeSelect.disabled = true;
      providerBtns.forEach((b) => { b.disabled = true; });

      try {
        const generated = await api.generateTeacherAiSlides({
          course,
          lessonTitle,
          focusNotes,
          accentTheme,
          provider: selectedProvider
        });
        const slides = Array.isArray(generated?.slides) ? generated.slides.map((s) => makeSlide(s)) : [];
        if (slides.length === 0) {
          throw new Error('No slides were returned from AI generation.');
        }

        const userUid = appState.auth?.profile?.uid || appState.auth?.user?.uid || 'teacher';
        const userName = appState.auth?.profile?.username || appState.auth?.user?.displayName || 'Teacher';
        const newDeck = hydrateDeckRecord({
          id: uidShort('pres_ai'),
          title: generated.title || `${course} · ${lessonTitle}`,
          templateLevel: generated.templateLevel || normalizeTemplateLevel(course),
          subject: generated.subject || `${course} AI Lesson Deck`,
          ownerUid: userUid,
          ownerName: userName,
          slideCount: slides.length,
          slides,
          slidesJson: JSON.stringify(slides),
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        });

        appState.decks.unshift(newDeck);
        appState.activeDeckId = newDeck.id;
        appState.activeSlideIndex = 0;
        appState.viewMode = 'studio';
        isGenerating = false;
        closeModal();
        renderRoot();
        await persistDeckNow(newDeck, true);
        if (window.LinguaAuthUI?.showToast) {
          const used = generated?.providerUsed === 'cloudflare' ? 'Cloudflare Workers AI' : 'Gemini AI';
          const toastMsg = generated?.fallbackUsed
            ? `Cloudflare AI unavailable — generated ${slides.length} slides using ${used}.`
            : `Generated ${slides.length} slides using ${used} for "${lessonTitle}".`;
          window.LinguaAuthUI.showToast(toastMsg);
        }
      } catch (err) {
        isGenerating = false;
        loadBox.hidden = true;
        errBox.textContent = err instanceof Error ? err.message : 'AI slide generation failed. Please try again.';
        errBox.hidden = false;
        submitBtn.disabled = false;
        submitBtn.textContent = '✨ Retry AI Generate';
        cancelBtn.disabled = false;
        closeBtn.disabled = false;
        courseInput.disabled = false;
        titleInput.disabled = false;
        focusInput.disabled = false;
        themeSelect.disabled = false;
        providerBtns.forEach((b) => { b.disabled = false; });
      }
    };
  }

  const UPLOAD_QUALITY_STORAGE_KEY = 'jiede_upload_quality_preset';
  const UPLOAD_QUALITY_OPTIONS = [
    { id: 'fast', label: 'Fast', hint: 'Smallest files · best for slow 3G/4G (max 960px WebP)' },
    { id: 'balanced', label: 'Balanced', hint: 'Sharp Chinese text · compact size (max 1280px WebP)' },
    { id: 'high', label: 'High', hint: 'Sharpest detail · larger upload (max 1600px WebP)' }
  ];

  function readSavedUploadQuality() {
    try {
      const saved = String(localStorage.getItem(UPLOAD_QUALITY_STORAGE_KEY) || '').toLowerCase();
      if (saved === 'fast' || saved === 'balanced' || saved === 'high') return saved;
    } catch {}
    return 'balanced';
  }

  function formatBytesLocal(bytes) {
    const n = Math.max(0, Number(bytes) || 0);
    if (n < 1024) return `${Math.round(n)} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }

  function isUploadAbortError(err) {
    if (!err) return false;
    if (err.name === 'AbortError') return true;
    const msg = String(err.message || err).toLowerCase();
    return msg.includes('upload cancelled') || msg.includes('aborted');
  }

  async function runFallbackPool(items, concurrency, worker, signal) {
    const out = new Array(items.length);
    let idx = 0;
    const limit = Math.max(1, Math.min(items.length, concurrency || 3));
    const runners = Array.from({ length: limit }, async () => {
      while (idx < items.length) {
        if (signal && signal.aborted) {
          const e = new Error('Upload cancelled.');
          e.name = 'AbortError';
          throw e;
        }
        const i = idx++;
        out[i] = await worker(items[i], i);
      }
    });
    await Promise.all(runners);
    return out;
  }

  // --- Upload PowerPoint (.pptx) or PDF Modal ---
  function openUploadDeckModal() {
    const backdrop = document.getElementById('teacherModalBackdrop');
    const dialog = document.getElementById('teacherModalDialog');
    if (!backdrop || !dialog) return;

    let selectedFile = null;
    let isUploading = false;
    let activeAbortCtrl = null;
    let selectedQuality = readSavedUploadQuality();

    const activeQualityMeta =
      UPLOAD_QUALITY_OPTIONS.find((q) => q.id === selectedQuality) || UPLOAD_QUALITY_OPTIONS[1];

    dialog.innerHTML = `
      <div style="display:flex; align-items:flex-start; justify-content:space-between; gap:12px; margin-bottom:16px;">
        <div>
          <span class="teacher-eyebrow">Slide Deck Importer</span>
          <h2 style="margin:2px 0 4px; font-size:1.3rem;">Upload Slides from Device</h2>
          <p style="margin:0; font-size:0.88rem; color:var(--text-muted, #64748b);">Import an editable <strong>.pptx</strong> slide deck or a <strong>.pdf</strong> file with automatic image compression for faster uploads.</p>
        </div>
        <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" id="uploadDeckCloseBtn">✕</button>
      </div>

      <div class="teacher-dropzone" id="uploadDeckDropzone" tabindex="0" role="button" aria-label="Choose .pptx or .pdf file">
        <div style="font-size:2rem; margin-bottom:6px;">📤</div>
        <div style="font-weight:700; font-size:0.98rem;" id="uploadDeckFileLabel">Click to browse or drag &amp; drop .pptx / .pdf here</div>
        <div style="font-size:0.8rem; color:var(--text-muted, #64748b); margin-top:4px;">Supports editable .pptx slides (text, images, shapes, audio &amp; notes) and .pdf pages (up to 40 MB)</div>
        <input type="file" id="uploadDeckFileInput" accept=".pptx,.pdf,.ppt" hidden />
      </div>

      <div class="teacher-inspector-field" style="margin-top:12px;">
        <label for="uploadDeckTitleInput">Presentation Title (Optional override)</label>
        <input type="text" class="teacher-inspector-input" id="uploadDeckTitleInput" placeholder="Auto-filled from uploaded filename" />
      </div>

      <div class="teacher-inspector-field" style="margin-top:12px;">
        <label>Upload Quality</label>
        <div class="teacher-quality-selector" role="group" aria-label="Upload compression quality">
          ${UPLOAD_QUALITY_OPTIONS.map(
            (opt) => `
            <button
              type="button"
              class="teacher-quality-btn ${opt.id === selectedQuality ? 'is-active' : ''}"
              data-upload-quality="${opt.id}"
              aria-pressed="${opt.id === selectedQuality ? 'true' : 'false'}"
            >${escapeHTML(opt.label)}</button>
          `
          ).join('')}
        </div>
        <div class="teacher-quality-hint" id="uploadDeckQualityHint">${escapeHTML(activeQualityMeta.hint)}</div>
      </div>

      <div class="teacher-ai-error" id="uploadDeckErr" role="alert" style="margin-top:12px;" hidden></div>
      <div class="teacher-upload-progress" id="uploadDeckProgress" style="margin-top:12px;" hidden>
        <div class="teacher-upload-progress-top">
          <span id="uploadDeckProgressText">Processing presentation…</span>
          <span class="teacher-upload-progress-pct" id="uploadDeckProgressPct">0%</span>
        </div>
        <div class="teacher-upload-progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" id="uploadDeckProgressTrack">
          <div class="teacher-upload-progress-fill" id="uploadDeckProgressFill" style="width:0%;"></div>
        </div>
        <div class="teacher-upload-progress-meta" id="uploadDeckProgressMeta">Compressing &amp; uploading up to 3 items at once with auto-retry</div>
      </div>

      <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:16px;">
        <button type="button" class="teacher-btn teacher-btn-secondary" id="uploadDeckCancelBtn">Cancel</button>
        <button type="button" class="teacher-btn teacher-btn-primary" id="uploadDeckSubmitBtn" disabled>Import &amp; Open Studio</button>
      </div>
    `;

    backdrop.hidden = false;
    backdrop.setAttribute('aria-hidden', 'false');

    const dropzone = document.getElementById('uploadDeckDropzone');
    const fileInput = document.getElementById('uploadDeckFileInput');
    const fileLabel = document.getElementById('uploadDeckFileLabel');
    const titleInput = document.getElementById('uploadDeckTitleInput');
    const qualityHint = document.getElementById('uploadDeckQualityHint');
    const errBox = document.getElementById('uploadDeckErr');
    const progBox = document.getElementById('uploadDeckProgress');
    const progText = document.getElementById('uploadDeckProgressText');
    const progPct = document.getElementById('uploadDeckProgressPct');
    const progFill = document.getElementById('uploadDeckProgressFill');
    const progTrack = document.getElementById('uploadDeckProgressTrack');
    const progMeta = document.getElementById('uploadDeckProgressMeta');
    const cancelBtn = document.getElementById('uploadDeckCancelBtn');
    const closeBtn = document.getElementById('uploadDeckCloseBtn');
    const submitBtn = document.getElementById('uploadDeckSubmitBtn');

    function setProgressUI(percent, text, meta) {
      const p = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
      if (progPct) progPct.textContent = `${p}%`;
      if (progFill) progFill.style.width = `${p}%`;
      if (progTrack) progTrack.setAttribute('aria-valuenow', String(p));
      if (text && progText) progText.textContent = text;
      if (meta && progMeta) progMeta.textContent = meta;
    }

    function setQualityButtonsEnabled(enabled) {
      dialog.querySelectorAll('[data-upload-quality]').forEach((btn) => {
        btn.disabled = !enabled;
      });
    }

    const cancelActiveUpload = () => {
      if (!isUploading || !activeAbortCtrl) return;
      cancelBtn.disabled = true;
      cancelBtn.textContent = 'Cancelling…';
      progText.textContent = 'Cancelling upload…';
      try {
        activeAbortCtrl.abort();
      } catch {}
    };

    const closeModal = () => {
      if (isUploading) {
        cancelActiveUpload();
        return;
      }
      backdrop.hidden = true;
      backdrop.setAttribute('aria-hidden', 'true');
    };
    closeBtn.onclick = closeModal;
    cancelBtn.onclick = closeModal;
    backdrop.onclick = (e) => {
      if (e.target === backdrop && !isUploading) closeModal();
    };

    dialog.querySelectorAll('[data-upload-quality]').forEach((btn) => {
      btn.onclick = () => {
        if (isUploading) return;
        const chosen = btn.getAttribute('data-upload-quality') || 'balanced';
        selectedQuality = chosen;
        try {
          localStorage.setItem(UPLOAD_QUALITY_STORAGE_KEY, chosen);
        } catch {}
        dialog.querySelectorAll('[data-upload-quality]').forEach((b) => {
          const isAct = b.getAttribute('data-upload-quality') === chosen;
          b.classList.toggle('is-active', isAct);
          b.setAttribute('aria-pressed', isAct ? 'true' : 'false');
        });
        const meta = UPLOAD_QUALITY_OPTIONS.find((q) => q.id === chosen);
        if (qualityHint && meta) qualityHint.textContent = meta.hint;
      };
    });

    function handlePickedFile(file) {
      if (!file) return;
      errBox.hidden = true;
      const lower = String(file.name || '').toLowerCase();
      if (lower.endsWith('.ppt')) {
        selectedFile = null;
        submitBtn.disabled = true;
        errBox.textContent =
          'Legacy binary .ppt files cannot be edited directly. Please convert or export your slide deck as .pptx or .pdf first.';
        errBox.hidden = false;
        return;
      }
      if (!lower.endsWith('.pptx') && !lower.endsWith('.pdf')) {
        selectedFile = null;
        submitBtn.disabled = true;
        errBox.textContent = 'Unsupported file type. Please choose a .pptx or .pdf file.';
        errBox.hidden = false;
        return;
      }
      selectedFile = file;
      fileLabel.textContent = `${file.name} (${formatBytesLocal(file.size)})`;
      if (titleInput && !titleInput.value.trim()) {
        titleInput.value = file.name.replace(/\.(pptx|pdf)$/i, '').trim();
      }
      submitBtn.disabled = false;
    }

    dropzone.onclick = () => !isUploading && fileInput.click();
    dropzone.onkeydown = (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && !isUploading) {
        e.preventDefault();
        fileInput.click();
      }
    };
    dropzone.ondragover = (e) => {
      e.preventDefault();
      if (!isUploading) dropzone.classList.add('is-dragover');
    };
    dropzone.ondragleave = () => dropzone.classList.remove('is-dragover');
    dropzone.ondrop = (e) => {
      e.preventDefault();
      dropzone.classList.remove('is-dragover');
      if (!isUploading && e.dataTransfer?.files?.[0]) handlePickedFile(e.dataTransfer.files[0]);
    };
    fileInput.onchange = () => {
      if (fileInput.files?.[0]) handlePickedFile(fileInput.files[0]);
    };

    submitBtn.onclick = async () => {
      if (!selectedFile || isUploading) return;
      const api = getAuthApi();
      if (!api) return;

      isUploading = true;
      activeAbortCtrl = new AbortController();
      const signal = activeAbortCtrl.signal;

      errBox.hidden = true;
      progBox.hidden = false;
      submitBtn.disabled = true;
      setQualityButtonsEnabled(false);
      titleInput.disabled = true;
      closeBtn.disabled = true;
      cancelBtn.disabled = false;
      cancelBtn.textContent = 'Cancel Upload';
      setProgressUI(3, 'Preparing upload…', 'Uploading up to 3 items at once with auto-retry');

      try {
        const lower = String(selectedFile.name || '').toLowerCase();
        const customTitle = String(titleInput?.value || '').trim();
        let importedDeckData = null;

        if (lower.endsWith('.pptx')) {
          setProgressUI(4, 'Parsing slide deck (.pptx) & extracting media…');
          if (typeof api.importTeacherPptx !== 'function') {
            throw new Error('Slide importer is still loading. Please refresh and try again.');
          }
          importedDeckData = await api.importTeacherPptx(
            selectedFile,
            (prog) => {
              if (!prog) return;
              const pct = typeof prog.percent === 'number' ? prog.percent : prog.total ? (prog.current / prog.total) * 95 : 10;
              const saved = Math.max(0, (Number(prog.bytesOriginal) || 0) - (Number(prog.bytesOptimized) || 0));
              const metaParts = [];
              if (saved > 16 * 1024) metaParts.push(`Saved ${formatBytesLocal(saved)}`);
              if (Number(prog.dedupedCount) > 0) metaParts.push(`${prog.dedupedCount} duplicate${prog.dedupedCount === 1 ? '' : 's'} reused`);
              if (Number(prog.retrying) > 0) metaParts.push(`${prog.retrying} retry attempt${prog.retrying === 1 ? '' : 's'}`);
              if (!metaParts.length) metaParts.push('3 parallel uploads · auto-retry enabled');
              setProgressUI(pct, prog.detail || 'Processing slide deck…', metaParts.join(' · '));
            },
            { quality: selectedQuality, signal, concurrency: 3 }
          );
        } else {
          if (!window.LinguaPdfImporter || typeof window.LinguaPdfImporter.renderPdfToSlideImages !== 'function') {
            throw new Error('PDF importer module is still loading. Please refresh and try again.');
          }
          if (typeof api.uploadTeacherMedia !== 'function') {
            throw new Error('Media upload service unavailable.');
          }
          setProgressUI(5, 'Rendering PDF pages…', `Compressing pages in ${selectedQuality} mode`);
          const pdfResult = await window.LinguaPdfImporter.renderPdfToSlideImages(selectedFile, {
            quality: selectedQuality,
            signal,
            onProgress: (done, total) => {
              const pct = 5 + Math.round((done / Math.max(1, total)) * 35);
              setProgressUI(pct, `Rendering & compressing PDF page ${done} of ${total}…`, `${selectedQuality.charAt(0).toUpperCase() + selectedQuality.slice(1)} mode`);
            }
          });
          // Handle both { title, pages } object and legacy array return shape cleanly
          const pages = Array.isArray(pdfResult)
            ? pdfResult
            : Array.isArray(pdfResult?.pages)
            ? pdfResult.pages
            : [];
          if (pages.length === 0) {
            throw new Error('No readable pages were found in this PDF file.');
          }

          const pdfTotalBytes = pages.reduce((acc, p) => acc + (p?.blob?.size || 0), 0);
          const pptxHelpers = window.LinguaPptxImporter || {};
          const runPool =
            typeof pptxHelpers.runWithConcurrencyPool === 'function'
              ? pptxHelpers.runWithConcurrencyPool
              : runFallbackPool;
          const runRetry =
            typeof pptxHelpers.runUploadWithRetry === 'function'
              ? pptxHelpers.runUploadWithRetry
              : async (fn) => fn();

          let uploadedCount = 0;
          let retryCount = 0;
          const uploadedUrls = new Array(pages.length).fill('');
          let skippedPages = 0;

          await runPool(
            pages,
            3,
            async (pageItem, i) => {
              if (signal.aborted) {
                const abortErr = new Error('Upload cancelled.');
                abortErr.name = 'AbortError';
                throw abortErr;
              }
              try {
                const fname = pageItem.filename || `pdf-slide-${i + 1}.webp`;
                const uploaded = await runRetry(
                  () => api.uploadTeacherMedia(pageItem.blob, fname, { signal }),
                  {
                    maxRetries: 2,
                    baseDelayMs: 850,
                    signal,
                    onRetry: (attempt, maxRetries) => {
                      retryCount++;
                      const pct = 40 + Math.round((uploadedCount / pages.length) * 56);
                      setProgressUI(
                        pct,
                        `Retrying page ${i + 1} (${attempt}/${maxRetries})…`,
                        `Total PDF upload size: ${formatBytesLocal(pdfTotalBytes)} · ${retryCount} retry attempt${retryCount === 1 ? '' : 's'}`
                      );
                    }
                  }
                );
                if (uploaded?.url) {
                  uploadedUrls[i] = uploaded.url;
                } else {
                  skippedPages++;
                }
              } catch (err) {
                if (isUploadAbortError(err) || signal.aborted) throw err;
                skippedPages++;
              } finally {
                uploadedCount++;
                const pct = 40 + Math.round((uploadedCount / pages.length) * 56);
                setProgressUI(
                  pct,
                  `Uploading slide ${uploadedCount} of ${pages.length}…`,
                  `Total compressed size: ${formatBytesLocal(pdfTotalBytes)}${retryCount ? ` · ${retryCount} retr${retryCount === 1 ? 'y' : 'ies'}` : ''}`
                );
              }
            },
            signal
          );

          const pdfSlides = [];
          for (let i = 0; i < pages.length; i++) {
            if (!uploadedUrls[i]) continue;
            pdfSlides.push(
              makeSlide({
                layout: 'blank',
                canvasMode: 'freeform',
                backgroundColor: '#ffffff',
                kicker: `PDF Page ${String(i + 1).padStart(2, '0')}`,
                heading: `Slide ${i + 1}`,
                elements: [
                  {
                    id: uidShort('el_pdf'),
                    type: 'image',
                    xPct: 0,
                    yPct: 0,
                    wPct: 100,
                    hPct: 100,
                    zIndex: 1,
                    src: uploadedUrls[i],
                    alt: `${selectedFile.name} Page ${i + 1}`,
                    objectFit: 'contain',
                    borderRadius: 0,
                    opacity: 1
                  }
                ]
              })
            );
          }
          if (pdfSlides.length === 0) {
            throw new Error('Could not upload any PDF slide images. Please check your internet connection and try Fast quality.');
          }
          importedDeckData = {
            title: (pdfResult && pdfResult.title) || selectedFile.name.replace(/\.pdf$/i, '').trim() || 'Imported PDF Deck',
            templateLevel: 'Raw',
            subject: `Imported from ${selectedFile.name}`,
            slides: pdfSlides,
            mediaSkipped: skippedPages,
            bytesOriginal: selectedFile.size,
            bytesOptimized: pdfTotalBytes
          };
        }

        if (signal.aborted) {
          const abortErr = new Error('Upload cancelled.');
          abortErr.name = 'AbortError';
          throw abortErr;
        }

        setProgressUI(99, 'Opening imported deck in Studio…');
        const slides = Array.isArray(importedDeckData?.slides) ? importedDeckData.slides.map((s) => makeSlide(s)) : [];
        if (slides.length === 0) throw new Error('No slides could be imported from this file.');

        const userUid = appState.auth?.profile?.uid || appState.auth?.user?.uid || 'teacher';
        const userName = appState.auth?.profile?.username || appState.auth?.user?.displayName || 'Teacher';
        const newDeck = hydrateDeckRecord({
          id: uidShort('pres_imp'),
          title: customTitle || importedDeckData.title || 'Imported Presentation',
          templateLevel: normalizeTemplateLevel(importedDeckData.templateLevel || 'Raw'),
          subject: importedDeckData.subject || '',
          ownerUid: userUid,
          ownerName: userName,
          slideCount: slides.length,
          slides,
          slidesJson: JSON.stringify(slides),
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        });

        appState.decks.unshift(newDeck);
        appState.activeDeckId = newDeck.id;
        appState.activeSlideIndex = 0;
        appState.selectedElementId = null;
        appState.editingElementId = null;
        appState.viewMode = 'studio';
        isUploading = false;
        activeAbortCtrl = null;
        closeModal();
        renderRoot();
        await persistDeckNow(newDeck, true);
        if (window.LinguaAuthUI?.showToast) {
          const skippedCount = Number(importedDeckData?.mediaSkipped || 0);
          const savedBytes = Math.max(
            0,
            (Number(importedDeckData?.bytesOriginal) || 0) - (Number(importedDeckData?.bytesOptimized) || 0)
          );
          const parts = [`Imported ${slides.length} slide${slides.length === 1 ? '' : 's'} into Studio`];
          if (savedBytes > 24 * 1024) parts.push(`saved ${formatBytesLocal(savedBytes)}`);
          if (skippedCount > 0) parts.push(`${skippedCount} media item${skippedCount === 1 ? '' : 's'} skipped`);
          window.LinguaAuthUI.showToast(parts.join(' · ') + '.');
        }
      } catch (err) {
        const wasCancelled = isUploadAbortError(err) || signal.aborted;
        isUploading = false;
        activeAbortCtrl = null;
        progBox.hidden = true;
        cancelBtn.disabled = false;
        cancelBtn.textContent = 'Cancel';
        closeBtn.disabled = false;
        titleInput.disabled = false;
        setQualityButtonsEnabled(true);
        submitBtn.disabled = !selectedFile;
        if (wasCancelled) {
          errBox.textContent = 'Upload cancelled. You can choose Fast quality for smaller files and try again anytime.';
        } else {
          const rawErrMsg = err instanceof Error ? err.message : 'Slide import failed.';
          const lowerErr = String(rawErrMsg || '').toLowerCase();
          errBox.textContent =
            lowerErr.includes('failed to fetch') || lowerErr.includes('networkerror')
              ? 'Upload interrupted by a weak connection. Try switching Upload Quality to Fast and retry.'
              : rawErrMsg;
        }
        errBox.hidden = false;
      }
    };
  }

  // --- Insert Image Helper (Proportional sizing & Undo support) ---
  function addImageElementToSlide(deck, slide, src, alt, aspectRatio) {
    if (!deck || !slide || !src) return;
    const safeSrc = sanitizeSlideMediaUrl(src);
    if (!safeSrc) return;
    materializeSlideElements(slide, deck);
    pushSlideUndo(slide);
    const maxZ = slide.elements.reduce((m, el) => Math.max(m, Number(el.zIndex) || 1), 1);
    const cascade = (slide.elements.length % 5) * 3;
    const wPct = 42;
    const stageRatio = 16 / 9;
    const imgRatio = Number(aspectRatio) && aspectRatio > 0.1 ? aspectRatio : 4 / 3;
    const hPct = clampPct((wPct * stageRatio) / imgRatio, 12, 76);
    const newEl = {
      id: uidShort('el_img'),
      type: 'image',
      xPct: clampPct(24 + cascade, 2, 100 - wPct),
      yPct: clampPct(18 + cascade, 2, 100 - hPct),
      wPct,
      hPct,
      zIndex: maxZ + 1,
      src: safeSrc,
      alt: String(alt || 'Slide image').slice(0, 120),
      objectFit: 'contain',
      borderRadius: 6,
      opacity: 1
    };
    slide.elements.push(newEl);
    appState.activeTool = 'pointer';
    appState.selectedElementId = newEl.id;
    appState.editingElementId = null;
    scheduleDeckAutosave(deck);
    renderRoot();
  }

  function measureBlobAspectRatio(blobOrUrl) {
    return new Promise((resolve) => {
      try {
        const img = new Image();
        const isBlob = typeof Blob !== 'undefined' && blobOrUrl instanceof Blob;
        const tempUrl = isBlob ? URL.createObjectURL(blobOrUrl) : String(blobOrUrl || '');
        img.onload = () => {
          const r = img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : 4 / 3;
          if (isBlob) URL.revokeObjectURL(tempUrl);
          resolve(r);
        };
        img.onerror = () => {
          if (isBlob) URL.revokeObjectURL(tempUrl);
          resolve(4 / 3);
        };
        img.src = tempUrl;
      } catch (_) {
        resolve(4 / 3);
      }
    });
  }

  async function insertImageBlobViaUpload(blob, filenameHint, deck, slide) {
    const api = getAuthApi();
    if (!api || typeof api.uploadTeacherMedia !== 'function') {
      throw new Error('Media upload service is unavailable.');
    }
    const [uploaded, ratio] = await Promise.all([
      api.uploadTeacherMedia(blob, filenameHint || 'pasted-image.png'),
      measureBlobAspectRatio(blob)
    ]);
    addImageElementToSlide(deck, slide, uploaded.url, filenameHint || 'Slide image', ratio);
  }

  // --- Insert Image Modal (Upload / Copy-Paste / URL) ---
  function openInsertImageModal(deck, slide) {
    const backdrop = document.getElementById('teacherModalBackdrop');
    const dialog = document.getElementById('teacherModalDialog');
    if (!backdrop || !dialog || !deck || !slide) return;

    let busy = false;

    dialog.innerHTML = `
      <div style="display:flex; align-items:flex-start; justify-content:space-between; gap:12px; margin-bottom:14px;">
        <div>
          <span class="teacher-eyebrow">Slide Media</span>
          <h2 style="margin:2px 0 4px; font-size:1.28rem;">Insert Image</h2>
          <p style="margin:0; font-size:0.86rem; color:var(--text-muted, #64748b);">Upload an image file, copy &amp; paste directly from your clipboard, or paste an image URL.</p>
        </div>
        <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" id="imgModalCloseBtn">✕</button>
      </div>

      <div class="teacher-media-modal-grid">
        <div class="teacher-dropzone" id="imgUploadDropzone" tabindex="0" role="button">
          <div style="font-size:1.7rem;">🖼</div>
          <div style="font-weight:700; font-size:0.92rem; margin-top:4px;">Upload from Device</div>
          <div style="font-size:0.78rem; color:var(--text-muted, #64748b);">JPG, PNG, WEBP, GIF, SVG</div>
          <input type="file" id="imgUploadFileInput" accept="image/*" hidden />
        </div>

        <div class="teacher-paste-box" id="imgPasteZone" tabindex="0">
          <div style="font-size:1.7rem;">📋</div>
          <div style="font-weight:700; font-size:0.92rem; margin-top:4px;">Copy &amp; Paste Image</div>
          <div style="font-size:0.78rem; color:var(--text-muted, #64748b); margin-bottom:8px;">Click here and press Ctrl+V / Cmd+V, or click button below</div>
          <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" id="imgReadClipboardBtn">Paste from Clipboard</button>
        </div>
      </div>

      <form id="imgUrlForm" style="margin-top:14px;">
        <label for="imgUrlInput" style="display:block; font-size:0.78rem; font-weight:700; color:var(--text-muted, #475569); margin-bottom:5px;">Or Insert Image URL</label>
        <div style="display:flex; gap:8px;">
          <input type="url" class="teacher-inspector-input" id="imgUrlInput" placeholder="https://example.com/photo.jpg or /assets/..." />
          <button type="submit" class="teacher-btn teacher-btn-primary">Insert URL</button>
        </div>
      </form>

      <div class="teacher-ai-error" id="imgModalErr" role="alert" style="margin-top:12px;" hidden></div>
      <div class="teacher-ai-loading" id="imgModalBusy" style="margin-top:12px;" hidden>
        <span class="teacher-ai-spinner" aria-hidden="true"></span>
        <span>Uploading image to slide…</span>
      </div>
    `;

    backdrop.hidden = false;
    backdrop.setAttribute('aria-hidden', 'false');

    const closeModal = () => {
      if (busy) return;
      backdrop.hidden = true;
      backdrop.setAttribute('aria-hidden', 'true');
    };
    document.getElementById('imgModalCloseBtn').onclick = closeModal;
    backdrop.onclick = (e) => {
      if (e.target === backdrop) closeModal();
    };

    const errBox = document.getElementById('imgModalErr');
    const busyBox = document.getElementById('imgModalBusy');

    async function handleImageBlob(blob, name) {
      if (busy || !blob) return;
      busy = true;
      errBox.hidden = true;
      busyBox.hidden = false;
      try {
        await insertImageBlobViaUpload(blob, name, deck, slide);
        busy = false;
        closeModal();
      } catch (err) {
        busy = false;
        busyBox.hidden = true;
        errBox.textContent = err instanceof Error ? err.message : 'Failed to upload image.';
        errBox.hidden = false;
      }
    }

    const dropzone = document.getElementById('imgUploadDropzone');
    const fileInput = document.getElementById('imgUploadFileInput');
    dropzone.onclick = () => !busy && fileInput.click();
    dropzone.ondragover = (e) => {
      e.preventDefault();
      dropzone.classList.add('is-dragover');
    };
    dropzone.ondragleave = () => dropzone.classList.remove('is-dragover');
    dropzone.ondrop = (e) => {
      e.preventDefault();
      dropzone.classList.remove('is-dragover');
      const f = e.dataTransfer?.files?.[0];
      if (f) void handleImageBlob(f, f.name);
    };
    fileInput.onchange = () => {
      const f = fileInput.files?.[0];
      if (f) void handleImageBlob(f, f.name);
    };

    const pasteZone = document.getElementById('imgPasteZone');
    pasteZone.onpaste = async (e) => {
      const items = Array.from(e.clipboardData?.items || []);
      const imgItem = items.find((it) => it.type && it.type.startsWith('image/'));
      if (imgItem) {
        e.preventDefault();
        const blob = imgItem.getAsFile();
        if (blob) await handleImageBlob(blob, 'pasted-image.png');
        return;
      }
      const txt = e.clipboardData?.getData('text/plain')?.trim() || '';
      if (txt && /^https?:\/\//i.test(txt)) {
        e.preventDefault();
        const ratio = await measureBlobAspectRatio(txt);
        addImageElementToSlide(deck, slide, txt, 'Pasted image', ratio);
        closeModal();
      }
    };

    document.getElementById('imgReadClipboardBtn').onclick = async (e) => {
      e.stopPropagation();
      errBox.hidden = true;
      try {
        if (navigator.clipboard && typeof navigator.clipboard.read === 'function') {
          const clipItems = await navigator.clipboard.read();
          for (const ci of clipItems) {
            const imgType = ci.types.find((t) => t.startsWith('image/'));
            if (imgType) {
              const blob = await ci.getType(imgType);
              await handleImageBlob(blob, 'clipboard-image.png');
              return;
            }
          }
        }
        if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
          const text = (await navigator.clipboard.readText()).trim();
          if (text && /^https?:\/\//i.test(text)) {
            const ratio = await measureBlobAspectRatio(text);
            addImageElementToSlide(deck, slide, text, 'Clipboard image', ratio);
            closeModal();
            return;
          }
        }
        errBox.textContent = 'No image found in clipboard. Copy an image first or press Ctrl+V / Cmd+V directly on the slide.';
        errBox.hidden = false;
      } catch (_) {
        errBox.textContent = 'Clipboard permission blocked — click inside the Paste box or press Ctrl+V / Cmd+V anywhere on the slide.';
        errBox.hidden = false;
      }
    };

    document.getElementById('imgUrlForm').onsubmit = async (e) => {
      e.preventDefault();
      const raw = document.getElementById('imgUrlInput')?.value || '';
      const safe = sanitizeSlideMediaUrl(raw);
      if (!safe) {
        errBox.textContent = 'Please enter a valid http(s) or /assets image URL.';
        errBox.hidden = false;
        return;
      }
      const ratio = await measureBlobAspectRatio(safe);
      addImageElementToSlide(deck, slide, safe, 'Slide image', ratio);
      closeModal();
    };
  }

  // --- Insert Audio Modal ---
  function openInsertAudioModal(deck, slide) {
    const backdrop = document.getElementById('teacherModalBackdrop');
    const dialog = document.getElementById('teacherModalDialog');
    if (!backdrop || !dialog || !deck || !slide) return;

    let busy = false;

    dialog.innerHTML = `
      <div style="display:flex; align-items:flex-start; justify-content:space-between; gap:12px; margin-bottom:14px;">
        <div>
          <span class="teacher-eyebrow">Slide Audio</span>
          <h2 style="margin:2px 0 4px; font-size:1.28rem;">Insert Audio Clip</h2>
          <p style="margin:0; font-size:0.86rem; color:var(--text-muted, #64748b);">Add a playable Mandarin pronunciation or dialogue track directly onto this slide.</p>
        </div>
        <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" id="audModalCloseBtn">✕</button>
      </div>

      <div class="teacher-inspector-field" style="margin-bottom:12px;">
        <label for="audTitleInput">Clip Label (Displayed on slide)</label>
        <input type="text" class="teacher-inspector-input" id="audTitleInput" placeholder="e.g. Lesson Dialogue Audio" value="Mandarin Audio Track" />
      </div>

      <div class="teacher-dropzone" id="audDropzone" tabindex="0" role="button">
        <div style="font-size:1.7rem;">🔊</div>
        <div style="font-weight:700; font-size:0.92rem; margin-top:4px;">Upload Audio File from Device</div>
        <div style="font-size:0.78rem; color:var(--text-muted, #64748b);">MP3, WAV, OGG, M4A, AAC</div>
        <input type="file" id="audFileInput" accept="audio/*,.mp3,.wav,.ogg,.m4a,.aac" hidden />
      </div>

      <form id="audUrlForm" style="margin-top:14px;">
        <label for="audUrlInput" style="display:block; font-size:0.78rem; font-weight:700; color:var(--text-muted, #475569); margin-bottom:5px;">Or Paste Audio URL</label>
        <div style="display:flex; gap:8px;">
          <input type="url" class="teacher-inspector-input" id="audUrlInput" placeholder="https://example.com/track.mp3 or /assets/..." />
          <button type="submit" class="teacher-btn teacher-btn-primary">Insert URL</button>
        </div>
      </form>

      <div class="teacher-ai-error" id="audModalErr" role="alert" style="margin-top:12px;" hidden></div>
      <div class="teacher-ai-loading" id="audModalBusy" style="margin-top:12px;" hidden>
        <span class="teacher-ai-spinner" aria-hidden="true"></span>
        <span>Uploading audio clip…</span>
      </div>
    `;

    backdrop.hidden = false;
    backdrop.setAttribute('aria-hidden', 'false');

    const closeModal = () => {
      if (busy) return;
      backdrop.hidden = true;
      backdrop.setAttribute('aria-hidden', 'true');
    };
    document.getElementById('audModalCloseBtn').onclick = closeModal;
    backdrop.onclick = (e) => {
      if (e.target === backdrop) closeModal();
    };

    const errBox = document.getElementById('audModalErr');
    const busyBox = document.getElementById('audModalBusy');
    const titleInp = document.getElementById('audTitleInput');

    function placeAudioOnSlide(src, fallbackTitle) {
      materializeSlideElements(slide, deck);
      pushSlideUndo(slide);
      const maxZ = slide.elements.reduce((m, el) => Math.max(m, Number(el.zIndex) || 1), 1);
      const cascade = (slide.elements.length % 4) * 3;
      const newEl = {
        id: uidShort('el_aud'),
        type: 'audio',
        xPct: 6 + cascade,
        yPct: clampPct(78 - cascade, 8, 84),
        wPct: 40,
        hPct: 12,
        zIndex: maxZ + 1,
        src,
        title: String(titleInp?.value || fallbackTitle || 'Audio Track').trim().slice(0, 70)
      };
      slide.elements.push(newEl);
      appState.activeTool = 'pointer';
      appState.selectedElementId = newEl.id;
      appState.editingElementId = null;
      scheduleDeckAutosave(deck);
      renderRoot();
    }

    const dropzone = document.getElementById('audDropzone');
    const fileInput = document.getElementById('audFileInput');
    dropzone.onclick = () => !busy && fileInput.click();
    fileInput.onchange = async () => {
      const f = fileInput.files?.[0];
      if (!f || busy) return;
      const api = getAuthApi();
      if (!api || typeof api.uploadTeacherMedia !== 'function') {
        errBox.textContent = 'Media upload service unavailable.';
        errBox.hidden = false;
        return;
      }
      busy = true;
      errBox.hidden = true;
      busyBox.hidden = false;
      try {
        const uploaded = await api.uploadTeacherMedia(f, f.name);
        busy = false;
        closeModal();
        placeAudioOnSlide(uploaded.url, f.name.replace(/\.[^.]+$/, ''));
      } catch (err) {
        busy = false;
        busyBox.hidden = true;
        errBox.textContent = err instanceof Error ? err.message : 'Audio upload failed.';
        errBox.hidden = false;
      }
    };

    document.getElementById('audUrlForm').onsubmit = (e) => {
      e.preventDefault();
      const raw = document.getElementById('audUrlInput')?.value || '';
      const safe = sanitizeSlideMediaUrl(raw);
      if (!safe) {
        errBox.textContent = 'Please enter a valid http(s) or /assets audio URL.';
        errBox.hidden = false;
        return;
      }
      closeModal();
      placeAudioOnSlide(safe, 'Audio Track');
    };
  }

  // --- Fullscreen Live Presentation Stage ---
  function openPresentOverlay() {
    const deck = getActiveDeck();
    if (!deck) return;
    appState.isPresenting = true;
    appState.editingElementId = null;
    appState.selectedElementId = null;
    const overlay = document.getElementById('teacherPresentOverlay');
    if (!overlay) return;
    overlay.hidden = false;
    try {
      if (typeof overlay.requestFullscreen === 'function' && !document.fullscreenElement) {
        void overlay.requestFullscreen().catch(() => {});
      }
    } catch (_) {}
    renderPresentOverlay();
  }

  function closePresentOverlay() {
    appState.isPresenting = false;
    const overlay = document.getElementById('teacherPresentOverlay');
    if (overlay) {
      overlay.hidden = true;
      overlay.innerHTML = '';
    }
    try {
      if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
        void document.exitFullscreen().catch(() => {});
      }
    } catch (_) {}
    const deck = getActiveDeck();
    if (deck) void persistDeckNow(deck, true);
    renderRoot();
  }

  function renderPresentOverlay() {
    const overlay = document.getElementById('teacherPresentOverlay');
    const deck = getActiveDeck();
    if (!overlay || !deck || !appState.isPresenting) return;
    const slides = parseDeckSlides(deck);
    const slide = getActiveSlide();
    if (!slide) return;

    const total = slides.length;
    const idx = appState.activeSlideIndex;
    const counterText = `${String(idx + 1).padStart(2, '0')} / ${String(total).padStart(2, '0')}`;

    overlay.innerHTML = `
      <div class="teacher-present-top">
        <div class="teacher-present-deck-name">${escapeHTML(deck.title)} · <span>${escapeHTML(deck.templateLevel)}</span></div>
        <div style="display:flex; align-items:center; gap:12px;">
          <span class="teacher-save-status" data-teacher-save-status>${escapeHTML(appState.saveStatus)}</span>
          <span class="teacher-present-counter">${counterText}</span>
          <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" id="presentSaveBtn">Save Notes</button>
          <button type="button" class="teacher-btn teacher-btn-accent teacher-btn-sm" id="presentExitBtn">Exit Stage (Esc)</button>
        </div>
      </div>

      <div class="teacher-present-stage-wrap">
        <div class="teacher-slide-frame teacher-present-slide-box" id="presentSlideFrame">
          ${renderSlideContentHTML(deck, slide, idx, total, false)}
          <canvas class="teacher-ink-canvas"></canvas>
          <div class="teacher-notes-layer"></div>
        </div>

        <aside class="teacher-present-notes-drawer" id="presentNotesDrawer" ${appState.notesDrawerOpen ? '' : 'hidden'}>
          <div style="display:flex; align-items:center; justify-content:space-between;">
            <h3>Slide Presenter &amp; Typed Notes</h3>
            <button type="button" class="teacher-tool-btn" id="presentAddCalloutFromDrawer">+ On-Slide Note</button>
          </div>
          <textarea id="presentSpeakerNotesInput" placeholder="Write or type teaching notes for this slide while presenting…">${escapeHTML(slide.speakerNotes || '')}</textarea>
          <div style="font-size:0.78rem; color:#94a3b8;">Notes and pen drawings save per slide automatically.</div>
        </aside>
      </div>

      <div class="teacher-present-dock" id="presentDock">
        <button type="button" class="teacher-tool-btn" id="presentPrevBtn" ${idx <= 0 ? 'disabled' : ''}>← Prev</button>
        <span class="teacher-present-counter" style="padding:0 6px;">${counterText}</span>
        <button type="button" class="teacher-tool-btn" id="presentNextBtn" ${idx >= total - 1 ? 'disabled' : ''}>Next →</button>
        <span style="width:1px; height:22px; background:#334155; margin:0 4px;"></span>
        ${buildAnnotationControlsHTML(true)}
      </div>
    `;

    const frame = document.getElementById('presentSlideFrame');
    bindSlideInteractiveStage(frame, deck, slide, (_event, focusId) => {
      if (focusId && frame) frame.dataset.focusNoteId = focusId;
      renderPresentOverlay();
      scheduleDeckAutosave(deck);
    });

    const dock = document.getElementById('presentDock');
    wireAnnotationToolbar(dock, deck, slide, () => renderPresentOverlay());

    const toggleDrawerBtn = dock?.querySelector('[data-toggle-notes-drawer]');
    if (toggleDrawerBtn) {
      toggleDrawerBtn.onclick = () => {
        appState.notesDrawerOpen = !appState.notesDrawerOpen;
        renderPresentOverlay();
      };
    }

    const addCalloutBtn = document.getElementById('presentAddCalloutFromDrawer');
    if (addCalloutBtn) {
      addCalloutBtn.onclick = () => {
        if (!Array.isArray(slide.typedNotes)) slide.typedNotes = [];
        const note = { id: uidShort('note'), xPct: 14, yPct: 18, text: '' };
        slide.typedNotes.push(note);
        if (frame) frame.dataset.focusNoteId = note.id;
        scheduleDeckAutosave(deck);
        renderPresentOverlay();
      };
    }

    const speakerTa = document.getElementById('presentSpeakerNotesInput');
    if (speakerTa) {
      speakerTa.oninput = () => {
        slide.speakerNotes = speakerTa.value;
        scheduleDeckAutosave(deck);
      };
    }

    document.getElementById('presentPrevBtn').onclick = () => {
      if (appState.activeSlideIndex > 0) {
        appState.activeSlideIndex -= 1;
        renderPresentOverlay();
      }
    };
    document.getElementById('presentNextBtn').onclick = () => {
      if (appState.activeSlideIndex < slides.length - 1) {
        appState.activeSlideIndex += 1;
        renderPresentOverlay();
      }
    };
    document.getElementById('presentSaveBtn').onclick = () => {
      void persistDeckNow(deck, false);
    };
    document.getElementById('presentExitBtn').onclick = closePresentOverlay;
  }

  function getSelectedElement(slide) {
    if (!slide || !Array.isArray(slide.elements) || !appState.selectedElementId) return null;
    return slide.elements.find((el) => el.id === appState.selectedElementId) || null;
  }

  function renderRibbonHTML(deck, slide) {
    const sel = getSelectedElement(slide);
    const isTextOrShape = Boolean(sel && (sel.type === 'textbox' || sel.type === 'shape'));
    const canUndo = Boolean(appState.undoBySlide[slide.id]?.length);
    const canRedo = Boolean(appState.redoBySlide[slide.id]?.length);
    const canPaste = Boolean(appState.copiedElement);

    return `
      <div class="teacher-ppt-ribbon" id="studioPptRibbon">
        <div class="teacher-ppt-ribbon-row">
          <div class="teacher-ppt-ribbon-group">
            <button type="button" class="teacher-tool-btn" id="ribAddTextBtn">+ Text Box</button>
            <button type="button" class="teacher-tool-btn" id="ribAddImageBtn">🖼 Image</button>
            <button type="button" class="teacher-tool-btn" id="ribAddAudioBtn">🔊 Audio</button>
            <div class="teacher-shape-dropdown-wrap">
              <button type="button" class="teacher-tool-btn ${appState.shapePickerOpen ? 'is-active' : ''}" id="ribShapeToggleBtn">▭ Shape ▾</button>
              <div class="teacher-shape-popover" id="ribShapePopover" ${appState.shapePickerOpen ? '' : 'hidden'}>
                ${SHAPE_OPTIONS.map(
                  (s) => `<button type="button" class="teacher-shape-pick-btn" data-insert-shape="${s.id}"><span>${s.icon}</span> ${escapeHTML(s.label)}</button>`
                ).join('')}
              </div>
            </div>
          </div>

          <div class="teacher-ppt-ribbon-group">
            <label class="teacher-bg-picker-pill" title="Slide Background Color">
              <span>Slide Bg</span>
              <input type="color" id="ribSlideBgInput" value="${escapeHTML(/^#[0-9a-f]{6}$/i.test(slide.backgroundColor || '') ? slide.backgroundColor : '#ffffff')}" />
            </label>
            ${
              slide.backgroundColor
                ? `<button type="button" class="teacher-tool-btn" id="ribSlideBgResetBtn" title="Reset to theme background">Reset Bg</button>`
                : ''
            }
          </div>

          <div class="teacher-ppt-ribbon-group">
            <button type="button" class="teacher-tool-btn" id="ribUndoBtn" ${canUndo ? '' : 'disabled'} title="Undo (Ctrl+Z)">↶ Undo</button>
            <button type="button" class="teacher-tool-btn" id="ribRedoBtn" ${canRedo ? '' : 'disabled'} title="Redo (Ctrl+Y)">↷ Redo</button>
            <button type="button" class="teacher-tool-btn" id="ribCopyBtn" ${sel ? '' : 'disabled'} title="Copy (Ctrl+C)">Copy</button>
            <button type="button" class="teacher-tool-btn" id="ribPasteBtn" ${canPaste ? '' : 'disabled'} title="Paste (Ctrl+V)">Paste</button>
            <button type="button" class="teacher-tool-btn" id="ribDupBtn" ${sel ? '' : 'disabled'} title="Duplicate Element">⧉</button>
            <button type="button" class="teacher-tool-btn" id="ribFwdBtn" ${sel ? '' : 'disabled'} title="Bring Forward">⬆</button>
            <button type="button" class="teacher-tool-btn" id="ribBackBtn" ${sel ? '' : 'disabled'} title="Send Backward">⬇</button>
            <button type="button" class="teacher-tool-btn teacher-tool-btn-danger" id="ribDelObjBtn" ${sel ? '' : 'disabled'} title="Delete Selected">🗑 Delete</button>
          </div>
        </div>

        <div class="teacher-ppt-ribbon-row ${isTextOrShape ? '' : 'is-dimmed'}">
          <div class="teacher-ppt-ribbon-group">
            <select class="teacher-ribbon-select" id="ribFontFamilySelect" aria-label="Font Family" ${isTextOrShape ? '' : 'disabled'}>
              ${FONT_OPTIONS.map(
                (f) => `<option value="${f.id}" ${sel?.fontFamily === f.id ? 'selected' : ''}>${escapeHTML(f.label)}</option>`
              ).join('')}
            </select>
            <button type="button" class="teacher-tool-btn" id="ribFontDecBtn" ${isTextOrShape ? '' : 'disabled'}>A-</button>
            <input type="number" min="9" max="96" class="teacher-ribbon-num" id="ribFontSizeInput" value="${Number(sel?.fontSizePt) || 18}" ${isTextOrShape ? '' : 'disabled'} aria-label="Font size pt" />
            <button type="button" class="teacher-tool-btn" id="ribFontIncBtn" ${isTextOrShape ? '' : 'disabled'}>A+</button>
          </div>

          <div class="teacher-ppt-ribbon-group">
            <button type="button" class="teacher-tool-btn ${sel?.bold ? 'is-active' : ''}" id="ribBoldBtn" ${isTextOrShape ? '' : 'disabled'}><strong>B</strong></button>
            <button type="button" class="teacher-tool-btn ${sel?.italic ? 'is-active' : ''}" id="ribItalicBtn" ${isTextOrShape ? '' : 'disabled'}><em>I</em></button>
            <button type="button" class="teacher-tool-btn ${sel?.underline ? 'is-active' : ''}" id="ribUnderlineBtn" ${isTextOrShape ? '' : 'disabled'}><u>U</u></button>
          </div>

          <div class="teacher-ppt-ribbon-group">
            <button type="button" class="teacher-tool-btn ${sel?.align === 'left' || (isTextOrShape && !sel?.align) ? 'is-active' : ''}" data-rib-align="left" ${isTextOrShape ? '' : 'disabled'}>≡L</button>
            <button type="button" class="teacher-tool-btn ${sel?.align === 'center' ? 'is-active' : ''}" data-rib-align="center" ${isTextOrShape ? '' : 'disabled'}>≡C</button>
            <button type="button" class="teacher-tool-btn ${sel?.align === 'right' ? 'is-active' : ''}" data-rib-align="right" ${isTextOrShape ? '' : 'disabled'}>≡R</button>
          </div>

          <div class="teacher-ppt-ribbon-group">
            <span style="font-size:0.74rem; font-weight:700; color:var(--text-muted, #64748b);">Text</span>
            <input type="color" id="ribTextColorInput" value="${escapeHTML(/^#[0-9a-f]{6}$/i.test(sel?.color || '') ? sel.color : '#0f172a')}" ${isTextOrShape ? '' : 'disabled'} />
            <span style="font-size:0.74rem; font-weight:700; color:var(--text-muted, #64748b); margin-left:4px;">Fill</span>
            <input type="color" id="ribFillColorInput" value="${escapeHTML(/^#[0-9a-f]{6}$/i.test(sel?.type === 'shape' ? sel.fillColor || '' : sel?.backgroundColor || '') ? (sel.type === 'shape' ? sel.fillColor : sel.backgroundColor) : '#ffffff')}" ${isTextOrShape ? '' : 'disabled'} />
            <button type="button" class="teacher-tool-btn" id="ribClearFillBtn" ${isTextOrShape ? '' : 'disabled'} title="Transparent Fill">No Fill</button>
            ${
              sel?.type === 'shape'
                ? `
              <span style="font-size:0.74rem; font-weight:700; color:var(--text-muted, #64748b); margin-left:4px;">Border</span>
              <input type="color" id="ribStrokeColorInput" value="${escapeHTML(/^#[0-9a-f]{6}$/i.test(sel.strokeColor || '') ? sel.strokeColor : '#475569')}" />
            `
                : ''
            }
          </div>
        </div>
      </div>
    `;
  }

  function renderStudioInspectorHTML(deck, slide) {
    const sel = getSelectedElement(slide);
    if (!sel) {
      const lessonOptions = resolveLessonOptionList();
      return `
        <div class="teacher-inspector-section-head">Slide Properties &amp; Lesson Link</div>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
          <div class="teacher-inspector-field">
            <label for="inspTheme">Theme Preset</label>
            <select class="teacher-inspector-select" id="inspTheme">
              <option value="jade-studio" ${slide.accentTheme === 'jade-studio' ? 'selected' : ''}>Jade Studio</option>
              <option value="classic-crimson" ${slide.accentTheme === 'classic-crimson' ? 'selected' : ''}>Classic Crimson</option>
              <option value="cobalt-ink" ${slide.accentTheme === 'cobalt-ink' ? 'selected' : ''}>Cobalt Ink</option>
              <option value="warm-paper" ${slide.accentTheme === 'warm-paper' ? 'selected' : ''}>Warm Paper</option>
            </select>
          </div>
          <div class="teacher-inspector-field">
            <label for="inspBgColor">Background Fill</label>
            <input type="color" class="teacher-inspector-input" style="height:36px; padding:3px;" id="inspBgColor" value="${escapeHTML(/^#[0-9a-f]{6}$/i.test(slide.backgroundColor || '') ? slide.backgroundColor : '#ffffff')}" />
          </div>
        </div>

        <div class="teacher-inspector-field">
          <label for="inspDeckLessonSelect">Assign to Lesson</label>
          <select class="teacher-inspector-select" id="inspDeckLessonSelect">
            <option value="">-- Not tagged to a lesson --</option>
            ${lessonOptions
              .map(
                (l) =>
                  `<option value="${escapeHTML(l.id)}" ${deck.lessonId === l.id ? 'selected' : ''}>${escapeHTML(`${l.course || 'HSK 2'} · ${l.title || l.id}`)}</option>`
              )
              .join('')}
          </select>
        </div>

        <label class="teacher-lesson-link-check">
          <input type="checkbox" id="inspLinkLessonDownloadChk" ${deck.linkToLessonDownload && deck.lessonId ? 'checked' : ''} />
          <span>Link to Lesson Page for Student Download (PDF)</span>
        </label>

        <div class="teacher-inspector-field">
          <label for="inspHeading">Slide Label in Sidebar</label>
          <input type="text" class="teacher-inspector-input" id="inspHeading" value="${escapeHTML(slide.heading || '')}" placeholder="Slide title in thumbnail list" />
        </div>

        <div class="teacher-inspector-tip">
          Click any text box, image, audio track, or shape on the canvas to drag, resize, double-click to type, or paste images with <strong>Ctrl/Cmd+V</strong>.
        </div>

        <div class="teacher-inspector-field">
          <label for="inspSpeakerNotes">Typed Presenter Notes (Saved per slide)</label>
          <textarea class="teacher-inspector-textarea" style="min-height:110px;" id="inspSpeakerNotes" placeholder="Type presenter notes or reminders for this slide…">${escapeHTML(slide.speakerNotes || '')}</textarea>
        </div>

        <div class="teacher-inspector-field">
          <label>Slide Objects (${(slide.elements || []).length})</label>
          <div class="teacher-obj-outline-list">
            ${(slide.elements || [])
              .map((el, idx) => {
                const label =
                  el.type === 'image'
                    ? `🖼 Image: ${el.alt || 'Picture'}`
                    : el.type === 'audio'
                    ? `🔊 Audio: ${el.title || 'Clip'}`
                    : el.type === 'shape'
                    ? `▭ Shape: ${(el.text || el.shapeKind || 'Shape').slice(0, 26)}`
                    : `T Text: ${(el.text || 'Empty box').slice(0, 26)}`;
                return `<button type="button" class="teacher-obj-outline-btn" data-select-outline-obj="${escapeHTML(el.id)}">${idx + 1}. ${escapeHTML(label)}</button>`;
              })
              .join('')}
          </div>
        </div>
      `;
    }

    const posFields = `
      <div class="teacher-inspector-geom-grid">
        <div class="teacher-inspector-field"><label>X %</label><input type="number" step="1" min="0" max="96" class="teacher-inspector-input" data-obj-geom="xPct" value="${Math.round(Number(sel.xPct) || 0)}" /></div>
        <div class="teacher-inspector-field"><label>Y %</label><input type="number" step="1" min="0" max="96" class="teacher-inspector-input" data-obj-geom="yPct" value="${Math.round(Number(sel.yPct) || 0)}" /></div>
        <div class="teacher-inspector-field"><label>W %</label><input type="number" step="1" min="4" max="100" class="teacher-inspector-input" data-obj-geom="wPct" value="${Math.round(Number(sel.wPct) || 20)}" /></div>
        <div class="teacher-inspector-field"><label>H %</label><input type="number" step="1" min="2" max="100" class="teacher-inspector-input" data-obj-geom="hPct" value="${Math.round(Number(sel.hPct) || 12)}" /></div>
      </div>
    `;

    let typeControls = '';
    if (sel.type === 'textbox' || sel.type === 'shape') {
      typeControls = `
        <div class="teacher-inspector-field">
          <label for="inspObjText">Text Content</label>
          <textarea class="teacher-inspector-textarea" style="min-height:95px;" id="inspObjText">${escapeHTML(sel.text || '')}</textarea>
        </div>
        ${
          sel.type === 'shape'
            ? `
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
            <div class="teacher-inspector-field">
              <label for="inspShapeKind">Shape Style</label>
              <select class="teacher-inspector-select" id="inspShapeKind">
                ${SHAPE_OPTIONS.map((s) => `<option value="${s.id}" ${sel.shapeKind === s.id ? 'selected' : ''}>${escapeHTML(s.label)}</option>`).join('')}
              </select>
            </div>
            <div class="teacher-inspector-field">
              <label for="inspStrokeWidth">Border px</label>
              <input type="number" min="0" max="10" class="teacher-inspector-input" id="inspStrokeWidth" value="${Number(sel.strokeWidth ?? 2)}" />
            </div>
          </div>
        `
            : ''
        }
        <div class="teacher-inspector-field">
          <label>Quick Text Swatches</label>
          <div style="display:flex; gap:6px; flex-wrap:wrap;">
            ${TEXT_COLORS.map(
              (hex) =>
                `<button type="button" class="teacher-color-swatch ${sel.color === hex ? 'is-active' : ''}" style="background:${hex}; border:1px solid #cbd5e1;" data-obj-swatch="${hex}"></button>`
            ).join('')}
          </div>
        </div>
      `;
    } else if (sel.type === 'image') {
      typeControls = `
        <div class="teacher-inspector-field">
          <label for="inspImgSrc">Image URL</label>
          <input type="text" class="teacher-inspector-input" id="inspImgSrc" value="${escapeHTML(sel.src || '')}" />
        </div>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
          <div class="teacher-inspector-field">
            <label for="inspImgFit">Crop / Fit</label>
            <select class="teacher-inspector-select" id="inspImgFit">
              <option value="contain" ${sel.objectFit !== 'cover' ? 'selected' : ''}>Contain</option>
              <option value="cover" ${sel.objectFit === 'cover' ? 'selected' : ''}>Cover Fill</option>
            </select>
          </div>
          <div class="teacher-inspector-field">
            <label for="inspImgRadius">Corner px</label>
            <input type="number" min="0" max="48" class="teacher-inspector-input" id="inspImgRadius" value="${Number(sel.borderRadius) || 0}" />
          </div>
        </div>
        <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" id="inspReplaceImgBtn">Replace / Upload Image…</button>
      `;
    } else if (sel.type === 'audio') {
      typeControls = `
        <div class="teacher-inspector-field">
          <label for="inspAudTitle">Track Title</label>
          <input type="text" class="teacher-inspector-input" id="inspAudTitle" value="${escapeHTML(sel.title || '')}" />
        </div>
        <div class="teacher-inspector-field">
          <label for="inspAudSrc">Audio Source URL</label>
          <input type="text" class="teacher-inspector-input" id="inspAudSrc" value="${escapeHTML(sel.src || '')}" />
        </div>
        <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" id="inspReplaceAudBtn">Replace Audio Clip…</button>
      `;
    }

    return `
      <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
        <span class="teacher-inspector-section-head">Selected ${escapeHTML(sel.type.toUpperCase())}</span>
        <button type="button" class="teacher-thumb-mini-btn" id="inspBackToSlideBtn">← Slide Notes</button>
      </div>
      ${typeControls}
      ${posFields}
      <div style="display:flex; gap:8px; margin-top:4px;">
        <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" id="inspDupObjBtn" style="flex:1;">⧉ Duplicate</button>
        <button type="button" class="teacher-btn teacher-btn-danger teacher-btn-sm" id="inspDelObjBtn" style="flex:1;">🗑 Delete</button>
      </div>
      <div class="teacher-inspector-field" style="border-top:1px solid var(--border-color, #e2e8f0); padding-top:10px; margin-top:4px;">
        <label for="inspSpeakerNotes">Slide Presenter Notes</label>
        <textarea class="teacher-inspector-textarea" id="inspSpeakerNotes" placeholder="Presenter notes for this slide…">${escapeHTML(slide.speakerNotes || '')}</textarea>
      </div>
    `;
  }

  // --- Studio Workspace View ---
  function renderStudioView(root) {
    const deck = getActiveDeck();
    if (!deck) {
      appState.viewMode = 'library';
      renderLibraryView(root);
      return;
    }
    const slides = parseDeckSlides(deck);
    const slide = getActiveSlide();
    if (!slide) return;
    materializeSlideElements(slide, deck);

    root.innerHTML = `
      <div class="teacher-studio-topbar">
        <div class="teacher-studio-title-group">
          <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" id="studioBackLibraryBtn">← Back to Teaching Slides</button>
          <input type="text" class="teacher-title-input" id="studioDeckTitleInput" value="${escapeHTML(deck.title)}" aria-label="Slide Deck Title" />
          <select class="teacher-level-select" id="studioDeckLevelSelect" aria-label="Template Level">
            ${TEMPLATE_CATALOG.map(
              (t) => `<option value="${escapeHTML(t.level)}" ${deck.templateLevel === t.level ? 'selected' : ''}>${escapeHTML(t.code)}</option>`
            ).join('')}
          </select>
        </div>
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
          <span class="teacher-save-status" data-teacher-save-status>${escapeHTML(appState.saveStatus)}</span>
          <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" id="studioExportPdfBtn">Export PDF</button>
          <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" id="studioExportPptxBtn">Export PPTX</button>
          <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" id="studioSaveNowBtn">Save</button>
          <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" id="studioAddSlideBtn">+ Add Slide</button>
          <button type="button" class="teacher-btn teacher-btn-accent" id="studioPresentBtn">▶ Present Fullscreen</button>
        </div>
      </div>

      <div class="teacher-studio-grid">
        <!-- Left Slide Rail -->
        <aside class="teacher-rail" id="studioSlideRail" aria-label="Slides List">
          <div class="teacher-rail-head">
            <span>SLIDES (${slides.length})</span>
            <button type="button" class="teacher-thumb-mini-btn" id="railAddSlideBtn">+ New</button>
          </div>
          ${slides
            .map(
              (s, i) => `
            <div class="teacher-thumb-item ${i === appState.activeSlideIndex ? 'is-active' : ''}" data-select-slide="${i}">
              <div class="teacher-thumb-top">
                <span>${String(i + 1).padStart(2, '0')}</span>
                <span>${(s.inkStrokes?.length || 0) + (s.typedNotes?.length || 0) > 0 ? '✎' : ''}</span>
              </div>
              <div class="teacher-thumb-title">${escapeHTML(s.heading || s.hanzi || (s.elements?.[0]?.text ? s.elements[0].text.split('\n')[0] : '') || `Slide ${i + 1}`)}</div>
              <div class="teacher-thumb-actions">
                <button type="button" class="teacher-thumb-mini-btn" data-slide-up="${i}" title="Move up" ${i === 0 ? 'disabled' : ''}>↑</button>
                <button type="button" class="teacher-thumb-mini-btn" data-slide-down="${i}" title="Move down" ${i === slides.length - 1 ? 'disabled' : ''}>↓</button>
                <button type="button" class="teacher-thumb-mini-btn" data-slide-dup="${i}" title="Duplicate">⧉</button>
                <button type="button" class="teacher-thumb-mini-btn" data-slide-del="${i}" title="Delete" ${slides.length <= 1 ? 'disabled' : ''}>✕</button>
              </div>
            </div>
          `
            )
            .join('')}
        </aside>

        <!-- Center Stage Slide Ribbon, Prev/Next Bar, Canvas Preview & Draw Toolbar -->
        <section class="teacher-stage-col" aria-label="Slide Canvas">
          ${renderRibbonHTML(deck, slide)}
          <div class="teacher-slide-nav-bar" role="navigation" aria-label="Slide Navigation">
            <button
              type="button"
              class="teacher-slide-nav-btn"
              id="studioPrevSlideBtn"
              ${appState.activeSlideIndex <= 0 ? 'disabled' : ''}
              title="Previous Slide"
            >‹ Prev</button>
            <span class="teacher-slide-nav-counter">Slide ${appState.activeSlideIndex + 1} / ${slides.length}</span>
            <button
              type="button"
              class="teacher-slide-nav-btn"
              id="studioNextSlideBtn"
              ${appState.activeSlideIndex >= slides.length - 1 ? 'disabled' : ''}
              title="Next Slide"
            >Next ›</button>
          </div>
          <div class="teacher-slide-frame" id="studioSlideFrame">
            ${renderSlideContentHTML(deck, slide, appState.activeSlideIndex, slides.length, true)}
            <canvas class="teacher-ink-canvas"></canvas>
            <div class="teacher-notes-layer"></div>
          </div>
          <div class="teacher-anno-toolbar" id="studioAnnoToolbar">
            ${buildAnnotationControlsHTML(false)}
          </div>
        </section>

        <!-- Right Object & Slide Inspector -->
        <aside class="teacher-inspector" aria-label="Slide & Object Inspector">
          ${renderStudioInspectorHTML(deck, slide)}
        </aside>
      </div>
    `;

    // Restore left slide rail scroll position & keep active slide comfortably visible with neighbors (e.g. 9, 10, 11)
    const railEl = document.getElementById('studioSlideRail');
    if (railEl) {
      if (studioRailScrollState.deckId === deck.id) {
        railEl.scrollTop = studioRailScrollState.scrollTop;
        railEl.scrollLeft = studioRailScrollState.scrollLeft;
      } else {
        studioRailScrollState.deckId = deck.id;
        studioRailScrollState.scrollTop = 0;
        studioRailScrollState.scrollLeft = 0;
      }
      const activeThumb = railEl.querySelector(`.teacher-thumb-item[data-select-slide="${appState.activeSlideIndex}"]`);
      if (activeThumb) {
        const railRect = railEl.getBoundingClientRect();
        const thumbRect = activeThumb.getBoundingClientRect();
        const isHorizontal = railEl.scrollWidth > railEl.clientWidth + 4 && railEl.scrollHeight <= railEl.clientHeight + 4;
        if (isHorizontal) {
          const padX = Math.max(thumbRect.width + 10, Math.round(railEl.clientWidth * 0.22));
          const leftEdge = thumbRect.left - railRect.left + railEl.scrollLeft;
          const rightEdge = leftEdge + thumbRect.width;
          if (leftEdge < railEl.scrollLeft + padX) {
            railEl.scrollLeft = Math.max(0, leftEdge - padX);
          } else if (rightEdge > railEl.scrollLeft + railEl.clientWidth - padX) {
            railEl.scrollLeft = Math.max(0, rightEdge + padX - railEl.clientWidth);
          }
        } else {
          // Leave room for at least one neighbor above and below so slide 9, 10, and 11 stay visible together
          const padY = Math.max(thumbRect.height + 12, Math.round(railEl.clientHeight * 0.2));
          const topEdge = thumbRect.top - railRect.top + railEl.scrollTop;
          const bottomEdge = topEdge + thumbRect.height;
          if (topEdge < railEl.scrollTop + padY) {
            railEl.scrollTop = Math.max(0, topEdge - padY);
          } else if (bottomEdge > railEl.scrollTop + railEl.clientHeight - padY) {
            railEl.scrollTop = Math.max(0, bottomEdge + padY - railEl.clientHeight);
          }
        }
        studioRailScrollState.scrollTop = railEl.scrollTop;
        studioRailScrollState.scrollLeft = railEl.scrollLeft;
      }
      railEl.addEventListener(
        'scroll',
        () => {
          studioRailScrollState.deckId = deck.id;
          studioRailScrollState.scrollTop = railEl.scrollTop;
          studioRailScrollState.scrollLeft = railEl.scrollLeft;
        },
        { passive: true }
      );
    }

    const goToSlideIndex = (nextIdx) => {
      const clamped = Math.max(0, Math.min(slides.length - 1, Number(nextIdx) || 0));
      if (clamped === appState.activeSlideIndex) return;
      appState.activeSlideIndex = clamped;
      appState.selectedElementId = null;
      appState.editingElementId = null;
      appState.shapePickerOpen = false;
      renderRoot();
    };
    const prevSlideBtn = document.getElementById('studioPrevSlideBtn');
    const nextSlideBtn = document.getElementById('studioNextSlideBtn');
    if (prevSlideBtn) prevSlideBtn.onclick = () => goToSlideIndex(appState.activeSlideIndex - 1);
    if (nextSlideBtn) nextSlideBtn.onclick = () => goToSlideIndex(appState.activeSlideIndex + 1);

    // Wire Topbar & Slide Rail
    document.getElementById('studioBackLibraryBtn').onclick = () => {
      void persistDeckNow(deck, true);
      appState.selectedElementId = null;
      appState.editingElementId = null;
      appState.viewMode = 'library';
      renderRoot();
    };
    document.getElementById('studioExportPdfBtn').onclick = () => void exportDeckPdfNow(deck);
    document.getElementById('studioExportPptxBtn').onclick = () => void exportDeckPptxNow(deck);
    document.getElementById('studioSaveNowBtn').onclick = () => void persistDeckNow(deck, false);
    document.getElementById('studioPresentBtn').onclick = openPresentOverlay;

    const addNewSlide = () => {
      slides.push(
        makeSlide({
          layout: 'blank',
          canvasMode: 'freeform',
          accentTheme: slide.accentTheme || 'jade-studio',
          heading: `Slide ${slides.length + 1}`,
          elements: [
            {
              id: uidShort('el'),
              type: 'textbox',
              xPct: 8,
              yPct: 14,
              wPct: 84,
              hPct: 16,
              zIndex: 1,
              text: 'Double-click to edit slide heading',
              fontFamily: 'sans',
              fontSizePt: 26,
              color: '#0f172a',
              backgroundColor: 'transparent',
              bold: true,
              align: 'center'
            }
          ]
        })
      );
      appState.activeSlideIndex = slides.length - 1;
      appState.selectedElementId = null;
      appState.editingElementId = null;
      scheduleDeckAutosave(deck);
      renderRoot();
    };
    document.getElementById('studioAddSlideBtn').onclick = addNewSlide;
    document.getElementById('railAddSlideBtn').onclick = addNewSlide;

    document.getElementById('studioDeckTitleInput').oninput = (e) => {
      deck.title = e.target.value;
      scheduleDeckAutosave(deck);
      const footerLeft = document.querySelector('#studioSlideFrame .teacher-slide-footer-overlay span:first-child');
      if (footerLeft) footerLeft.textContent = deck.title || 'JiedeEdu Teacher Studio';
    };
    document.getElementById('studioDeckLevelSelect').onchange = (e) => {
      deck.templateLevel = e.target.value;
      scheduleDeckAutosave(deck);
      renderRoot();
    };

    root.querySelectorAll('[data-select-slide]').forEach((el) => {
      el.onclick = (e) => {
        if (e.target.closest('button')) return;
        appState.activeSlideIndex = Number(el.getAttribute('data-select-slide')) || 0;
        appState.selectedElementId = null;
        appState.editingElementId = null;
        appState.shapePickerOpen = false;
        renderRoot();
      };
    });
    root.querySelectorAll('[data-slide-up]').forEach((btn) => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const i = Number(btn.getAttribute('data-slide-up'));
        if (i > 0) {
          const tmp = slides[i - 1];
          slides[i - 1] = slides[i];
          slides[i] = tmp;
          appState.activeSlideIndex = i - 1;
          scheduleDeckAutosave(deck);
          renderRoot();
        }
      };
    });
    root.querySelectorAll('[data-slide-down]').forEach((btn) => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const i = Number(btn.getAttribute('data-slide-down'));
        if (i < slides.length - 1) {
          const tmp = slides[i + 1];
          slides[i + 1] = slides[i];
          slides[i] = tmp;
          appState.activeSlideIndex = i + 1;
          scheduleDeckAutosave(deck);
          renderRoot();
        }
      };
    });
    root.querySelectorAll('[data-slide-dup]').forEach((btn) => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const i = Number(btn.getAttribute('data-slide-dup'));
        const copy = makeSlide(JSON.parse(JSON.stringify(slides[i])));
        copy.id = uidShort('sl');
        slides.splice(i + 1, 0, copy);
        appState.activeSlideIndex = i + 1;
        appState.selectedElementId = null;
        scheduleDeckAutosave(deck);
        renderRoot();
      };
    });
    root.querySelectorAll('[data-slide-del]').forEach((btn) => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const i = Number(btn.getAttribute('data-slide-del'));
        if (slides.length <= 1) return;
        slides.splice(i, 1);
        appState.activeSlideIndex = Math.min(appState.activeSlideIndex, slides.length - 1);
        appState.selectedElementId = null;
        scheduleDeckAutosave(deck);
        renderRoot();
      };
    });

    // Stage Canvas + PowerPoint Drag/Resize/Inline Edit
    const studioFrame = document.getElementById('studioSlideFrame');
    bindPowerPointStageObjects(studioFrame, deck, slide, () => renderRoot());
    bindSlideInteractiveStage(studioFrame, deck, slide, (_evt, focusId) => {
      if (focusId && studioFrame) studioFrame.dataset.focusNoteId = focusId;
      renderRoot();
      scheduleDeckAutosave(deck);
    });
    wireAnnotationToolbar(document.getElementById('studioAnnoToolbar'), deck, slide, () => renderRoot());

    // Wire PowerPoint Ribbon Insert & Formatting Controls
    function nextMaxZ() {
      return (slide.elements || []).reduce((m, el) => Math.max(m, Number(el.zIndex) || 1), 1) + 1;
    }

    function insertTextBox() {
      pushSlideUndo(slide);
      const cascade = ((slide.elements || []).length % 6) * 3;
      const el = {
        id: uidShort('el_txt'),
        type: 'textbox',
        xPct: clampPct(18 + cascade, 4, 52),
        yPct: clampPct(24 + cascade, 6, 70),
        wPct: 44,
        hPct: 16,
        zIndex: nextMaxZ(),
        text: 'Double-click to edit text',
        fontFamily: 'sans',
        fontSizePt: 20,
        color: '#0f172a',
        backgroundColor: 'transparent',
        bold: false,
        italic: false,
        underline: false,
        align: 'left'
      };
      slide.elements.push(el);
      appState.activeTool = 'pointer';
      appState.selectedElementId = el.id;
      appState.editingElementId = el.id;
      appState.shapePickerOpen = false;
      scheduleDeckAutosave(deck);
      renderRoot();
    }

    function insertShape(shapeKind) {
      pushSlideUndo(slide);
      const cascade = ((slide.elements || []).length % 6) * 3;
      const isLine = shapeKind === 'line';
      const el = {
        id: uidShort('el_shp'),
        type: 'shape',
        shapeKind,
        xPct: clampPct(22 + cascade, 4, 60),
        yPct: clampPct(26 + cascade, 6, 74),
        wPct: isLine ? 38 : shapeKind === 'circle' ? 22 : 34,
        hPct: isLine ? 4 : shapeKind === 'circle' ? 32 : 20,
        zIndex: nextMaxZ(),
        fillColor: shapeKind === 'callout' ? '#fef9c3' : shapeKind === 'arrow' ? '#0d9488' : isLine ? 'transparent' : '#e0f2fe',
        strokeColor: shapeKind === 'arrow' ? '#0f766e' : '#0284c7',
        strokeWidth: 2,
        text: isLine || shapeKind === 'arrow' ? '' : 'Shape text',
        fontFamily: 'sans',
        fontSizePt: 16,
        color: '#0f172a',
        bold: true,
        italic: false,
        underline: false,
        align: 'center'
      };
      slide.elements.push(el);
      appState.activeTool = 'pointer';
      appState.selectedElementId = el.id;
      appState.editingElementId = null;
      appState.shapePickerOpen = false;
      scheduleDeckAutosave(deck);
      renderRoot();
    }

    function deleteSelectedObj() {
      if (!appState.selectedElementId) return;
      pushSlideUndo(slide);
      slide.elements = (slide.elements || []).filter((x) => x.id !== appState.selectedElementId);
      appState.selectedElementId = null;
      appState.editingElementId = null;
      scheduleDeckAutosave(deck);
      renderRoot();
    }

    function duplicateSelectedObj() {
      const sel = getSelectedElement(slide);
      if (!sel) return;
      pushSlideUndo(slide);
      const copy = JSON.parse(JSON.stringify(sel));
      copy.id = uidShort('el');
      copy.xPct = clampPct((Number(copy.xPct) || 0) + 3, 0, Math.max(0, 100 - (Number(copy.wPct) || 20)));
      copy.yPct = clampPct((Number(copy.yPct) || 0) + 3, 0, Math.max(0, 100 - (Number(copy.hPct) || 12)));
      copy.zIndex = nextMaxZ();
      slide.elements.push(copy);
      appState.selectedElementId = copy.id;
      scheduleDeckAutosave(deck);
      renderRoot();
    }

    function refreshSelectedObjectInStage(sel) {
      if (!studioFrame || !sel) return;
      const existingSurface = studioFrame.querySelector('.teacher-slide-surface');
      const wrapper = document.createElement('div');
      wrapper.innerHTML = renderSlideContentHTML(deck, slide, appState.activeSlideIndex, slides.length, true);
      const nextSurface = wrapper.firstElementChild;
      if (existingSurface && nextSurface) {
        existingSurface.replaceWith(nextSurface);
        bindPowerPointStageObjects(studioFrame, deck, slide, () => renderRoot());
      }
    }

    document.getElementById('ribAddTextBtn').onclick = insertTextBox;
    document.getElementById('ribAddImageBtn').onclick = () => {
      appState.shapePickerOpen = false;
      openInsertImageModal(deck, slide);
    };
    document.getElementById('ribAddAudioBtn').onclick = () => {
      appState.shapePickerOpen = false;
      openInsertAudioModal(deck, slide);
    };
    document.getElementById('ribShapeToggleBtn').onclick = () => {
      appState.shapePickerOpen = !appState.shapePickerOpen;
      renderRoot();
    };
    root.querySelectorAll('[data-insert-shape]').forEach((btn) => {
      btn.onclick = () => insertShape(btn.getAttribute('data-insert-shape') || 'rect');
    });

    const ribBg = document.getElementById('ribSlideBgInput');
    if (ribBg) {
      ribBg.oninput = (e) => {
        slide.backgroundColor = e.target.value;
        scheduleDeckAutosave(deck);
        const surf = studioFrame?.querySelector('.teacher-slide-surface');
        if (surf) surf.style.background = slide.backgroundColor;
      };
    }
    const ribBgReset = document.getElementById('ribSlideBgResetBtn');
    if (ribBgReset) {
      ribBgReset.onclick = () => {
        pushSlideUndo(slide);
        slide.backgroundColor = '';
        scheduleDeckAutosave(deck);
        renderRoot();
      };
    }

    document.getElementById('ribUndoBtn').onclick = () => {
      if (undoSlideChanges(slide, deck)) renderRoot();
    };
    document.getElementById('ribRedoBtn').onclick = () => {
      if (redoSlideChanges(slide, deck)) renderRoot();
    };
    document.getElementById('ribCopyBtn').onclick = () => {
      const sel = getSelectedElement(slide);
      if (sel) {
        appState.copiedElement = JSON.parse(JSON.stringify(sel));
        renderRoot();
      }
    };
    document.getElementById('ribPasteBtn').onclick = () => {
      if (!appState.copiedElement) return;
      pushSlideUndo(slide);
      const pasted = JSON.parse(JSON.stringify(appState.copiedElement));
      pasted.id = uidShort('el');
      pasted.xPct = clampPct((Number(pasted.xPct) || 10) + 3, 0, Math.max(0, 100 - (Number(pasted.wPct) || 20)));
      pasted.yPct = clampPct((Number(pasted.yPct) || 10) + 3, 0, Math.max(0, 100 - (Number(pasted.hPct) || 12)));
      pasted.zIndex = nextMaxZ();
      slide.elements.push(pasted);
      appState.selectedElementId = pasted.id;
      scheduleDeckAutosave(deck);
      renderRoot();
    };
    document.getElementById('ribDupBtn').onclick = duplicateSelectedObj;
    document.getElementById('ribDelObjBtn').onclick = deleteSelectedObj;
    document.getElementById('ribFwdBtn').onclick = () => {
      const sel = getSelectedElement(slide);
      if (!sel) return;
      pushSlideUndo(slide);
      sel.zIndex = nextMaxZ();
      scheduleDeckAutosave(deck);
      renderRoot();
    };
    document.getElementById('ribBackBtn').onclick = () => {
      const sel = getSelectedElement(slide);
      if (!sel) return;
      pushSlideUndo(slide);
      const minZ = (slide.elements || []).reduce((m, el) => Math.min(m, Number(el.zIndex) || 1), 1);
      sel.zIndex = Math.max(0, minZ - 1);
      scheduleDeckAutosave(deck);
      renderRoot();
    };

    const sel = getSelectedElement(slide);
    if (sel && (sel.type === 'textbox' || sel.type === 'shape')) {
      document.getElementById('ribFontFamilySelect').onchange = (e) => {
        pushSlideUndo(slide);
        sel.fontFamily = e.target.value;
        scheduleDeckAutosave(deck);
        renderRoot();
      };
      document.getElementById('ribFontDecBtn').onclick = () => {
        pushSlideUndo(slide);
        sel.fontSizePt = Math.max(9, (Number(sel.fontSizePt) || 18) - 2);
        scheduleDeckAutosave(deck);
        renderRoot();
      };
      document.getElementById('ribFontIncBtn').onclick = () => {
        pushSlideUndo(slide);
        sel.fontSizePt = Math.min(96, (Number(sel.fontSizePt) || 18) + 2);
        scheduleDeckAutosave(deck);
        renderRoot();
      };
      document.getElementById('ribFontSizeInput').onchange = (e) => {
        pushSlideUndo(slide);
        sel.fontSizePt = Math.max(9, Math.min(96, Number(e.target.value) || 18));
        scheduleDeckAutosave(deck);
        renderRoot();
      };
      document.getElementById('ribBoldBtn').onclick = () => {
        pushSlideUndo(slide);
        sel.bold = !sel.bold;
        scheduleDeckAutosave(deck);
        renderRoot();
      };
      document.getElementById('ribItalicBtn').onclick = () => {
        pushSlideUndo(slide);
        sel.italic = !sel.italic;
        scheduleDeckAutosave(deck);
        renderRoot();
      };
      document.getElementById('ribUnderlineBtn').onclick = () => {
        pushSlideUndo(slide);
        sel.underline = !sel.underline;
        scheduleDeckAutosave(deck);
        renderRoot();
      };
      root.querySelectorAll('[data-rib-align]').forEach((btn) => {
        btn.onclick = () => {
          pushSlideUndo(slide);
          sel.align = btn.getAttribute('data-rib-align') || 'left';
          scheduleDeckAutosave(deck);
          renderRoot();
        };
      });
      document.getElementById('ribTextColorInput').oninput = (e) => {
        sel.color = e.target.value;
        scheduleDeckAutosave(deck);
        refreshSelectedObjectInStage(sel);
      };
      document.getElementById('ribFillColorInput').oninput = (e) => {
        if (sel.type === 'shape') sel.fillColor = e.target.value;
        else sel.backgroundColor = e.target.value;
        scheduleDeckAutosave(deck);
        refreshSelectedObjectInStage(sel);
      };
      document.getElementById('ribClearFillBtn').onclick = () => {
        pushSlideUndo(slide);
        if (sel.type === 'shape') sel.fillColor = 'transparent';
        else sel.backgroundColor = 'transparent';
        scheduleDeckAutosave(deck);
        renderRoot();
      };
      const strokeInp = document.getElementById('ribStrokeColorInput');
      if (strokeInp) {
        strokeInp.oninput = (e) => {
          sel.strokeColor = e.target.value;
          scheduleDeckAutosave(deck);
          refreshSelectedObjectInStage(sel);
        };
      }
    }

    // Wire Right Inspector Controls
    const speakerNotesEl = document.getElementById('inspSpeakerNotes');
    if (speakerNotesEl) {
      speakerNotesEl.oninput = (e) => {
        slide.speakerNotes = e.target.value;
        scheduleDeckAutosave(deck);
      };
    }

    if (!sel) {
      const inspLessonSel = document.getElementById('inspDeckLessonSelect');
      if (inspLessonSel) {
        inspLessonSel.onchange = (e) => {
          void updateDeckLessonTagAndDownload(deck, e.target.value, Boolean(deck.linkToLessonDownload && e.target.value));
        };
      }
      const inspDownloadChk = document.getElementById('inspLinkLessonDownloadChk');
      if (inspDownloadChk) {
        inspDownloadChk.onchange = (e) => {
          const checked = Boolean(e.target.checked);
          let targetLesson = deck.lessonId;
          if (checked && !targetLesson) {
            const firstOpt = resolveLessonOptionList()[0];
            if (firstOpt) targetLesson = String(firstOpt.id || '');
          }
          void updateDeckLessonTagAndDownload(deck, targetLesson, checked);
        };
      }
      const inspTheme = document.getElementById('inspTheme');
      if (inspTheme) {
        inspTheme.onchange = (e) => {
          slide.accentTheme = e.target.value;
          slide.backgroundColor = '';
          scheduleDeckAutosave(deck);
          renderRoot();
        };
      }
      const inspBgColor = document.getElementById('inspBgColor');
      if (inspBgColor) {
        inspBgColor.oninput = (e) => {
          slide.backgroundColor = e.target.value;
          scheduleDeckAutosave(deck);
          const surf = studioFrame?.querySelector('.teacher-slide-surface');
          if (surf) surf.style.background = slide.backgroundColor;
        };
      }
      const inspHeading = document.getElementById('inspHeading');
      if (inspHeading) {
        inspHeading.oninput = (e) => {
          slide.heading = e.target.value;
          scheduleDeckAutosave(deck);
          const thumbTitle = root.querySelector(`.teacher-thumb-item[data-select-slide="${appState.activeSlideIndex}"] .teacher-thumb-title`);
          if (thumbTitle) thumbTitle.textContent = slide.heading || `Slide ${appState.activeSlideIndex + 1}`;
        };
      }
      root.querySelectorAll('[data-select-outline-obj]').forEach((btn) => {
        btn.onclick = () => {
          appState.activeTool = 'pointer';
          appState.selectedElementId = btn.getAttribute('data-select-outline-obj');
          renderRoot();
        };
      });
    } else {
      const backSlideBtn = document.getElementById('inspBackToSlideBtn');
      if (backSlideBtn) {
        backSlideBtn.onclick = () => {
          appState.selectedElementId = null;
          appState.editingElementId = null;
          renderRoot();
        };
      }
      document.getElementById('inspDupObjBtn').onclick = duplicateSelectedObj;
      document.getElementById('inspDelObjBtn').onclick = deleteSelectedObj;

      root.querySelectorAll('[data-obj-geom]').forEach((inp) => {
        inp.onchange = () => {
          pushSlideUndo(slide);
          const key = inp.getAttribute('data-obj-geom');
          const val = Number(inp.value);
          if (key === 'wPct') sel.wPct = clampPct(val, 4, 100 - (Number(sel.xPct) || 0));
          else if (key === 'hPct') sel.hPct = clampPct(val, 2, 100 - (Number(sel.yPct) || 0));
          else if (key === 'xPct') sel.xPct = clampPct(val, 0, Math.max(0, 100 - (Number(sel.wPct) || 4)));
          else if (key === 'yPct') sel.yPct = clampPct(val, 0, Math.max(0, 100 - (Number(sel.hPct) || 2)));
          scheduleDeckAutosave(deck);
          renderRoot();
        };
      });

      const objText = document.getElementById('inspObjText');
      if (objText) {
        objText.oninput = (e) => {
          sel.text = e.target.value;
          scheduleDeckAutosave(deck);
          refreshSelectedObjectInStage(sel);
        };
      }
      const shapeKind = document.getElementById('inspShapeKind');
      if (shapeKind) {
        shapeKind.onchange = (e) => {
          pushSlideUndo(slide);
          sel.shapeKind = e.target.value;
          scheduleDeckAutosave(deck);
          renderRoot();
        };
      }
      const strokeW = document.getElementById('inspStrokeWidth');
      if (strokeW) {
        strokeW.onchange = (e) => {
          pushSlideUndo(slide);
          sel.strokeWidth = Math.max(0, Math.min(10, Number(e.target.value) || 0));
          scheduleDeckAutosave(deck);
          renderRoot();
        };
      }
      root.querySelectorAll('[data-obj-swatch]').forEach((btn) => {
        btn.onclick = () => {
          pushSlideUndo(slide);
          sel.color = btn.getAttribute('data-obj-swatch') || '#0f172a';
          scheduleDeckAutosave(deck);
          renderRoot();
        };
      });

      const imgSrc = document.getElementById('inspImgSrc');
      if (imgSrc) {
        imgSrc.onchange = (e) => {
          const safe = sanitizeSlideMediaUrl(e.target.value);
          if (safe) {
            pushSlideUndo(slide);
            sel.src = safe;
            scheduleDeckAutosave(deck);
            renderRoot();
          }
        };
      }
      const imgFit = document.getElementById('inspImgFit');
      if (imgFit) {
        imgFit.onchange = (e) => {
          pushSlideUndo(slide);
          sel.objectFit = e.target.value === 'cover' ? 'cover' : 'contain';
          scheduleDeckAutosave(deck);
          renderRoot();
        };
      }
      const imgRad = document.getElementById('inspImgRadius');
      if (imgRad) {
        imgRad.onchange = (e) => {
          pushSlideUndo(slide);
          sel.borderRadius = Math.max(0, Math.min(48, Number(e.target.value) || 0));
          scheduleDeckAutosave(deck);
          renderRoot();
        };
      }
      const replaceImgBtn = document.getElementById('inspReplaceImgBtn');
      if (replaceImgBtn) {
        replaceImgBtn.onclick = () => openInsertImageModal(deck, slide);
      }

      const audTitle = document.getElementById('inspAudTitle');
      if (audTitle) {
        audTitle.oninput = (e) => {
          sel.title = e.target.value;
          scheduleDeckAutosave(deck);
          refreshSelectedObjectInStage(sel);
        };
      }
      const audSrc = document.getElementById('inspAudSrc');
      if (audSrc) {
        audSrc.onchange = (e) => {
          const safe = sanitizeSlideMediaUrl(e.target.value);
          if (safe) {
            pushSlideUndo(slide);
            sel.src = safe;
            scheduleDeckAutosave(deck);
            renderRoot();
          }
        };
      }
      const replaceAudBtn = document.getElementById('inspReplaceAudBtn');
      if (replaceAudBtn) {
        replaceAudBtn.onclick = () => openInsertAudioModal(deck, slide);
      }
    }
  }

  // --- Teaching Slides Library View (Platform-agnostic + HSK 2 lesson link + PDF/PPTX Export) ---
  function renderLibraryView(root) {
    const filterLevels = ['All', 'Raw', 'HSK-Basic', 'HSK01', 'HSK02', 'HSK03', 'HSK04', 'HSK05', 'HSK06'];
    const lessonOptions = resolveLessonOptionList();
    const q = appState.searchQuery.trim().toLowerCase();
    const filteredDecks = appState.decks.filter((d) => {
      if (appState.filterLevel !== 'All' && normalizeTemplateLevel(d.templateLevel) !== appState.filterLevel) {
        return false;
      }
      if (appState.slidesLessonFilter !== 'All') {
        if (appState.slidesLessonFilter === 'UNASSIGNED') {
          if (d.lessonId) return false;
        } else if (appState.slidesLessonFilter === 'DOWNLOADABLE') {
          if (!d.linkToLessonDownload || !d.lessonId) return false;
        } else if (d.lessonId !== appState.slidesLessonFilter) {
          return false;
        }
      }
      if (!q) return true;
      return (
        String(d.title || '').toLowerCase().includes(q) ||
        String(d.subject || '').toLowerCase().includes(q) ||
        String(d.templateLevel || '').toLowerCase().includes(q) ||
        String(d.lessonTitle || '').toLowerCase().includes(q) ||
        String(d.lessonId || '').toLowerCase().includes(q)
      );
    });

    root.innerHTML = `
      <section class="teacher-hero-bar">
        <div>
          <span class="teacher-eyebrow">Teaching Slides &amp; Slide Studio</span>
          <h1>Teaching Slides</h1>
          <p class="teacher-hero-sub">Build, import (.pptx / .pdf), and export slide decks organized by HSK 2 lesson. Toggle student PDF download per lesson.</p>
        </div>
        <div class="teacher-hero-actions">
          <button type="button" class="teacher-btn teacher-btn-ai" id="teacherAiGenBtn">AI Generate Slides</button>
          <button type="button" class="teacher-btn teacher-btn-secondary" id="teacherUploadDeckBtn">Import PPTX / PDF</button>
          <button type="button" class="teacher-btn teacher-btn-secondary" id="teacherNewRawBtn">+ Blank Deck</button>
          <button type="button" class="teacher-btn teacher-btn-primary" id="teacherNewTemplateBtn">+ HSK Template</button>
        </div>
      </section>

      <section class="teacher-quick-templates">
        <div class="teacher-section-head">
          <h2>Start Quickly with Editable Templates</h2>
          <span style="font-size:0.84rem; color:var(--text-muted, #64748b);">Click any template card to create an editable slide deck</span>
        </div>
        <div class="teacher-template-grid">
          ${TEMPLATE_CATALOG.slice(0, 6)
            .map(
              (tpl) => `
            <button type="button" class="teacher-tpl-card" data-quick-tpl="${escapeHTML(tpl.level)}">
              <span class="teacher-tpl-code">${escapeHTML(tpl.code)}</span>
              <span class="teacher-tpl-title">${escapeHTML(tpl.title)}</span>
              <span class="teacher-tpl-meta">${escapeHTML(tpl.description)}</span>
            </button>
          `
            )
            .join('')}
        </div>
      </section>

      <section>
        <div class="teacher-section-head">
          <h2>Saved Slide Decks (${filteredDecks.length})</h2>
          ${renderRefreshStatusBadge(appState.refreshingDecks, 'decks')}
        </div>

        <div class="teacher-filter-row">
          <div class="teacher-filter-tabs" role="tablist">
            ${filterLevels
              .map(
                (lvl) =>
                  `<button type="button" class="teacher-filter-btn ${appState.filterLevel === lvl ? 'is-active' : ''}" data-filter-level="${escapeHTML(lvl)}">${escapeHTML(lvl === 'Raw' ? 'Blank / Raw' : lvl)}</button>`
              )
              .join('')}
          </div>
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <select class="teacher-filter-select" id="teacherSlidesLessonFilter" aria-label="Filter by Lesson">
              <option value="All" ${appState.slidesLessonFilter === 'All' ? 'selected' : ''}>All Lessons</option>
              <option value="DOWNLOADABLE" ${appState.slidesLessonFilter === 'DOWNLOADABLE' ? 'selected' : ''}>Linked for Student PDF Download</option>
              <option value="UNASSIGNED" ${appState.slidesLessonFilter === 'UNASSIGNED' ? 'selected' : ''}>Not Tagged to Lesson</option>
              ${lessonOptions
                .map(
                  (l) =>
                    `<option value="${escapeHTML(l.id)}" ${appState.slidesLessonFilter === l.id ? 'selected' : ''}>${escapeHTML(`${l.course || 'HSK 2'} · ${l.title || l.id}`)}</option>`
                )
                .join('')}
            </select>
            <input type="search" class="teacher-search-input" id="teacherLibrarySearch" value="${escapeHTML(appState.searchQuery)}" placeholder="Search slide decks…" aria-label="Search slide decks" />
          </div>
        </div>

        ${
          appState.loadingDecks
            ? `<div class="teacher-gate-card"><p>Loading saved slide decks…</p></div>`
            : filteredDecks.length === 0
            ? `<div class="teacher-gate-card" style="margin:24px auto;">
                 <h2>No slide decks found</h2>
                 <p>Import a .pptx or .pdf deck, let AI generate a lesson deck, or pick a template above.</p>
                 <div style="display:flex; justify-content:center; gap:10px; flex-wrap:wrap;">
                   <button type="button" class="teacher-btn teacher-btn-ai" id="emptyAiCreateBtn">AI Generate Slides</button>
                   <button type="button" class="teacher-btn teacher-btn-secondary" id="emptyUploadBtn">Import PPTX / PDF</button>
                   <button type="button" class="teacher-btn teacher-btn-primary" id="emptyCreateBtn">+ Create Deck</button>
                 </div>
               </div>`
            : `<div class="teacher-decks-grid">
                ${filteredDecks
                  .map((d) => {
                    const count = d.summaryOnly ? (Number(d.slideCount) || 0) : parseDeckSlides(d).length;
                    const updatedStr = d.updatedAt ? String(d.updatedAt).slice(0, 10) : '';
                    const isLinkedDownload = Boolean(d.linkToLessonDownload && d.lessonId);
                    const isOpening = appState.openingDeckId === d.id;
                    return `
                    <article class="teacher-deck-card">
                      <div>
                        <div class="teacher-deck-meta-line">
                          <span>${escapeHTML(d.templateLevel)}${d.lessonTitle ? ` · ${escapeHTML(d.lessonTitle)}` : ''}</span>
                          <span style="font-variant-numeric:tabular-nums;">${count} slide${count === 1 ? '' : 's'}</span>
                        </div>
                        <h3>${escapeHTML(d.title)}</h3>
                        <p class="teacher-deck-sub">${escapeHTML(d.subject || 'Editable Mandarin slide deck')}${updatedStr ? ` · Updated ${escapeHTML(updatedStr)}` : ''}</p>
                      </div>

                      <div class="teacher-deck-lesson-bar">
                        <label style="font-size:0.75rem; font-weight:700; color:var(--text-muted, #475569); display:block; margin-bottom:4px;">Tag to HSK 2 Lesson</label>
                        <select class="teacher-filter-select" style="width:100%;" data-deck-lesson-select="${escapeHTML(d.id)}" aria-label="Tag deck to lesson">
                          <option value="">-- Not tagged to a lesson --</option>
                          ${lessonOptions
                            .map(
                              (l) =>
                                `<option value="${escapeHTML(l.id)}" ${d.lessonId === l.id ? 'selected' : ''}>${escapeHTML(`${l.course || 'HSK 2'} · ${l.title || l.id}`)}</option>`
                            )
                            .join('')}
                        </select>
                        <label class="teacher-lesson-link-check" style="margin-top:8px;">
                          <input type="checkbox" data-deck-download-flag="${escapeHTML(d.id)}" ${isLinkedDownload ? 'checked' : ''} />
                          <span>Link to Lesson Page for student PDF download</span>
                        </label>
                      </div>

                      <div class="teacher-deck-actions">
                        <button type="button" class="teacher-btn teacher-btn-accent teacher-btn-sm" data-deck-present="${escapeHTML(d.id)}" ${isOpening ? 'disabled' : ''}>${isOpening ? 'Opening…' : '▶ Present'}</button>
                        <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" data-deck-edit="${escapeHTML(d.id)}" ${isOpening ? 'disabled' : ''}>${isOpening ? 'Opening…' : 'Edit Slides'}</button>
                        <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" data-deck-export-pdf="${escapeHTML(d.id)}" ${isOpening ? 'disabled' : ''}>Export PDF</button>
                        <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" data-deck-export-pptx="${escapeHTML(d.id)}" ${isOpening ? 'disabled' : ''}>Export PPTX</button>
                        <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" data-deck-dup="${escapeHTML(d.id)}" ${isOpening ? 'disabled' : ''}>Duplicate</button>
                        <button type="button" class="teacher-btn teacher-btn-danger teacher-btn-sm" data-deck-del="${escapeHTML(d.id)}" ${isOpening ? 'disabled' : ''}>Delete</button>
                      </div>
                    </article>
                  `;
                  })
                  .join('')}
              </div>`
        }
      </section>
    `;

    document.getElementById('teacherAiGenBtn').onclick = () => openAiGeneratorModal('HSK2');
    document.getElementById('teacherUploadDeckBtn').onclick = openUploadDeckModal;
    document.getElementById('teacherNewRawBtn').onclick = () => openCreateModal('Raw');
    document.getElementById('teacherNewTemplateBtn').onclick = () => openCreateModal('HSK-Basic');
    const emptyCreateBtn = document.getElementById('emptyCreateBtn');
    if (emptyCreateBtn) emptyCreateBtn.onclick = () => openCreateModal('HSK-Basic');
    const emptyUploadBtn = document.getElementById('emptyUploadBtn');
    if (emptyUploadBtn) emptyUploadBtn.onclick = openUploadDeckModal;
    const emptyAiCreateBtn = document.getElementById('emptyAiCreateBtn');
    if (emptyAiCreateBtn) emptyAiCreateBtn.onclick = () => openAiGeneratorModal('HSK2');

    root.querySelectorAll('[data-quick-tpl]').forEach((btn) => {
      btn.onclick = () => openCreateModal(btn.getAttribute('data-quick-tpl') || 'Raw');
    });

    root.querySelectorAll('[data-filter-level]').forEach((btn) => {
      btn.onclick = () => {
        appState.filterLevel = btn.getAttribute('data-filter-level') || 'All';
        renderRoot();
      };
    });

    const lessonSelFilter = document.getElementById('teacherSlidesLessonFilter');
    if (lessonSelFilter) {
      lessonSelFilter.onchange = (e) => {
        appState.slidesLessonFilter = e.target.value || 'All';
        renderRoot();
      };
    }

    const searchEl = document.getElementById('teacherLibrarySearch');
    if (searchEl) {
      searchEl.oninput = () => {
        appState.searchQuery = searchEl.value;
        const pos = searchEl.selectionStart || searchEl.value.length;
        renderRoot();
        const nextSearch = document.getElementById('teacherLibrarySearch');
        if (nextSearch) {
          nextSearch.focus();
          try { nextSearch.setSelectionRange(pos, pos); } catch (_) {}
        }
      };
    }

    root.querySelectorAll('[data-deck-lesson-select]').forEach((selEl) => {
      selEl.onchange = () => {
        const deck = appState.decks.find((x) => x.id === selEl.getAttribute('data-deck-lesson-select'));
        if (!deck) return;
        const nextLesson = selEl.value || '';
        void updateDeckLessonTagAndDownload(deck, nextLesson, Boolean(deck.linkToLessonDownload && nextLesson));
      };
    });

    root.querySelectorAll('[data-deck-download-flag]').forEach((chkEl) => {
      chkEl.onchange = () => {
        const deck = appState.decks.find((x) => x.id === chkEl.getAttribute('data-deck-download-flag'));
        if (!deck) return;
        const checked = Boolean(chkEl.checked);
        let nextLesson = deck.lessonId;
        if (checked && !nextLesson) {
          const firstLesson = lessonOptions[0];
          if (firstLesson) nextLesson = String(firstLesson.id || '');
        }
        void updateDeckLessonTagAndDownload(deck, nextLesson, checked);
      };
    });

    root.querySelectorAll('[data-deck-export-pdf]').forEach((btn) => {
      btn.onclick = () => {
        const deck = appState.decks.find((x) => x.id === btn.getAttribute('data-deck-export-pdf'));
        if (deck) void exportDeckPdfNow(deck);
      };
    });

    root.querySelectorAll('[data-deck-export-pptx]').forEach((btn) => {
      btn.onclick = () => {
        const deck = appState.decks.find((x) => x.id === btn.getAttribute('data-deck-export-pptx'));
        if (deck) void exportDeckPptxNow(deck);
      };
    });

    root.querySelectorAll('[data-deck-present]').forEach((btn) => {
      btn.onclick = async () => {
        const target = appState.decks.find((x) => x.id === btn.getAttribute('data-deck-present'));
        if (!target) return;
        try {
          const full = await ensureDeckHydrated(target);
          if (!full) return;
          appState.activeDeckId = full.id;
          appState.activeSlideIndex = 0;
          appState.viewMode = 'studio';
          openPresentOverlay();
        } catch (err) {
          window.LinguaAuthUI?.showToast?.(err instanceof Error ? err.message : 'Could not open presentation.', 'error');
        }
      };
    });

    root.querySelectorAll('[data-deck-edit]').forEach((btn) => {
      btn.onclick = async () => {
        const target = appState.decks.find((x) => x.id === btn.getAttribute('data-deck-edit'));
        if (!target) return;
        try {
          const full = await ensureDeckHydrated(target);
          if (!full) return;
          appState.activeDeckId = full.id;
          appState.activeSlideIndex = 0;
          appState.selectedElementId = null;
          appState.editingElementId = null;
          appState.viewMode = 'studio';
          renderRoot();
        } catch (err) {
          window.LinguaAuthUI?.showToast?.(err instanceof Error ? err.message : 'Could not open presentation.', 'error');
        }
      };
    });

    root.querySelectorAll('[data-deck-dup]').forEach((btn) => {
      btn.onclick = async () => {
        const rawSource = appState.decks.find((x) => x.id === btn.getAttribute('data-deck-dup'));
        if (!rawSource) return;
        try {
          const source = await ensureDeckHydrated(rawSource);
          if (!source) return;
          const copySlides = JSON.parse(JSON.stringify(parseDeckSlides(source)));
          const copy = hydrateDeckRecord({
            ...source,
            id: uidShort('pres'),
            title: `${source.title} (Copy)`,
            linkToLessonDownload: false,
            summaryOnly: false,
            slides: copySlides,
            slidesJson: JSON.stringify(copySlides),
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          });
          appState.decks.unshift(copy);
          renderRoot();
          await persistDeckNow(copy, true);
        } catch (err) {
          window.LinguaAuthUI?.showToast?.(err instanceof Error ? err.message : 'Could not duplicate presentation.', 'error');
        }
      };
    });

    root.querySelectorAll('[data-deck-del]').forEach((btn) => {
      btn.onclick = async () => {
        const id = btn.getAttribute('data-deck-del');
        if (!id) return;
        const target = appState.decks.find((x) => x.id === id);
        appState.decks = appState.decks.filter((x) => x.id !== id);
        if (appState.activeDeckId === id) {
          appState.activeDeckId = null;
          appState.viewMode = 'library';
        }
        renderRoot();
        const api = getAuthApi();
        if (api && typeof api.deleteTeacherPresentation === 'function') {
          await api.deleteTeacherPresentation(id).catch(() => {});
        }
        if (window.LinguaAuthUI?.showToast && target) {
          window.LinguaAuthUI.showToast(`Deleted "${target.title}".`);
        }
      };
    });
  }

  // --- Shared Analytics Helpers for Dashboard, My Classes, and Student Progress ---
  function computeStudentSkillSummary(student, lessonFilterId) {
    const skillProgress = student?.skillProgress && typeof student.skillProgress === 'object' ? student.skillProgress : {};
    const skills = ['listening', 'reading', 'writing', 'speaking'];
    const totals = {
      listening: { sumPct: 0, count: 0, attempts: 0 },
      reading: { sumPct: 0, count: 0, attempts: 0 },
      writing: { sumPct: 0, count: 0, attempts: 0 },
      speaking: { sumPct: 0, count: 0, attempts: 0 }
    };
    const entries =
      lessonFilterId && lessonFilterId !== 'all'
        ? skillProgress[lessonFilterId]
          ? [skillProgress[lessonFilterId]]
          : []
        : Object.values(skillProgress);

    entries.forEach((lessonMap) => {
      if (!lessonMap || typeof lessonMap !== 'object') return;
      skills.forEach((sk) => {
        const stat = lessonMap[sk];
        const attemptsVal = Number(stat?.attempted ?? stat?.attempts) || 0;
        const scoreVal = Number(stat?.bestScore ?? stat?.scorePct) || 0;
        if (stat && (attemptsVal > 0 || scoreVal > 0)) {
          totals[sk].sumPct += scoreVal;
          totals[sk].count += 1;
          totals[sk].attempts += attemptsVal;
        }
      });
    });

    const averages = {};
    let overallSum = 0;
    let overallCount = 0;
    skills.forEach((sk) => {
      if (totals[sk].count > 0) {
        const avg = Math.round(totals[sk].sumPct / totals[sk].count);
        averages[sk] = { pct: avg, attempts: totals[sk].attempts };
        overallSum += avg;
        overallCount += 1;
      } else {
        averages[sk] = { pct: null, attempts: 0 };
      }
    });

    return {
      skills: averages,
      overallPct: overallCount > 0 ? Math.round(overallSum / overallCount) : null
    };
  }

  const TEACHER_TAB_ORDER = ['video', 'listening', 'reading', 'writing', 'speaking', 'bonus'];
  const TEACHER_TAB_LABELS = {
    video: 'Video',
    listening: 'Listening',
    reading: 'Reading',
    writing: 'Writing',
    speaking: 'Speaking',
    bonus: 'Bonus'
  };

  function parseTeacherStudentLessonProgressMap(student) {
    const raw = student?.lessonProgressJson;
    if (!raw) return {};
    if (window.LinguaAuth && typeof window.LinguaAuth.parseLessonProgressMap === 'function') {
      try {
        return window.LinguaAuth.parseLessonProgressMap(raw) || {};
      } catch (_) {}
    }
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
      } catch (_) {
        return {};
      }
    }
    return typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  }

  function resolveTeacherLessonTitle(lessonId) {
    const clean = String(lessonId || '').trim();
    if (!clean) return 'Lesson';
    const options = resolveLessonOptionList();
    const norm = clean.toLowerCase();
    const match = options.find((l) => String(l.id || '').trim().toLowerCase() === norm);
    return match ? String(match.title || match.id || clean).trim() : clean;
  }

  function resolveTeacherLessonExpectedTotalTabs(lessonId) {
    const norm = String(lessonId || '').trim().toLowerCase();
    if (!norm) return 0;
    const bonusRows = Array.isArray(appState.workbook?.sheets?.Bonus) ? appState.workbook.sheets.Bonus : [];
    const hasBonus = bonusRows.some((b) => {
      const lid = String(b?.lessonId || b?.lesson_id || '').trim().toLowerCase();
      if (lid !== norm) return false;
      const cat = String(b?.category || '').trim().toLowerCase();
      return Boolean(
        (cat === 'video' && b?.url) ||
        (cat === 'image' && b?.url) ||
        (cat === 'file' && b?.url) ||
        (cat === 'note' && (b?.content || b?.title || b?.description)) ||
        b?.url ||
        b?.content
      );
    });
    if (hasBonus) return 6;
    return bonusRows.length > 0 ? 5 : 0;
  }

  function formatTeacherLessonTabEntry(lessonId, lessonMap, completedSet, userLessonEntry) {
    const cleanId = String(lessonId || '').trim();
    const normId = cleanId.toLowerCase();
    const isCompleted = completedSet.has(normId);
    const expectedTotalTabs = resolveTeacherLessonExpectedTotalTabs(cleanId);
    const skillTp =
      lessonMap && typeof lessonMap === 'object' && lessonMap.tabProgress && typeof lessonMap.tabProgress === 'object'
        ? lessonMap.tabProgress
        : null;
    let tp = userLessonEntry && typeof userLessonEntry === 'object' ? userLessonEntry : skillTp;
    if (userLessonEntry && skillTp) {
      const uMs = Date.parse(String(userLessonEntry.updatedAt || '')) || 0;
      const sMs = Date.parse(String(skillTp.updatedAt || '')) || 0;
      const uReset = Number(userLessonEntry.progressPct) === 0 && (!Array.isArray(userLessonEntry.completedTabs) || userLessonEntry.completedTabs.length === 0) && !userLessonEntry.isCompleted;
      const sReset = Number(skillTp.progressPct) === 0 && (!Array.isArray(skillTp.completedTabs) || skillTp.completedTabs.length === 0) && !skillTp.isCompleted;
      if (uReset && uMs >= sMs) tp = userLessonEntry;
      else if (sReset && sMs > uMs) tp = skillTp;
      else {
        const mergedTabs = Array.from(new Set([
          ...(Array.isArray(userLessonEntry.completedTabs) ? userLessonEntry.completedTabs : []),
          ...(Array.isArray(skillTp.completedTabs) ? skillTp.completedTabs : [])
        ]));
        const totalTabs = Math.max(Number(userLessonEntry.totalTabs) || 0, Number(skillTp.totalTabs) || 0, expectedTotalTabs, mergedTabs.length);
        const isDoneMerged = Boolean(userLessonEntry.isCompleted || skillTp.isCompleted || (totalTabs > 0 && mergedTabs.length >= totalTabs));
        const pctMerged = isDoneMerged
          ? 100
          : totalTabs > 0 && mergedTabs.length > 0
          ? Math.round((mergedTabs.length / totalTabs) * 100)
          : Math.max(Number(userLessonEntry.progressPct) || 0, Number(skillTp.progressPct) || 0);
        tp = {
          ...(uMs >= sMs ? userLessonEntry : skillTp),
          completedTabs: mergedTabs,
          totalTabs: totalTabs || undefined,
          progressPct: pctMerged,
          isCompleted: isDoneMerged,
          updatedAt: uMs >= sMs ? (userLessonEntry.updatedAt || skillTp.updatedAt) : (skillTp.updatedAt || userLessonEntry.updatedAt)
        };
      }
    }

    if (isCompleted || (tp && (tp.isCompleted || Number(tp.progressPct) >= 100))) {
      return {
        lessonId: cleanId,
        title: resolveTeacherLessonTitle(cleanId),
        pct: 100,
        isCompleted: true,
        statusLabel: '✓ Completed (All Tabs)',
        detailLabel: '100% finished',
        badgeClass: 'is-done',
        updatedAt: String(tp?.updatedAt || '')
      };
    }

    if (tp) {
      const doneTabs = Array.isArray(tp.completedTabs)
        ? tp.completedTabs.map((t) => String(t || '').trim().toLowerCase()).filter((t) => TEACHER_TAB_ORDER.includes(t))
        : [];
      const lastTab = String(tp.lastCompletedTab || '').trim().toLowerCase() || (doneTabs.length ? doneTabs[doneTabs.length - 1] : '');
      const highestTab = String(tp.highestUnlockedTab || 'video').trim().toLowerCase();
      const rawTotal = Number(tp.totalTabs) || 0;
      const isPracticeOnly = rawTotal > 0 && rawTotal <= 4 && !doneTabs.includes('video') && highestTab !== 'video';
      const totalTabs = isPracticeOnly
        ? Math.max(doneTabs.length, rawTotal)
        : Math.max(doneTabs.length, rawTotal, expectedTotalTabs);
      const computedPct =
        totalTabs > 0 && doneTabs.length > 0
          ? Math.round((doneTabs.length / totalTabs) * 100)
          : Math.round(Number(tp.progressPct) || 0);
      const pct = Math.max(0, Math.min(99, computedPct));
      if (lastTab && TEACHER_TAB_LABELS[lastTab]) {
        const nextLabel = highestTab && highestTab !== lastTab && TEACHER_TAB_LABELS[highestTab]
          ? ` → ${TEACHER_TAB_LABELS[highestTab]}`
          : '';
        return {
          lessonId: cleanId,
          title: resolveTeacherLessonTitle(cleanId),
          pct,
          isCompleted: false,
          statusLabel: `Up to ${TEACHER_TAB_LABELS[lastTab]}${nextLabel}`,
          detailLabel: `${pct}% done`,
          badgeClass: 'is-active',
          updatedAt: String(tp.updatedAt || '')
        };
      }
      if (pct > 0 || (highestTab && highestTab !== 'video')) {
        return {
          lessonId: cleanId,
          title: resolveTeacherLessonTitle(cleanId),
          pct,
          isCompleted: false,
          statusLabel: `At ${TEACHER_TAB_LABELS[highestTab] || 'Video'}`,
          detailLabel: `${pct}% done`,
          badgeClass: 'is-active',
          updatedAt: String(tp.updatedAt || '')
        };
      }
    }

    if (lessonMap && typeof lessonMap === 'object') {
      const activeSkills = ['speaking', 'writing', 'reading', 'listening'].filter((sk) => {
        const st = lessonMap[sk];
        return st && (Number(st.attempted ?? st.attempts) > 0 || Number(st.bestScore ?? st.scorePct) > 0);
      });
      if (activeSkills.length > 0) {
        const furthest = activeSkills[0];
        const idx = Math.max(1, TEACHER_TAB_ORDER.indexOf(furthest));
        const approxPct = Math.min(95, Math.round((idx / 5) * 100));
        return {
          lessonId: cleanId,
          title: resolveTeacherLessonTitle(cleanId),
          pct: approxPct,
          isCompleted: false,
          statusLabel: `In ${TEACHER_TAB_LABELS[furthest] || furthest}`,
          detailLabel: `${approxPct}% est.`,
          badgeClass: 'is-active',
          updatedAt: ''
        };
      }
    }

    return null;
  }

  function computeStudentLessonTabTrace(student, lessonFilterId) {
    const skillProgress = student?.skillProgress && typeof student.skillProgress === 'object' ? student.skillProgress : {};
    const userLpMap = parseTeacherStudentLessonProgressMap(student);
    const completedIds = Array.isArray(student?.completedLessonIds) ? student.completedLessonIds : [];
    const completedSet = new Set(completedIds.map((id) => String(id || '').trim().toLowerCase()).filter(Boolean));

    const findEntryByNorm = (obj, targetNorm) => {
      if (!obj || typeof obj !== 'object') return null;
      const matchedKey = Object.keys(obj).find((k) => String(k || '').trim().toLowerCase() === targetNorm);
      return matchedKey ? obj[matchedKey] : null;
    };

    if (lessonFilterId && lessonFilterId !== 'all') {
      const targetNorm = String(lessonFilterId).trim().toLowerCase();
      const matchedKey =
        Object.keys(userLpMap).find((k) => String(k || '').trim().toLowerCase() === targetNorm) ||
        Object.keys(skillProgress).find((k) => String(k || '').trim().toLowerCase() === targetNorm) ||
        lessonFilterId;
      const entry = formatTeacherLessonTabEntry(
        matchedKey,
        findEntryByNorm(skillProgress, targetNorm),
        completedSet,
        findEntryByNorm(userLpMap, targetNorm)
      );
      if (entry) return entry;
      return {
        lessonId: lessonFilterId,
        title: resolveTeacherLessonTitle(lessonFilterId),
        pct: 0,
        isCompleted: false,
        statusLabel: 'Not started',
        detailLabel: '0%',
        badgeClass: 'is-idle',
        updatedAt: ''
      };
    }

    const allKeyMap = new Map();
    [...Object.keys(userLpMap), ...Object.keys(skillProgress), ...completedIds].forEach((rawId) => {
      const cleanId = String(rawId || '').trim();
      const norm = cleanId.toLowerCase();
      if (norm && !allKeyMap.has(norm)) allKeyMap.set(norm, cleanId);
    });
    const tracked = [];
    allKeyMap.forEach((lid, norm) => {
      const item = formatTeacherLessonTabEntry(
        lid,
        findEntryByNorm(skillProgress, norm),
        completedSet,
        findEntryByNorm(userLpMap, norm)
      );
      if (item) tracked.push(item);
    });

    const inProgress = tracked
      .filter((it) => !it.isCompleted)
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    const doneList = tracked.filter((it) => it.isCompleted);

    if (inProgress.length > 0) {
      const latest = inProgress[0];
      return {
        ...latest,
        statusLabel: `${latest.title}: ${latest.statusLabel}`,
        detailLabel: doneList.length > 0 ? `${latest.pct}% · ${doneList.length} done` : `${latest.pct}% done`
      };
    }
    if (doneList.length > 0) {
      return {
        lessonId: doneList[0].lessonId,
        title: doneList[0].title,
        pct: 100,
        isCompleted: true,
        statusLabel: `✓ ${doneList.length} lesson${doneList.length === 1 ? '' : 's'} completed`,
        detailLabel: '100%',
        badgeClass: 'is-done',
        updatedAt: doneList[0].updatedAt
      };
    }
    return {
      lessonId: '',
      title: '',
      pct: 0,
      isCompleted: false,
      statusLabel: 'Not started',
      detailLabel: '0%',
      badgeClass: 'is-idle',
      updatedAt: ''
    };
  }

  function formatRelativeDateShort(isoStr) {
    const clean = String(isoStr || '').trim();
    if (!clean) return 'No recent activity';
    const ms = Date.parse(clean);
    if (!Number.isFinite(ms)) return clean.slice(0, 10);
    const days = Math.floor((Date.now() - ms) / 86400000);
    if (days <= 0) return 'Today';
    if (days === 1) return 'Yesterday';
    if (days < 30) return `${days}d ago`;
    return clean.slice(0, 10);
  }

  function resolveBatchNamesForStudent(student) {
    const batchMap = new Map((appState.batches || []).map((b) => [b.batchId, b]));
    const ids = Array.isArray(student?.batchIds) ? student.batchIds : [];
    const names = ids.map((id) => batchMap.get(id)?.name || id).filter(Boolean);
    return names.length > 0 ? names : ['Unassigned'];
  }

  function resolveFollowUpStudents() {
    const now = Date.now();
    const alerts = [];
    (appState.studentSummaries || []).forEach((stu) => {
      const reasons = [];
      const lastMs = stu.lastActiveAt ? Date.parse(stu.lastActiveAt) : 0;
      const daysSince = lastMs > 0 ? Math.floor((now - lastMs) / 86400000) : 99;
      if (!lastMs || daysSince >= 7) {
        reasons.push(lastMs ? `Inactive ${daysSince}d` : 'No recorded activity');
      }
      if ((stu.currentStreak || 0) === 0 && (stu.completedLessonIds?.length || 0) === 0) {
        reasons.push('0 streak · 0 completed');
      }
      const metrics = computeStudentSkillSummary(stu, 'all');
      if (metrics.overallPct !== null && metrics.overallPct < 65) {
        reasons.push(`${metrics.overallPct}% quiz avg`);
      }
      const missCount = Array.isArray(stu.missedItems)
        ? stu.missedItems.reduce((acc, it) => acc + (Number(it.missCount) || 1), 0)
        : 0;
      if (missCount >= 3) {
        reasons.push(`${missCount} missed items`);
      }
      const batchAtts = (appState.batches || [])
        .filter((b) => Array.isArray(b.studentUids) && b.studentUids.includes(stu.uid))
        .map((b) => normalizeTeacherAttendanceStatus(b.attendanceByStudent?.[stu.uid]?.status || ''))
        .filter((s) => s !== 'Unmarked');
      const effectiveAtt = batchAtts[0] || normalizeTeacherAttendanceStatus(stu.attendanceStatus);
      if (effectiveAtt && /absent|late|needs/i.test(effectiveAtt)) {
        reasons.push(`Attendance: ${effectiveAtt}`);
      }
      if (reasons.length > 0) {
        alerts.push({ student: stu, reasons: reasons.slice(0, 3) });
      }
    });
    return alerts;
  }

  const ATTENDANCE_STATUS_OPTIONS = ['Unmarked', 'Present', 'Late', 'Absent', 'Excused'];

  function normalizeTeacherAttendanceStatus(rawVal) {
    const key = String(rawVal || '').trim().toLowerCase();
    if (key === 'present' || key === 'active') return 'Present';
    if (key === 'late') return 'Late';
    if (key === 'absent') return 'Absent';
    if (key === 'excused') return 'Excused';
    return 'Unmarked';
  }

  function getAttendanceSelectToneClass(statusVal) {
    const norm = normalizeTeacherAttendanceStatus(statusVal).toLowerCase();
    return `is-${norm}`;
  }

  function renderAttendanceSelectHtml(batchId, studentUid, studentName, currentStatus) {
    const normalized = normalizeTeacherAttendanceStatus(currentStatus);
    const toneClass = getAttendanceSelectToneClass(normalized);
    return `
      <select
        class="teacher-attendance-select ${toneClass}"
        data-att-batch="${escapeHTML(batchId)}"
        data-att-stu="${escapeHTML(studentUid)}"
        data-prev-att="${escapeHTML(normalized)}"
        aria-label="Attendance for ${escapeHTML(studentName)}"
      >
        ${ATTENDANCE_STATUS_OPTIONS.map(
          (opt) => `<option value="${opt}" ${normalized === opt ? 'selected' : ''}>${opt}</option>`
        ).join('')}
      </select>
    `;
  }

  async function persistStudentAttendance(batchId, studentUid, nextStatus, selectEl) {
    const api = getAuthApi();
    if (!api || typeof api.saveTeacherBatchAttendance !== 'function') {
      window.LinguaAuthUI?.showToast?.('Attendance sync API is unavailable.', 'error');
      return;
    }
    const prevValue = selectEl?.getAttribute('data-prev-att') || 'Unmarked';
    const normalizedNext = normalizeTeacherAttendanceStatus(nextStatus);
    if (selectEl) {
      selectEl.disabled = true;
      selectEl.className = `teacher-attendance-select ${getAttendanceSelectToneClass(normalizedNext)}`;
    }
    try {
      const updatedBatch = await api.saveTeacherBatchAttendance(batchId, studentUid, normalizedNext);
      const bIdx = (appState.batches || []).findIndex((b) => b.batchId === batchId);
      if (bIdx >= 0 && updatedBatch) {
        appState.batches[bIdx] = updatedBatch;
      }
      const stu = (appState.studentSummaries || []).find((s) => s.uid === studentUid);
      if (stu) {
        stu.attendanceStatus = normalizedNext;
      }
      if (selectEl) {
        selectEl.setAttribute('data-prev-att', normalizedNext);
        selectEl.disabled = false;
      }
      window.LinguaAuthUI?.showToast?.(`Attendance saved: ${normalizedNext}.`);
    } catch (err) {
      if (selectEl) {
        selectEl.value = prevValue;
        selectEl.className = `teacher-attendance-select ${getAttendanceSelectToneClass(prevValue)}`;
        selectEl.disabled = false;
      }
      window.LinguaAuthUI?.showToast?.(
        err instanceof Error ? err.message : 'Could not save attendance.',
        'error'
      );
    }
  }

  function wireAttendanceSelects(containerEl) {
    if (!containerEl) return;
    containerEl.querySelectorAll('select[data-att-batch][data-att-stu]').forEach((sel) => {
      sel.onchange = () => {
        const bId = sel.getAttribute('data-att-batch') || '';
        const sUid = sel.getAttribute('data-att-stu') || '';
        if (!bId || !sUid) return;
        void persistStudentAttendance(bId, sUid, sel.value, sel);
      };
    });
  }

  // --- 1. Dashboard Section ---
  function renderDashboardSection(mainEl) {
    const batches = appState.batches || [];
    const students = appState.studentSummaries || [];
    const activeStudents = students.filter((s) => {
      const lastMs = s.lastActiveAt ? Date.parse(s.lastActiveAt) : 0;
      return (s.currentStreak || 0) > 0 || (lastMs > 0 && Date.now() - lastMs <= 7 * 86400000);
    });
    const weekdayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    const todayName = weekdayNames[new Date().getDay()];
    const todayShort = todayName.slice(0, 3);

    const allSlots = [];
    batches.forEach((b) => {
      (b.scheduleSlots || []).forEach((slot) => {
        const dayLower = String(slot.dayOfWeek || '').toLowerCase();
        const isToday = dayLower.includes(todayName) || dayLower.includes(todayShort) || dayLower.includes('daily');
        allSlots.push({ batch: b, slot, isToday });
      });
    });
    const todaySlots = allSlots.filter((x) => x.isToday);
    const displaySchedule = todaySlots.length > 0 ? todaySlots : allSlots;
    const followUps = resolveFollowUpStudents();

    mainEl.innerHTML = `
      <section class="teacher-hero-bar">
        <div>
          <span class="teacher-eyebrow">Educator Snapshot</span>
          <h1>Teacher Dashboard</h1>
          <p class="teacher-hero-sub">Quick overview of your assigned batches, active learners, today's live sessions, and follow-up reminders.</p>
        </div>
        <div class="teacher-hero-actions">
          ${renderRefreshStatusBadge(appState.refreshingWorkspace, 'all')}
          <button type="button" class="teacher-btn teacher-btn-secondary" data-jump-nav="online">Open Online Class</button>
          ${
            isTeachingSlidesHidden()
              ? '<button type="button" class="teacher-btn teacher-btn-primary" data-jump-nav="guides">Open Lesson Guides</button>'
              : '<button type="button" class="teacher-btn teacher-btn-primary" data-jump-nav="slides">Open Teaching Slides</button>'
          }
        </div>
      </section>

      <section class="teacher-kpi-grid" aria-label="Portal Summary Metrics">
        <div class="teacher-kpi-card">
          <div class="teacher-kpi-label">Assigned Classes</div>
          <div class="teacher-kpi-val">${batches.length}</div>
          <div class="teacher-kpi-meta">${batches.map((b) => escapeHTML(b.lessonTitle ? `${b.courseLevel} (${b.lessonTitle})` : b.courseLevel)).filter(Boolean).slice(0, 2).join(' · ') || 'Managed by Admin'}</div>
        </div>
        <div class="teacher-kpi-card">
          <div class="teacher-kpi-label">Active Students</div>
          <div class="teacher-kpi-val">${activeStudents.length} <span class="teacher-kpi-denom">/ ${students.length}</span></div>
          <div class="teacher-kpi-meta">Across assigned batches</div>
        </div>
        <div class="teacher-kpi-card">
          <div class="teacher-kpi-label">Today's Schedule</div>
          <div class="teacher-kpi-val">${todaySlots.length}</div>
          <div class="teacher-kpi-meta">${allSlots.length} total weekly slots</div>
        </div>
        <div class="teacher-kpi-card">
          <div class="teacher-kpi-label">Follow-Ups Needed</div>
          <div class="teacher-kpi-val">${followUps.length}</div>
          <div class="teacher-kpi-meta">Inactive, 0 streak, or &lt;65% score</div>
        </div>
      </section>

      <section class="teacher-two-col">
        <div class="teacher-panel">
          <div class="teacher-panel-head">
            <div>
              <h2>${todaySlots.length > 0 ? "Today's Schedule" : 'Upcoming Online Schedule'}</h2>
              <p class="teacher-panel-sub">Live sessions from your assigned classes</p>
            </div>
            <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" data-jump-nav="online">Manage Timetable</button>
          </div>
          ${
            appState.loadingWorkspace
              ? `<p class="teacher-empty-note">Loading schedule…</p>`
              : displaySchedule.length === 0
              ? `<p class="teacher-empty-note">No class slots scheduled yet. Add meeting links and times in Online Class.</p>`
              : `<div class="teacher-panel-list">
                  ${displaySchedule
                    .slice(0, 6)
                    .map(({ batch, slot }) => {
                      const safeUrl = sanitizeExternalMeetingUrl(slot.meetingUrl);
                      const slotTimeText = slot.startTime && slot.endTime
                        ? `${slot.startTime} – ${slot.endTime}`
                        : (slot.timeRange || 'Time TBD');
                      const slotStartText = /^\d{4}-\d{2}-\d{2}$/.test(String(slot.startDate || '').trim())
                        ? ` · Starts ${slot.startDate}`
                        : '';
                      return `
                      <div class="teacher-panel-row">
                        <div style="min-width:0; flex:1;">
                          <div class="teacher-row-title">${escapeHTML(batch.name)} · ${escapeHTML(slot.topic || batch.lessonTitle || batch.courseLevel)}</div>
                          <div class="teacher-inline-meta">${escapeHTML(slot.dayOfWeek || 'Weekly')} · ${escapeHTML(slotTimeText)}${escapeHTML(slotStartText)} · ${escapeHTML(slot.platform || 'Online Room')}</div>
                        </div>
                        ${
                          safeUrl
                            ? `<a class="teacher-btn teacher-btn-primary teacher-btn-sm" href="${escapeHTML(safeUrl)}" target="_blank" rel="noopener noreferrer">Join</a>`
                            : `<button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" data-jump-nav="online">Add Link</button>`
                        }
                      </div>
                    `;
                    })
                    .join('')}
                </div>`
          }
        </div>

        <div class="teacher-panel">
          <div class="teacher-panel-head">
            <div>
              <h2>Students Needing Follow-Up</h2>
              <p class="teacher-panel-sub">Prioritized by inactivity, low score, or missed items</p>
            </div>
            <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" data-jump-nav="progress">Full Progress Grid</button>
          </div>
          ${
            appState.loadingWorkspace
              ? `<p class="teacher-empty-note">Checking student progress…</p>`
              : students.length === 0
              ? `<p class="teacher-empty-note">No students assigned to your batches yet. Administrators assign student batches from the Admin Console.</p>`
              : followUps.length === 0
              ? `<p class="teacher-empty-note">All assigned students are active and scoring above target thresholds.</p>`
              : `<div class="teacher-panel-list">
                  ${followUps
                    .slice(0, 6)
                    .map(
                      ({ student, reasons }) => `
                    <div class="teacher-panel-row">
                      <div style="min-width:0; flex:1;">
                        <div class="teacher-row-title">${escapeHTML(student.displayName)}</div>
                        <div class="teacher-inline-meta">${escapeHTML(resolveBatchNamesForStudent(student).join(', '))} · ${escapeHTML(reasons.join(' · '))}</div>
                      </div>
                      <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" data-inspect-student="${escapeHTML(student.displayName)}">Inspect</button>
                    </div>
                  `
                    )
                    .join('')}
                </div>`
          }
        </div>
      </section>
    `;

    mainEl.querySelectorAll('[data-jump-nav]').forEach((btn) => {
      btn.onclick = () => switchTeacherNav(btn.getAttribute('data-jump-nav') || 'dashboard');
    });
    mainEl.querySelectorAll('[data-inspect-student]').forEach((btn) => {
      btn.onclick = () => {
        appState.progressSearch = btn.getAttribute('data-inspect-student') || '';
        switchTeacherNav('progress');
      };
    });
  }

  // --- 2. My Classes Section (Roster + Live Attendance) ---
  function renderMyClassesSection(mainEl) {
    const batches = appState.batches || [];
    const batchIdFilter = appState.classBatchFilter;
    const q = appState.classSearch.trim().toLowerCase();

    const rows = [];
    batches.forEach((b) => {
      if (batchIdFilter !== 'all' && b.batchId !== batchIdFilter) return;
      (b.studentUids || []).forEach((sUid) => {
        const stu = (appState.studentSummaries || []).find((x) => x.uid === sUid);
        const displayName = stu?.displayName || sUid;
        const att = normalizeTeacherAttendanceStatus(
          b.attendanceByStudent?.[sUid]?.status || stu?.attendanceStatus || 'Unmarked'
        );
        const levels = Array.isArray(stu?.unlockedLevels) && stu.unlockedLevels.length > 0 ? stu.unlockedLevels : ['Free Preview'];
        if (q) {
          const hay = `${displayName} ${b.name} ${b.courseLevel} ${b.lessonTitle || ''} ${att} ${levels.join(' ')}`.toLowerCase();
          if (!hay.includes(q)) return;
        }
        rows.push({
          batch: b,
          uid: sUid,
          displayName,
          attendance: att,
          currentStreak: stu?.currentStreak || 0,
          bestStreak: stu?.bestStreak || 0,
          lastActiveAt: stu?.lastActiveAt || '',
          unlockedLevels: levels
        });
      });
    });

    mainEl.innerHTML = `
      <section class="teacher-hero-bar">
        <div>
          <span class="teacher-eyebrow">Class Roster &amp; Attendance</span>
          <h1>My Classes</h1>
          <p class="teacher-hero-sub">Assigned batches, live attendance marking (Present, Late, Absent, Excused), daily streaks, and unlocked HSK 2 levels. Enrollments are managed by an Administrator.</p>
        </div>
        <div class="teacher-hero-actions">
          ${renderRefreshStatusBadge(appState.refreshingWorkspace || appState.loadingWorkspace, 'workspace')}
        </div>
      </section>

      <div class="teacher-filter-row">
        <div class="teacher-filter-tabs" role="tablist">
          <button type="button" class="teacher-filter-btn ${batchIdFilter === 'all' ? 'is-active' : ''}" data-class-batch="all">All Batches (${batches.length})</button>
          ${batches
            .map(
              (b) =>
                `<button type="button" class="teacher-filter-btn ${batchIdFilter === b.batchId ? 'is-active' : ''}" data-class-batch="${escapeHTML(b.batchId)}">${escapeHTML(b.name)}</button>`
            )
            .join('')}
        </div>
        <input type="search" class="teacher-search-input" id="teacherClassSearchInput" value="${escapeHTML(appState.classSearch)}" placeholder="Search student, lesson, or level…" aria-label="Search assigned students" />
      </div>

      ${
        appState.loadingWorkspace && batches.length === 0
          ? `<div class="teacher-gate-card" style="margin:24px auto;"><p>Loading assigned classes…</p></div>`
          : batches.length === 0
          ? `<div class="teacher-gate-card" style="margin:24px auto;">
               <h2>No assigned batches yet</h2>
               <p>Ask an Administrator to assign class batches to your educator account in Admin Console → Classes &amp; Batches.</p>
             </div>`
          : `<div class="teacher-table-wrap">
               <table class="teacher-data-table">
                 <thead>
                   <tr>
                     <th>Student</th>
                     <th>Batch Group</th>
                     <th>Course &amp; Focus Lesson</th>
                     <th>Attendance</th>
                     <th>Daily Streak</th>
                     <th>Last Active</th>
                     <th>Unlocked HSK 2 Levels</th>
                   </tr>
                 </thead>
                 <tbody>
                   ${
                     rows.length === 0
                       ? `<tr><td colspan="7" class="teacher-table-empty">No assigned students match the current filter.</td></tr>`
                       : rows
                           .map(
                             (r) => `
                           <tr>
                             <td><strong>${escapeHTML(r.displayName)}</strong></td>
                             <td>${escapeHTML(r.batch.name)}</td>
                             <td>
                               <div>${escapeHTML(r.batch.courseLevel)}</div>
                               ${r.batch.lessonTitle ? `<div class="teacher-muted-inline">${escapeHTML(r.batch.lessonTitle)}</div>` : ''}
                             </td>
                             <td>${renderAttendanceSelectHtml(r.batch.batchId, r.uid, r.displayName, r.attendance)}</td>
                             <td class="teacher-num-cell">${r.currentStreak}d <span class="teacher-muted-inline">(Best ${r.bestStreak}d)</span></td>
                             <td class="teacher-num-cell">${escapeHTML(formatRelativeDateShort(r.lastActiveAt))}</td>
                             <td>${escapeHTML(r.unlockedLevels.join(' · '))}</td>
                           </tr>
                         `
                           )
                           .join('')
                   }
                 </tbody>
               </table>
             </div>`
      }
    `;

    wireAttendanceSelects(mainEl);

    mainEl.querySelectorAll('[data-class-batch]').forEach((btn) => {
      btn.onclick = () => {
        appState.classBatchFilter = btn.getAttribute('data-class-batch') || 'all';
        renderRoot();
      };
    });
    const searchEl = document.getElementById('teacherClassSearchInput');
    if (searchEl) {
      searchEl.oninput = () => {
        appState.classSearch = searchEl.value;
        const pos = searchEl.selectionStart || searchEl.value.length;
        renderRoot();
        const next = document.getElementById('teacherClassSearchInput');
        if (next) {
          next.focus();
          try { next.setSelectionRange(pos, pos); } catch (_) {}
        }
      };
    }
  }

  // --- 3. Student Progress Section (Read-Only 4-Skill Matrix & Most-Missed Words) ---
  function renderStudentProgressSection(mainEl) {
    const batches = appState.batches || [];
    const lessonOptions = resolveLessonOptionList();
    const batchFilter = appState.progressBatchFilter;
    const lessonFilter = appState.progressLessonFilter;
    const q = appState.progressSearch.trim().toLowerCase();

    let students = appState.studentSummaries || [];
    if (batchFilter !== 'all') {
      const targetBatch = batches.find((b) => b.batchId === batchFilter);
      const allowedSet = new Set(targetBatch ? targetBatch.studentUids || [] : []);
      students = students.filter((s) => allowedSet.has(s.uid) || (s.batchIds || []).includes(batchFilter));
    }
    if (q) {
      students = students.filter((s) => String(s.displayName || '').toLowerCase().includes(q));
    }

    const missedMap = new Map();
    students.forEach((stu) => {
      (stu.missedItems || []).forEach((m) => {
        if (lessonFilter !== 'all' && m.lessonId && m.lessonId !== lessonFilter) return;
        const key = `${String(m.item || '').trim()}|${String(m.skill || '').trim()}`;
        if (!key || key === '|') return;
        const prev = missedMap.get(key) || {
          item: m.item,
          pinyin: m.pinyin || '',
          skill: m.skill || 'reading',
          missCount: 0,
          studentCount: 0,
          seenStudents: new Set()
        };
        prev.missCount += Number(m.missCount) || 1;
        if (!prev.pinyin && m.pinyin) prev.pinyin = m.pinyin;
        prev.seenStudents.add(stu.uid);
        prev.studentCount = prev.seenStudents.size;
        missedMap.set(key, prev);
      });
    });
    const rankedMissed = Array.from(missedMap.values())
      .sort((a, b) => b.missCount - a.missCount)
      .slice(0, 12);

    const fmtSkill = (obj) => {
      if (!obj || obj.pct === null) return '<span class="teacher-muted-inline">—</span>';
      return `<span class="teacher-num-cell">${obj.pct}%</span> <span class="teacher-muted-inline">(${obj.attempts})</span>`;
    };

    mainEl.innerHTML = `
      <section class="teacher-hero-bar">
        <div>
          <span class="teacher-eyebrow">Read-Only Analytics</span>
          <h1>Student Progress</h1>
          <p class="teacher-hero-sub">Track completion and accuracy across Listening, Reading, Writing, Speaking, and most-missed words or tones.</p>
        </div>
        <div class="teacher-hero-actions">
          ${renderRefreshStatusBadge(appState.refreshingWorkspace || appState.loadingWorkspace, 'workspace')}
        </div>
      </section>

      <div class="teacher-filter-row">
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
          <select class="teacher-filter-select" id="progressBatchSelect" aria-label="Filter by Batch">
            <option value="all" ${batchFilter === 'all' ? 'selected' : ''}>All Assigned Batches</option>
            ${batches
              .map(
                (b) => `<option value="${escapeHTML(b.batchId)}" ${batchFilter === b.batchId ? 'selected' : ''}>${escapeHTML(b.name)}</option>`
              )
              .join('')}
          </select>
          <select class="teacher-filter-select" id="progressLessonSelect" aria-label="Filter by Lesson">
            <option value="all" ${lessonFilter === 'all' ? 'selected' : ''}>All Tracked Lessons</option>
            ${lessonOptions
              .map(
                (l) => `<option value="${escapeHTML(l.id)}" ${lessonFilter === l.id ? 'selected' : ''}>${escapeHTML(`${l.course || 'HSK 2'} · ${l.title || l.id}`)}</option>`
              )
              .join('')}
          </select>
        </div>
        <input type="search" class="teacher-search-input" id="progressSearchInput" value="${escapeHTML(appState.progressSearch)}" placeholder="Filter by student name…" aria-label="Filter students" />
      </div>

      <section class="teacher-panel" style="margin-bottom:20px;">
        <div class="teacher-panel-head">
          <div>
            <h2>4-Skill Completion &amp; Quiz Grid</h2>
            <p class="teacher-panel-sub">Automatically updated from Listening, Reading, Writing, and Speaking exercises</p>
          </div>
          <span class="teacher-inline-meta">${students.length} student${students.length === 1 ? '' : 's'}</span>
        </div>
        <div class="teacher-table-wrap">
          <table class="teacher-data-table">
            <thead>
              <tr>
                <th>Student</th>
                <th>Batch</th>
                <th>Listening</th>
                <th>Reading</th>
                <th>Writing</th>
                <th>Speaking</th>
                <th>Quiz Avg</th>
                <th>Lesson Tab Progress</th>
                <th>Completed</th>
              </tr>
            </thead>
            <tbody>
              ${
                students.length === 0
                  ? `<tr><td colspan="9" class="teacher-table-empty">No assigned student progress data matches this filter.</td></tr>`
                  : students
                      .map((stu) => {
                        const m = computeStudentSkillSummary(stu, lessonFilter);
                        const trace = computeStudentLessonTabTrace(stu, lessonFilter);
                        const compCount = Array.isArray(stu.completedLessonIds) ? stu.completedLessonIds.length : 0;
                        return `
                        <tr>
                          <td><strong>${escapeHTML(stu.displayName)}</strong></td>
                          <td>${escapeHTML(resolveBatchNamesForStudent(stu).join(', '))}</td>
                          <td>${fmtSkill(m.skills.listening)}</td>
                          <td>${fmtSkill(m.skills.reading)}</td>
                          <td>${fmtSkill(m.skills.writing)}</td>
                          <td>${fmtSkill(m.skills.speaking)}</td>
                          <td class="teacher-num-cell">${m.overallPct !== null ? `${m.overallPct}%` : '—'}</td>
                          <td>
                            <div class="teacher-tab-trace-cell">
                              <div class="teacher-tab-trace-top">
                                <span class="teacher-tab-trace-pill ${escapeHTML(trace.badgeClass)}">${escapeHTML(trace.statusLabel)}</span>
                                <span class="teacher-tab-trace-pct">${trace.pct}%</span>
                              </div>
                              <div class="teacher-tab-trace-bar">
                                <div class="teacher-tab-trace-fill ${escapeHTML(trace.badgeClass)}" style="width:${trace.pct}%;"></div>
                              </div>
                            </div>
                          </td>
                          <td class="teacher-num-cell">${compCount} lesson${compCount === 1 ? '' : 's'}</td>
                        </tr>
                      `;
                      })
                      .join('')
              }
            </tbody>
          </table>
        </div>
      </section>

      <section class="teacher-panel">
        <div class="teacher-panel-head">
          <div>
            <h2>Most-Missed Words &amp; Tones</h2>
            <p class="teacher-panel-sub">Top error items aggregated from Listening, Reading, Writing, and Speaking attempts</p>
          </div>
        </div>
        ${
          rankedMissed.length === 0
            ? `<p class="teacher-empty-note">No missed words or tones recorded yet for this selection.</p>`
            : `<div class="teacher-missed-grid">
                ${rankedMissed
                  .map(
                    (entry) => `
                  <div class="teacher-missed-row">
                    <div style="min-width:0; flex:1;">
                      <div class="teacher-row-title chinese-kaiti">${escapeHTML(entry.item)}</div>
                      <div class="teacher-inline-meta">${entry.pinyin ? `${escapeHTML(entry.pinyin)} · ` : ''}${escapeHTML(entry.skill)} · ${entry.missCount} misses (${entry.studentCount} student${entry.studentCount === 1 ? '' : 's'})</div>
                    </div>
                    <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" data-speak-missed="${escapeHTML(entry.item)}">Listen</button>
                  </div>
                `
                  )
                  .join('')}
              </div>`
        }
      </section>
    `;

    const bSel = document.getElementById('progressBatchSelect');
    if (bSel) {
      bSel.onchange = (e) => {
        appState.progressBatchFilter = e.target.value || 'all';
        renderRoot();
      };
    }
    const lSel = document.getElementById('progressLessonSelect');
    if (lSel) {
      lSel.onchange = (e) => {
        appState.progressLessonFilter = e.target.value || 'all';
        renderRoot();
      };
    }
    const sInp = document.getElementById('progressSearchInput');
    if (sInp) {
      sInp.oninput = () => {
        appState.progressSearch = sInp.value;
        const pos = sInp.selectionStart || sInp.value.length;
        renderRoot();
        const next = document.getElementById('progressSearchInput');
        if (next) {
          next.focus();
          try { next.setSelectionRange(pos, pos); } catch (_) {}
        }
      };
    }
    mainEl.querySelectorAll('[data-speak-missed]').forEach((btn) => {
      btn.onclick = () => speakChinese(btn.getAttribute('data-speak-missed') || '');
    });
  }

  // --- 5. Online Class Section (Timetable, Links, Notes - Editable by Assigned Teacher or Admin) ---
  function renderOnlineClassSection(mainEl) {
    const batches = appState.batches || [];

    mainEl.innerHTML = `
      <section class="teacher-hero-bar">
        <div>
          <span class="teacher-eyebrow">Live Sessions &amp; Links</span>
          <h1>Online Class</h1>
          <p class="teacher-hero-sub">Manage your class timetable, Zoom / Google Meet / classroom links, and quick lesson notes for live sessions.</p>
        </div>
        <div class="teacher-hero-actions">
          ${renderRefreshStatusBadge(appState.refreshingWorkspace || appState.loadingWorkspace, 'workspace')}
        </div>
      </section>

      ${
        appState.loadingWorkspace && batches.length === 0
          ? `<div class="teacher-gate-card" style="margin:24px auto;"><p>Loading online class schedules…</p></div>`
          : batches.length === 0
          ? `<div class="teacher-gate-card" style="margin:24px auto;">
               <h2>No assigned class batches</h2>
               <p>Once an Administrator assigns a batch to you, you can schedule live times, update meeting links, and save session notes here.</p>
             </div>`
          : `<div class="teacher-online-grid">
               ${batches
                 .map((b) => {
                   const slots = Array.isArray(b.scheduleSlots) ? b.scheduleSlots : [];
                   const stuUids = Array.isArray(b.studentUids) ? b.studentUids : [];
                   const isSaving = appState.onlineSavingBatchId === b.batchId;
                   return `
                   <article class="teacher-panel" data-online-batch="${escapeHTML(b.batchId)}">
                     <div class="teacher-panel-head">
                       <div>
                         <h2>${escapeHTML(b.name)}</h2>
                         <p class="teacher-panel-sub">${escapeHTML(b.courseLevel)}${b.lessonTitle ? ` · ${escapeHTML(b.lessonTitle)}` : ''} · ${escapeHTML(b.teacherName || 'Teacher')} · ${stuUids.length} student${stuUids.length === 1 ? '' : 's'}</p>
                       </div>
                       <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" data-add-slot-batch="${escapeHTML(b.batchId)}">+ Add Time Slot</button>
                     </div>

                     <div class="teacher-slot-list">
                       ${
                         slots.length === 0
                           ? `<p class="teacher-empty-note" style="margin:6px 0 12px;">No scheduled sessions yet. Click "+ Add Time Slot" to add a Zoom, Google Meet, or room link.</p>`
                           : slots
                               .map((sl) => {
                                 const safeUrl = sanitizeExternalMeetingUrl(sl.meetingUrl);
                                 const slotKey = String(sl.id || sl.slotId || '');
                                 const slotTimeText = (sl.startTime && sl.endTime)
                                   ? `${sl.startTime} – ${sl.endTime}`
                                   : (sl.timeRange || 'Time TBD');
                                 const rawStartDate = String(sl.startDate || '').trim();
                                 let slotDateText = '';
                                 if (/^\d{4}-\d{2}-\d{2}$/.test(rawStartDate)) {
                                   const d = new Date(`${rawStartDate}T00:00:00`);
                                   slotDateText = Number.isNaN(d.getTime())
                                     ? rawStartDate
                                     : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
                                 }
                                 return `
                                 <div class="teacher-slot-row">
                                   <div style="min-width:0; flex:1;">
                                     <div class="teacher-row-title">${escapeHTML(sl.dayOfWeek || 'Schedule')} · ${escapeHTML(slotTimeText)}${slotDateText ? ` <span class="teacher-slot-date-chip">Starts ${escapeHTML(slotDateText)}</span>` : ''}</div>
                                     <div class="teacher-inline-meta">${escapeHTML(sl.platform || 'Zoom')}${sl.topic ? ` · ${escapeHTML(sl.topic)}` : ''}${safeUrl ? ` · ${escapeHTML(safeUrl)}` : ''}</div>
                                   </div>
                                   <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                                     ${
                                       safeUrl
                                         ? `<a class="teacher-btn teacher-btn-primary teacher-btn-sm" href="${escapeHTML(safeUrl)}" target="_blank" rel="noopener noreferrer">Join Class</a>
                                            <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" data-copy-slot-url="${escapeHTML(safeUrl)}">Copy Link</button>`
                                         : ''
                                     }
                                     <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" data-edit-slot="${escapeHTML(b.batchId)}::${escapeHTML(slotKey)}">Edit</button>
                                     <button type="button" class="teacher-btn teacher-btn-danger teacher-btn-sm" data-del-slot="${escapeHTML(b.batchId)}::${escapeHTML(slotKey)}">Remove</button>
                                   </div>
                                 </div>
                               `;
                               })
                               .join('')
                       }
                     </div>

                     <div class="teacher-online-attendance">
                       <div class="teacher-online-att-head">
                         <strong>Live Session Attendance (${stuUids.length})</strong>
                         <span class="teacher-inline-meta">Mark Present, Late, Absent, or Excused</span>
                       </div>
                       ${
                         stuUids.length === 0
                           ? `<p class="teacher-empty-note" style="margin:6px 0 0;">No students enrolled in this batch yet.</p>`
                           : `<div class="teacher-online-att-list">
                               ${stuUids
                                 .map((sUid) => {
                                   const stu = (appState.studentSummaries || []).find((x) => x.uid === sUid);
                                   const displayName = stu?.displayName || sUid;
                                   const att = normalizeTeacherAttendanceStatus(
                                     b.attendanceByStudent?.[sUid]?.status || stu?.attendanceStatus || 'Unmarked'
                                   );
                                   return `
                                   <div class="teacher-online-att-row">
                                     <div style="min-width:0; flex:1;">
                                       <div class="teacher-row-title">${escapeHTML(displayName)}</div>
                                       <div class="teacher-inline-meta">${stu?.currentStreak || 0}d streak · ${escapeHTML(formatRelativeDateShort(stu?.lastActiveAt))}</div>
                                     </div>
                                     ${renderAttendanceSelectHtml(b.batchId, sUid, displayName, att)}
                                   </div>
                                 `;
                                 })
                                 .join('')}
                             </div>`
                       }
                     </div>

                     <div class="teacher-inspector-field" style="margin-top:14px;">
                       <label for="onlineNotes_${escapeHTML(b.batchId)}">Quick Lesson Notes for Live Session</label>
                       <textarea class="teacher-inspector-textarea" id="onlineNotes_${escapeHTML(b.batchId)}" style="min-height:90px;" data-online-notes="${escapeHTML(b.batchId)}" placeholder="Warm-up checklist, student turn order, or links to review in class…">${escapeHTML(b.sessionNotes || '')}</textarea>
                     </div>

                     <div style="display:flex; justify-content:flex-end; margin-top:10px;">
                       <button type="button" class="teacher-btn teacher-btn-primary teacher-btn-sm" data-save-online-batch="${escapeHTML(b.batchId)}" ${isSaving ? 'disabled' : ''}>
                         ${isSaving ? 'Saving…' : 'Save Online Class'}
                       </button>
                     </div>
                   </article>
                 `;
                 })
                 .join('')}
             </div>`
      }
    `;

    wireAttendanceSelects(mainEl);

    const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

    const normalizeWeekdayClient = (raw) => {
      const s = String(raw || '').trim().toLowerCase();
      if (!s) return '';
      const map = {
        mon: 'Monday', monday: 'Monday',
        tue: 'Tuesday', tues: 'Tuesday', tuesday: 'Tuesday',
        wed: 'Wednesday', wednesday: 'Wednesday',
        thu: 'Thursday', thur: 'Thursday', thurs: 'Thursday', thursday: 'Thursday',
        fri: 'Friday', friday: 'Friday',
        sat: 'Saturday', saturday: 'Saturday',
        sun: 'Sunday', sunday: 'Sunday'
      };
      return map[s] || '';
    };

    const parseTimeRangeClient = (raw) => {
      const m = String(raw || '').match(/(\d{1,2}):(\d{2})\s*[-–—to]+\s*(\d{1,2}):(\d{2})/i);
      if (!m) return { startTime: '', endTime: '' };
      const pad = (n) => String(Math.min(23, Math.max(0, Number(n) || 0))).padStart(2, '0');
      const padM = (n) => String(Math.min(59, Math.max(0, Number(n) || 0))).padStart(2, '0');
      return {
        startTime: `${pad(m[1])}:${padM(m[2])}`,
        endTime: `${pad(m[3])}:${padM(m[4])}`
      };
    };

    const parseLegacyDaysClient = (raw) => {
      const text = String(raw || '').trim();
      if (!text) return [];
      const found = [];
      const parts = text.split(/[\/,&|+]+|\band\b/i).map((p) => p.trim()).filter(Boolean);
      parts.forEach((p) => {
        const d = normalizeWeekdayClient(p);
        if (d && !found.includes(d)) found.push(d);
      });
      if (found.length === 0) {
        WEEKDAYS.forEach((w) => {
          const short = w.slice(0, 3).toLowerCase();
          if (new RegExp(`\\b(${w.toLowerCase()}|${short})\\b`, 'i').test(text) && !found.includes(w)) {
            found.push(w);
          }
        });
      }
      return found;
    };

    const formatSlotDisplayTime = (sl) => {
      if (sl && /^\d{2}:\d{2}$/.test(String(sl.startTime || '')) && /^\d{2}:\d{2}$/.test(String(sl.endTime || ''))) {
        return `${sl.startTime} – ${sl.endTime}`;
      }
      const parsed = parseTimeRangeClient(sl?.timeRange || '');
      if (parsed.startTime && parsed.endTime) {
        return `${parsed.startTime} – ${parsed.endTime}`;
      }
      return String(sl?.timeRange || 'Time TBD');
    };

    const formatSlotStartDateShort = (dateStr) => {
      const clean = String(dateStr || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return '';
      const d = new Date(`${clean}T00:00:00`);
      if (Number.isNaN(d.getTime())) return clean;
      return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    };

    const persistBatchOnline = async (batch, opts = {}) => {
      const api = getAuthApi();
      if (!api || typeof api.saveTeacherOnlineClass !== 'function') return;
      appState.onlineSavingBatchId = batch.batchId;
      renderRoot();
      try {
        const updated = await api.saveTeacherOnlineClass(batch.batchId, {
          scheduleSlots: batch.scheduleSlots || [],
          sessionNotes: batch.sessionNotes || '',
          notifyStudents: Boolean(opts.notifyStudents),
          notifySlots: Array.isArray(opts.notifySlots) ? opts.notifySlots : []
        });
        const idx = appState.batches.findIndex((x) => x.batchId === batch.batchId);
        if (idx >= 0 && updated) appState.batches[idx] = updated;
        const nr = updated && updated.notificationResult ? updated.notificationResult : null;
        if (opts.notifyStudents && nr && nr.requested) {
          const parts = [];
          const countSaved = Array.isArray(opts.notifySlots) && opts.notifySlots.length > 0 ? opts.notifySlots.length : 0;
          parts.push(countSaved > 0 ? `Saved ${countSaved} slot${countSaved === 1 ? '' : 's'}` : `Saved "${batch.name}"`);
          const inAppCount = Number(nr.notificationsCreated || 0);
          const sentCount = Number(nr.emailsSent || 0);
          const failedCount = Number(nr.emailsFailed || 0);
          const skippedCount = Number(nr.skippedNoEmail || 0);
          const bellOnlyCount = Number(nr.skippedBellOnly || 0);
          if (inAppCount > 0) {
            parts.push(`Notified ${inAppCount} student${inAppCount === 1 ? '' : 's'} on jiede-edu.com`);
          }
          if (sentCount > 0) {
            parts.push(`${sentCount} email${sentCount === 1 ? '' : 's'} sent`);
          } else if (bellOnlyCount > 0 && failedCount === 0) {
            parts.push(`${bellOnlyCount} bell-only`);
          } else if (nr.emailConfigured === false) {
            parts.push('email relay not configured');
          } else if (failedCount > 0) {
            parts.push(`${failedCount} email${failedCount === 1 ? '' : 's'} failed`);
          }
          if (bellOnlyCount > 0 && sentCount > 0) {
            parts.push(`${bellOnlyCount} bell-only`);
          }
          if (skippedCount > 0) {
            parts.push(`${skippedCount} skipped (no email)`);
          }
          const toastType = failedCount > 0 ? 'info' : 'success';
          window.LinguaAuthUI?.showToast?.(parts.join(' · '), toastType);
        } else {
          window.LinguaAuthUI?.showToast?.(`Saved Online Class details for "${batch.name}".`);
        }
      } catch (err) {
        window.LinguaAuthUI?.showToast?.(err instanceof Error ? err.message : 'Failed to save Online Class.', 'error');
      } finally {
        appState.onlineSavingBatchId = null;
        renderRoot();
      }
    };

    mainEl.querySelectorAll('[data-online-notes]').forEach((ta) => {
      ta.oninput = () => {
        const batch = (appState.batches || []).find((b) => b.batchId === ta.getAttribute('data-online-notes'));
        if (batch) batch.sessionNotes = ta.value;
      };
    });

    mainEl.querySelectorAll('[data-save-online-batch]').forEach((btn) => {
      btn.onclick = () => {
        const batch = (appState.batches || []).find((b) => b.batchId === btn.getAttribute('data-save-online-batch'));
        if (batch) void persistBatchOnline(batch);
      };
    });

    mainEl.querySelectorAll('[data-copy-slot-url]').forEach((btn) => {
      btn.onclick = async () => {
        const url = btn.getAttribute('data-copy-slot-url') || '';
        if (!url) return;
        try {
          await navigator.clipboard.writeText(url);
          window.LinguaAuthUI?.showToast?.('Class link copied to clipboard.');
        } catch (_) {}
      };
    });

    mainEl.querySelectorAll('[data-del-slot]').forEach((btn) => {
      btn.onclick = () => {
        const [bId, sId] = String(btn.getAttribute('data-del-slot') || '').split('::');
        const batch = (appState.batches || []).find((b) => b.batchId === bId);
        if (!batch) return;
        batch.scheduleSlots = (batch.scheduleSlots || []).filter((x) => (x.id || x.slotId) !== sId && x.slotId !== sId && x.id !== sId);
        void persistBatchOnline(batch);
      };
    });

    const openSlotEditorModal = (batch, existingSlot) => {
      const backdrop = document.getElementById('teacherModalBackdrop');
      const dialog = document.getElementById('teacherModalDialog');
      if (!backdrop || !dialog) return;
      const isEdit = Boolean(existingSlot);
      const enrolledCount = Array.isArray(batch.studentUids) ? batch.studentUids.length : 0;
      const parsedExistingTime = existingSlot
        ? (existingSlot.startTime && existingSlot.endTime
            ? { startTime: existingSlot.startTime, endTime: existingSlot.endTime }
            : parseTimeRangeClient(existingSlot.timeRange || ''))
        : { startTime: '19:00', endTime: '20:00' };
      const initialStart = parsedExistingTime.startTime || '19:00';
      const initialEnd = parsedExistingTime.endTime || '20:00';
      const initialDays = existingSlot ? parseLegacyDaysClient(existingSlot.dayOfWeek) : [];
      const dayTimeState = {};
      WEEKDAYS.forEach((d) => {
        dayTimeState[d] = {
          checked: initialDays.includes(d),
          startTime: initialStart,
          endTime: initialEnd
        };
      });
      const sl = existingSlot || {
        id: uidShort('slot'),
        slotId: uidShort('slot'),
        platform: 'Zoom',
        meetingUrl: '',
        topic: '',
        startDate: ''
      };
      const existingKey = String(existingSlot?.id || existingSlot?.slotId || '');

      dialog.innerHTML = `
        <div style="display:flex; align-items:flex-start; justify-content:space-between; gap:12px; margin-bottom:16px;">
          <div>
            <span class="teacher-eyebrow">${escapeHTML(batch.name)}</span>
            <h2 style="margin:2px 0 4px; font-size:1.25rem;">${isEdit ? 'Edit Schedule Slot' : 'Add Live Class Slot'}</h2>
          </div>
          <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" id="slotModalCloseBtn" aria-label="Close modal">✕</button>
        </div>
        <form id="teacherSlotForm" novalidate>
          <div class="teacher-inspector-field" style="margin-bottom:14px;">
            <label>Select Class Days *</label>
            <div class="teacher-day-grid" id="slotDayGrid" role="group" aria-label="Select class days">
              ${WEEKDAYS.map((day) => {
                const short = day.slice(0, 3);
                const checked = dayTimeState[day].checked;
                return `
                  <label class="teacher-day-chip${checked ? ' is-checked' : ''}">
                    <input type="checkbox" name="slotDays" value="${day}" ${checked ? 'checked' : ''} />
                    <span>${short}</span>
                  </label>
                `;
              }).join('')}
            </div>
          </div>

          <div class="teacher-inspector-field" style="margin-bottom:14px;">
            <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; margin-bottom:6px;">
              <label style="margin:0;">Time Slot for Each Selected Day *</label>
              <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" id="slotCopyFirstTimeBtn" hidden>Copy first day's time to all</button>
            </div>
            <div class="teacher-perday-list" id="slotPerDayTimes"></div>
          </div>

          <div class="teacher-inspector-field" style="margin-bottom:14px;">
            <label for="slotStartDateInput">Start Date <span class="teacher-inline-meta">(Optional — repeats weekly from this date)</span></label>
            <input type="date" class="teacher-inspector-input" id="slotStartDateInput" value="${escapeHTML(/^\d{4}-\d{2}-\d{2}$/.test(String(sl.startDate || '')) ? sl.startDate : '')}" />
          </div>

          <div class="teacher-slot-two-col" style="margin-bottom:12px;">
            <div class="teacher-inspector-field">
              <label for="slotPlatformSelect">Platform</label>
              <select class="teacher-inspector-select" id="slotPlatformSelect">
                <option value="Zoom" ${sl.platform === 'Zoom' ? 'selected' : ''}>Zoom</option>
                <option value="Google Meet" ${sl.platform === 'Google Meet' ? 'selected' : ''}>Google Meet</option>
                <option value="Classroom Link" ${sl.platform === 'Classroom Link' ? 'selected' : ''}>Classroom Link</option>
              </select>
            </div>
            <div class="teacher-inspector-field">
              <label for="slotUrlInput">Meeting Link (https://...)</label>
              <input type="url" class="teacher-inspector-input" id="slotUrlInput" value="${escapeHTML(sl.meetingUrl || '')}" placeholder="https://zoom.us/j/..." />
            </div>
          </div>

          <div class="teacher-inspector-field" style="margin-bottom:14px;">
            <label for="slotTopicInput">Session Topic / Lesson Focus</label>
            <input type="text" class="teacher-inspector-input" id="slotTopicInput" value="${escapeHTML(sl.topic || '')}" placeholder="e.g. HSK 2 Lesson 1 Dialogue & Practice" />
          </div>

          <label class="teacher-notify-row" for="slotNotifyCheckbox">
            <input type="checkbox" id="slotNotifyCheckbox" checked />
            <span>
              <strong>Notify enrolled students (jiede-edu.com bell &amp; opted-in email)</strong>
              <small>${enrolledCount} student${enrolledCount === 1 ? '' : 's'} will get an in-site notification; emails go to students who turned email alerts on.</small>
            </span>
          </label>

          <p class="teacher-slot-error" id="slotFormError" role="alert" hidden></p>

          <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:14px;">
            <button type="button" class="teacher-btn teacher-btn-secondary" id="slotModalCancelBtn">Cancel</button>
            <button type="submit" class="teacher-btn teacher-btn-primary">Save Slot</button>
          </div>
        </form>
      `;

      const perDayEl = document.getElementById('slotPerDayTimes');
      const copyFirstBtn = document.getElementById('slotCopyFirstTimeBtn');
      const errEl = document.getElementById('slotFormError');

      const showErr = (msg) => {
        if (!errEl) return;
        errEl.textContent = msg;
        errEl.hidden = !msg;
      };

      const renderPerDayRows = () => {
        if (!perDayEl) return;
        const selectedDays = WEEKDAYS.filter((d) => dayTimeState[d].checked);
        if (copyFirstBtn) copyFirstBtn.hidden = selectedDays.length < 2;
        if (selectedDays.length === 0) {
          perDayEl.innerHTML = `<p class="teacher-empty-note" style="margin:0;">Check one or more days above to set each day's start and end time.</p>`;
          return;
        }
        perDayEl.innerHTML = selectedDays
          .map(
            (day) => `
              <div class="teacher-perday-row" data-perday-row="${day}">
                <span class="teacher-perday-name">${day}</span>
                <div class="teacher-perday-inputs">
                  <label class="teacher-perday-field">
                    <span>Start</span>
                    <input type="time" class="teacher-inspector-input" data-day-start="${day}" value="${escapeHTML(dayTimeState[day].startTime)}" required />
                  </label>
                  <span class="teacher-perday-sep" aria-hidden="true">–</span>
                  <label class="teacher-perday-field">
                    <span>End</span>
                    <input type="time" class="teacher-inspector-input" data-day-end="${day}" value="${escapeHTML(dayTimeState[day].endTime)}" required />
                  </label>
                </div>
              </div>
            `
          )
          .join('');
        perDayEl.querySelectorAll('[data-day-start]').forEach((inp) => {
          inp.oninput = () => {
            const d = inp.getAttribute('data-day-start');
            if (d && dayTimeState[d]) dayTimeState[d].startTime = inp.value;
            showErr('');
          };
        });
        perDayEl.querySelectorAll('[data-day-end]').forEach((inp) => {
          inp.oninput = () => {
            const d = inp.getAttribute('data-day-end');
            if (d && dayTimeState[d]) dayTimeState[d].endTime = inp.value;
            showErr('');
          };
        });
      };

      dialog.querySelectorAll('input[name="slotDays"]').forEach((cb) => {
        cb.onchange = () => {
          const d = cb.value;
          if (dayTimeState[d]) {
            dayTimeState[d].checked = cb.checked;
          }
          cb.closest('.teacher-day-chip')?.classList.toggle('is-checked', cb.checked);
          showErr('');
          renderPerDayRows();
        };
      });

      if (copyFirstBtn) {
        copyFirstBtn.onclick = () => {
          const selectedDays = WEEKDAYS.filter((d) => dayTimeState[d].checked);
          if (selectedDays.length < 2) return;
          const first = dayTimeState[selectedDays[0]];
          selectedDays.slice(1).forEach((d) => {
            dayTimeState[d].startTime = first.startTime;
            dayTimeState[d].endTime = first.endTime;
          });
          renderPerDayRows();
        };
      }

      renderPerDayRows();

      backdrop.hidden = false;
      backdrop.setAttribute('aria-hidden', 'false');
      const closeM = () => {
        backdrop.hidden = true;
        backdrop.setAttribute('aria-hidden', 'true');
      };
      document.getElementById('slotModalCloseBtn').onclick = closeM;
      document.getElementById('slotModalCancelBtn').onclick = closeM;
      backdrop.onclick = (e) => {
        if (e.target === backdrop) closeM();
      };
      document.getElementById('teacherSlotForm').onsubmit = (e) => {
        e.preventDefault();
        const selectedDays = WEEKDAYS.filter((d) => dayTimeState[d].checked);
        if (selectedDays.length === 0) {
          showErr('Please select at least one class day.');
          return;
        }
        const startDateRaw = String(document.getElementById('slotStartDateInput')?.value || '').trim();
        const startDate = /^\d{4}-\d{2}-\d{2}$/.test(startDateRaw) ? startDateRaw : '';
        const platform = String(document.getElementById('slotPlatformSelect')?.value || 'Zoom').trim().slice(0, 40);
        const meetingUrl = sanitizeExternalMeetingUrl(document.getElementById('slotUrlInput')?.value || '');
        const topic = String(document.getElementById('slotTopicInput')?.value || '').trim().slice(0, 120);
        const notifyStudents = Boolean(document.getElementById('slotNotifyCheckbox')?.checked);

        const newSlotsForDays = [];
        for (let i = 0; i < selectedDays.length; i++) {
          const day = selectedDays[i];
          const st = String(dayTimeState[day].startTime || '').trim();
          const et = String(dayTimeState[day].endTime || '').trim();
          if (!/^\d{2}:\d{2}$/.test(st) || !/^\d{2}:\d{2}$/.test(et)) {
            showErr(`Please set both start and end times for ${day}.`);
            return;
          }
          if (et <= st) {
            showErr(`End time must be after start time for ${day}.`);
            return;
          }
          const reuseId = isEdit && i === 0 && existingKey ? existingKey : uidShort('slot');
          newSlotsForDays.push({
            id: reuseId,
            slotId: reuseId,
            dayOfWeek: day,
            startTime: st,
            endTime: et,
            timeRange: `${st} - ${et}`,
            startDate,
            platform,
            meetingUrl,
            topic,
            roomLabel: ''
          });
        }

        const currentSlots = Array.isArray(batch.scheduleSlots) ? [...batch.scheduleSlots] : [];
        let nextSlots;
        if (isEdit && existingKey) {
          const existingIdx = currentSlots.findIndex((x) => (x.id || x.slotId) === existingKey || x.slotId === existingKey || x.id === existingKey);
          if (existingIdx >= 0) {
            currentSlots.splice(existingIdx, 1, ...newSlotsForDays);
            nextSlots = currentSlots;
          } else {
            nextSlots = currentSlots.concat(newSlotsForDays);
          }
        } else {
          nextSlots = currentSlots.concat(newSlotsForDays);
        }
        batch.scheduleSlots = nextSlots;
        closeM();
        void persistBatchOnline(batch, { notifyStudents, notifySlots: newSlotsForDays });
      };
    };

    mainEl.querySelectorAll('[data-add-slot-batch]').forEach((btn) => {
      btn.onclick = () => {
        const batch = (appState.batches || []).find((b) => b.batchId === btn.getAttribute('data-add-slot-batch'));
        if (batch) openSlotEditorModal(batch, null);
      };
    });
    mainEl.querySelectorAll('[data-edit-slot]').forEach((btn) => {
      btn.onclick = () => {
        const [bId, sId] = String(btn.getAttribute('data-edit-slot') || '').split('::');
        const batch = (appState.batches || []).find((b) => b.batchId === bId);
        const slot = (batch?.scheduleSlots || []).find((x) => (x.id || x.slotId) === sId || x.slotId === sId || x.id === sId);
        if (batch && slot) openSlotEditorModal(batch, slot);
      };
    });
  }

  // --- 6. Lesson Guides Section (Read-Only Teacher Reference) ---
  function renderLessonGuidesSection(mainEl) {
    const sheets = appState.workbook?.sheets || {};
    const isAdminViewer = isPortalAdminUser(appState.auth);
    const availableLessons = resolveLessonGuidesForCurrentUser();
    const courseSet = Array.from(new Set(availableLessons.map((l) => String(l.course || 'HSK 2').trim()).filter(Boolean)));
    if (appState.guideCourseFilter !== 'All' && !courseSet.includes(appState.guideCourseFilter)) {
      appState.guideCourseFilter = 'All';
    }
    const q = appState.guideSearch.trim().toLowerCase();

    const filteredLessons = availableLessons.filter((l) => {
      if (appState.guideCourseFilter !== 'All' && String(l.course || 'HSK 2').trim() !== appState.guideCourseFilter) {
        return false;
      }
      if (!q) return true;
      return (
        String(l.title || '').toLowerCase().includes(q) ||
        String(l.chineseTitle || '').toLowerCase().includes(q) ||
        String(l.pinyin || '').toLowerCase().includes(q) ||
        String(l.id || '').toLowerCase().includes(q)
      );
    });

    let activeLesson = filteredLessons.find((l) => String(l.id) === appState.guideLessonId) || filteredLessons[0] || null;
    if (activeLesson) {
      appState.guideLessonId = String(activeLesson.id || '');
    } else if (filteredLessons.length === 0) {
      appState.guideLessonId = '';
    }

    const activeId = activeLesson ? String(activeLesson.id || '').trim() : '';
    const vocabRows = (sheets.Vocabulary || []).filter((r) => String(r.lessonId || '').trim() === activeId);
    const pronRows = (sheets.Pronunciation || []).filter((r) => String(r.lessonId || '').trim() === activeId);
    const writingRows = (sheets.Writing || []).filter((r) => String(r.lessonId || '').trim() === activeId);
    const exerciseRows = (sheets.Exercises || []).filter((r) => String(r.lessonId || '').trim() === activeId);

    const resolveCorrectOptionLabel = (ex) => {
      const ans = String(ex.answer || '').trim();
      const map = { A: ex.optionA, B: ex.optionB, C: ex.optionC, D: ex.optionD, E: ex.optionE };
      if (map[ans.toUpperCase()]) {
        return `${ans.toUpperCase()} — ${map[ans.toUpperCase()]}`;
      }
      return ans || '—';
    };

    const stillLoadingGuides = appState.loadingWorkbook || (!isAdminViewer && appState.loadingWorkspace);

    mainEl.innerHTML = `
      <section class="teacher-hero-bar">
        <div>
          <span class="teacher-eyebrow">${isAdminViewer ? 'Read-Only Educator Reference · All Lessons' : 'Read-Only Educator Reference · Assigned Lessons'}</span>
          <h1>Lesson Guides</h1>
          <p class="teacher-hero-sub">${
            isAdminViewer
              ? 'Browse lesson vocabulary, grammar and sentence points, writing radicals, and complete exercise answer keys across all curriculum lessons.'
              : 'Browse vocabulary, grammar points, writing radicals, and answer keys for the lessons linked to your assigned class batches.'
          }</p>
        </div>
      </section>

      <div class="teacher-filter-row">
        <div class="teacher-filter-tabs" role="tablist">
          <button type="button" class="teacher-filter-btn ${appState.guideCourseFilter === 'All' ? 'is-active' : ''}" data-guide-course="All">All Courses</button>
          ${courseSet
            .map(
              (c) =>
                `<button type="button" class="teacher-filter-btn ${appState.guideCourseFilter === c ? 'is-active' : ''}" data-guide-course="${escapeHTML(c)}">${escapeHTML(c)}</button>`
            )
            .join('')}
        </div>
        <input type="search" class="teacher-search-input" id="teacherGuideSearchInput" value="${escapeHTML(appState.guideSearch)}" placeholder="Search lesson guides…" aria-label="Search lesson guides" />
      </div>

      ${
        availableLessons.length === 0
          ? `<div class="teacher-gate-card">
               ${
                 stillLoadingGuides
                   ? `<p>Loading ${isAdminViewer ? 'lesson guides' : 'your assigned lesson guides'}…</p>`
                   : isAdminViewer
                   ? `<p>No curriculum lessons available yet.</p>`
                   : `<h2>No Lesson Guides Linked Yet</h2>
                      <p>Only lessons linked to your assigned Class Batches appear here. Ask an Administrator to assign a class batch (Focus Lesson or General Course) to your teacher account in Admin Console → Classes &amp; Batches.</p>`
               }
             </div>`
          : `<div class="teacher-guides-layout">
               <aside class="teacher-guides-list" aria-label="Lesson Guide List">
                 ${
                   filteredLessons.length === 0
                     ? `<p class="teacher-empty-note">No lessons match this filter.</p>`
                     : filteredLessons
                         .map(
                           (l) => `
                         <button type="button" class="teacher-guide-item ${String(l.id) === activeId ? 'is-active' : ''}" data-pick-guide="${escapeHTML(l.id)}">
                           <span class="teacher-inline-meta">${escapeHTML(l.course || 'HSK 2')} · ${escapeHTML(l.id)}</span>
                           <strong>${escapeHTML(l.title || l.id)}</strong>
                           ${l.chineseTitle ? `<span class="chinese-kaiti" style="font-size:0.95rem;">${escapeHTML(l.chineseTitle)}</span>` : ''}
                         </button>
                       `
                         )
                         .join('')
                 }
               </aside>

               <section class="teacher-guide-detail">
                 ${
                   !activeLesson
                     ? `<p class="teacher-empty-note">Select a lesson on the left to inspect its teaching guide.</p>`
                     : `
                     <div class="teacher-panel-head" style="margin-bottom:12px;">
                       <div>
                         <span class="teacher-inline-meta">${escapeHTML(activeLesson.course || 'HSK 2')} · ${escapeHTML(activeLesson.id)}</span>
                         <h2 style="margin:4px 0 2px;">${escapeHTML(activeLesson.title || '')}</h2>
                         ${activeLesson.chineseTitle ? `<div class="chinese-kaiti" style="font-size:1.25rem; font-weight:700;">${escapeHTML(activeLesson.chineseTitle)}</div>` : ''}
                         ${activeLesson.pinyin ? `<div class="teacher-inline-meta">${escapeHTML(activeLesson.pinyin)}</div>` : ''}
                       </div>
                       ${
                         activeLesson.chineseTitle
                           ? `<button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" data-guide-speak="${escapeHTML(activeLesson.chineseTitle)}">Listen</button>`
                           : ''
                       }
                     </div>

                     ${activeLesson.description ? `<p style="margin:0 0 16px; color:var(--text-muted, #475569); line-height:1.55;">${escapeHTML(activeLesson.description)}</p>` : ''}

                     <div class="teacher-filter-tabs" style="margin-bottom:16px;" role="tablist">
                       <button type="button" class="teacher-filter-btn ${appState.guideSubTab === 'overview' ? 'is-active' : ''}" data-guide-subtab="overview">Vocabulary (${vocabRows.length})</button>
                       <button type="button" class="teacher-filter-btn ${appState.guideSubTab === 'grammar' ? 'is-active' : ''}" data-guide-subtab="grammar">Grammar &amp; Sentences (${pronRows.length})</button>
                       <button type="button" class="teacher-filter-btn ${appState.guideSubTab === 'writing' ? 'is-active' : ''}" data-guide-subtab="writing">Writing (${writingRows.length})</button>
                       <button type="button" class="teacher-filter-btn ${appState.guideSubTab === 'keys' ? 'is-active' : ''}" data-guide-subtab="keys">Answer Keys (${exerciseRows.length})</button>
                     </div>

                     ${
                       appState.guideSubTab === 'overview'
                         ? vocabRows.length === 0
                           ? `<p class="teacher-empty-note">No vocabulary rows entered for this lesson.</p>`
                           : `<div class="teacher-guide-kv-grid">
                                ${vocabRows
                                  .map(
                                    (v) => `
                                  <div class="teacher-panel-row">
                                    <div style="min-width:0; flex:1;">
                                      <div class="teacher-row-title chinese-kaiti" style="font-size:1.15rem;">${escapeHTML(v.character || '')}</div>
                                      <div class="teacher-inline-meta">${escapeHTML(v.pinyin || '')} · ${escapeHTML(v.meaning || '')}</div>
                                    </div>
                                    <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" data-guide-speak="${escapeHTML(v.character || '')}">Listen</button>
                                  </div>
                                `
                                  )
                                  .join('')}
                              </div>`
                         : appState.guideSubTab === 'grammar'
                         ? pronRows.length === 0
                           ? `<p class="teacher-empty-note">No grammar or pronunciation focus rows entered for this lesson.</p>`
                           : `<div class="teacher-panel-list">
                                ${pronRows
                                  .map(
                                    (p) => `
                                  <div class="teacher-panel-row">
                                    <div style="min-width:0; flex:1;">
                                      ${p.focus ? `<div class="teacher-inline-meta" style="margin-bottom:4px;">${escapeHTML(p.focus)}</div>` : ''}
                                      <div class="teacher-row-title chinese-kaiti" style="font-size:1.12rem;">${escapeHTML(p.chinese || '')}</div>
                                      <div class="teacher-inline-meta">${escapeHTML(p.pinyin || '')} · ${escapeHTML(p.meaning || '')}</div>
                                    </div>
                                    <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" data-guide-speak="${escapeHTML(p.chinese || '')}">Listen</button>
                                  </div>
                                `
                                  )
                                  .join('')}
                              </div>`
                         : appState.guideSubTab === 'writing'
                         ? writingRows.length === 0
                           ? `<p class="teacher-empty-note">No writing character rows entered for this lesson.</p>`
                           : `<div class="teacher-guide-kv-grid">
                                ${writingRows
                                  .map(
                                    (w) => `
                                  <div class="teacher-panel-row">
                                    <div style="min-width:0; flex:1;">
                                      <div class="teacher-row-title chinese-kaiti" style="font-size:1.35rem;">${escapeHTML(w.character || '')}</div>
                                      <div class="teacher-inline-meta">${escapeHTML(w.pinyin || '')} · ${escapeHTML(w.meaning || '')}${w.strokeCount ? ` · ${w.strokeCount} strokes` : ''}${w.radical ? ` · Radical ${escapeHTML(w.radical)}` : ''}</div>
                                    </div>
                                    <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" data-guide-speak="${escapeHTML(w.character || '')}">Listen</button>
                                  </div>
                                `
                                  )
                                  .join('')}
                              </div>`
                         : exerciseRows.length === 0
                         ? `<p class="teacher-empty-note">No exercises entered for this lesson.</p>`
                         : `<div class="teacher-panel-list">
                              ${exerciseRows
                                .map((ex, idx) => {
                                  const opts = [
                                    ex.optionA ? `A. ${ex.optionA}` : '',
                                    ex.optionB ? `B. ${ex.optionB}` : '',
                                    ex.optionC ? `C. ${ex.optionC}` : '',
                                    ex.optionD ? `D. ${ex.optionD}` : '',
                                    ex.optionE ? `E. ${ex.optionE}` : ''
                                  ].filter(Boolean);
                                  return `
                                  <div class="teacher-guide-answer-card">
                                    <div class="teacher-inline-meta">#${idx + 1} · ${escapeHTML(ex.type || 'exercise')}</div>
                                    <div class="teacher-row-title" style="margin:4px 0;">${escapeHTML(ex.question || ex.groupTitle || 'Audio / Visual Prompt')}</div>
                                    ${ex.pinyin ? `<div class="teacher-inline-meta" style="margin-bottom:4px;">${escapeHTML(ex.pinyin)}</div>` : ''}
                                    ${opts.length > 0 ? `<div class="teacher-inline-meta" style="margin-bottom:6px;">Options: ${escapeHTML(opts.join(' · '))}</div>` : ''}
                                    <div style="font-size:0.86rem; font-weight:700; color:#0f766e;">Answer Key: ${escapeHTML(resolveCorrectOptionLabel(ex))}</div>
                                    ${ex.explanation ? `<div style="font-size:0.83rem; color:var(--text-muted, #475569); margin-top:4px; line-height:1.45;">Note: ${escapeHTML(ex.explanation)}</div>` : ''}
                                  </div>
                                `;
                                })
                                .join('')}
                            </div>`
                     }
                   `
                 }
               </section>
             </div>`
      }
    `;

    mainEl.querySelectorAll('[data-guide-course]').forEach((btn) => {
      btn.onclick = () => {
        appState.guideCourseFilter = btn.getAttribute('data-guide-course') || 'All';
        renderRoot();
      };
    });
    const gSearch = document.getElementById('teacherGuideSearchInput');
    if (gSearch) {
      gSearch.oninput = () => {
        appState.guideSearch = gSearch.value;
        const pos = gSearch.selectionStart || gSearch.value.length;
        renderRoot();
        const next = document.getElementById('teacherGuideSearchInput');
        if (next) {
          next.focus();
          try { next.setSelectionRange(pos, pos); } catch (_) {}
        }
      };
    }
    mainEl.querySelectorAll('[data-pick-guide]').forEach((btn) => {
      btn.onclick = () => {
        appState.guideLessonId = btn.getAttribute('data-pick-guide') || '';
        renderRoot();
      };
    });
    mainEl.querySelectorAll('[data-guide-subtab]').forEach((btn) => {
      btn.onclick = () => {
        appState.guideSubTab = btn.getAttribute('data-guide-subtab') || 'overview';
        renderRoot();
      };
    });
    mainEl.querySelectorAll('[data-guide-speak]').forEach((btn) => {
      btn.onclick = () => speakChinese(btn.getAttribute('data-guide-speak') || '');
    });
  }

  function switchTeacherNav(navId) {
    const allowedNav = getVisibleTeacherNavItems();
    const clean = allowedNav.some((i) => i.id === navId) ? navId : 'dashboard';
    appState.activeNav = clean;
    appState.mobileNavOpen = false;
    if (clean !== 'slides' && appState.viewMode === 'studio') {
      const deck = getActiveDeck();
      if (deck) void persistDeckNow(deck, true);
      appState.viewMode = 'library';
    }
    try {
      if (window.location.hash !== `#${clean}`) {
        history.replaceState(null, '', `#${clean}`);
      }
    } catch (_) {}
    renderRoot();
    // Stale-while-revalidate quietly when switching tabs
    if (isTeacherPortalAuthorized(appState.auth)) {
      if (clean === 'slides' && !isTeachingSlidesHidden()) void loadDecksForUser({ force: false });
      else if (['classes', 'progress', 'online', 'dashboard'].includes(clean)) void loadTeacherPortalWorkspace({ force: false });
    }
  }

  function isTeacherPortalAuthorized(authState) {
    if (!authState || !authState.user) return false;
    const acc = String(authState.profile?.accountStatus ?? authState.user?.accountStatus ?? 'active').trim().toLowerCase();
    if (acc === 'inactive' || acc === 'disabled' || acc === 'suspended') return false;
    return Boolean(
      authState.isAdmin ||
        authState.isTeacher ||
        authState.user?.role === 'teacher' ||
        authState.profile?.role === 'teacher'
    );
  }

  function renderAccessGate(root, authState) {
    const accRaw = String(authState?.profile?.accountStatus ?? authState?.user?.accountStatus ?? 'active').trim().toLowerCase();
    const isInactive = Boolean(authState?.user && (accRaw === 'inactive' || accRaw === 'disabled' || accRaw === 'suspended'));
    const isSignedIn = Boolean(authState && authState.user && !isInactive);
    root.innerHTML = `
      <div class="teacher-gate-card">
        <div class="teacher-gate-icon" aria-hidden="true">🎓</div>
        <h1>${
          isInactive
            ? 'Account Deactivated'
            : isSignedIn
            ? 'Educator Access Required'
            : 'Sign In to Teacher Portal'
        }</h1>
        <p>
          ${
            isInactive
              ? 'Your account has been deactivated by an administrator. Please contact support for assistance.'
              : isSignedIn
              ? `Signed in as ${escapeHTML(authState.user.email || '')} (Student). Student accounts can view Homepage, Stories, Reels, Games, and Lessons. Ask an Administrator to assign the Teacher role to open the Teacher Portal.`
              : isTeachingSlidesHidden()
              ? 'Sign in with a Teacher or Administrator account to view your classes, monitor student progress, manage Mock Exams, update Online Class schedules, and browse view-only Lesson Guides.'
              : 'Sign in with a Teacher or Administrator account to view your classes, monitor student progress, manage Teaching Slides, update Online Class schedules, and browse Lesson Guides.'
          }
        </p>
        <div style="display:flex; justify-content:center; gap:10px; flex-wrap:wrap;">
          <button type="button" class="teacher-btn teacher-btn-primary" id="teacherGateSignInBtn">
            ${isSignedIn ? 'Switch Account' : 'Sign In as Teacher / Admin'}
          </button>
          <a href="index.html" class="teacher-btn teacher-btn-secondary">Back to Home</a>
        </div>
      </div>
    `;
    const btn = document.getElementById('teacherGateSignInBtn');
    if (btn) {
      btn.onclick = () => {
        if (window.LinguaAuthUI && typeof window.LinguaAuthUI.openAuthModal === 'function') {
          window.LinguaAuthUI.openAuthModal('signin');
        }
      };
    }
  }

  const studioRailScrollState = { deckId: '', scrollTop: 0, scrollLeft: 0 };

  function renderRoot() {
    const root = document.getElementById('teacherRoot');
    if (!root) return;
    // Capture slide rail scroll position BEFORE replacing root.innerHTML so switching/editing slides never snaps back to Slide 1
    const existingRail = document.getElementById('studioSlideRail');
    const existingDeck = getActiveDeck();
    if (existingRail && existingDeck) {
      studioRailScrollState.deckId = existingDeck.id;
      studioRailScrollState.scrollTop = existingRail.scrollTop;
      studioRailScrollState.scrollLeft = existingRail.scrollLeft;
    }
    const authState = appState.auth;
    if (!authState || (!authState.ready && !authState.user)) {
      return;
    }
    const isAuthorized = isTeacherPortalAuthorized(authState);
    if (!isAuthorized) {
      if (appState.isPresenting) closePresentOverlay();
      renderAccessGate(root, authState);
      return;
    }

    const educatorName = authState.profile?.username || authState.user?.displayName || 'Educator';
    const educatorRole = authState.isAdmin ? 'Administrator' : 'Teacher';
    const visibleNavItems = getVisibleTeacherNavItems();
    if (isTeachingSlidesHidden() && appState.activeNav === 'slides') {
      appState.activeNav = 'dashboard';
    }
    const activeItem = visibleNavItems.find((i) => i.id === appState.activeNav) || visibleNavItems[0];

    const isCollapsed = Boolean(appState.sidebarCollapsed);
    const toggleActionLabel = isCollapsed ? 'Show menu' : 'Hide menu';

    root.innerHTML = `
      <div class="teacher-portal-layout ${appState.mobileNavOpen ? 'is-nav-open' : ''} ${isCollapsed ? 'is-sidebar-collapsed' : ''}" id="teacherPortalLayout">
        <div class="teacher-mobile-bar">
          <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" id="teacherMobileNavToggle" aria-expanded="${appState.mobileNavOpen ? 'true' : 'false'}">
            Menu · ${escapeHTML(activeItem.label)}
          </button>
          <span class="teacher-inline-meta">${escapeHTML(educatorName)}</span>
        </div>

        <aside class="teacher-sidebar" id="teacherSidebar" aria-label="Teacher Portal Navigation">
          <div class="teacher-sidebar-brand">
            <div class="teacher-sidebar-title">Teacher Portal</div>
            <div class="teacher-inline-meta">${escapeHTML(educatorName)} · ${escapeHTML(educatorRole)}</div>
          </div>
          <nav class="teacher-nav-list">
            ${visibleNavItems.map(
              (item) => `
              <button
                type="button"
                class="teacher-nav-btn ${appState.activeNav === item.id ? 'is-active' : ''}"
                data-teacher-nav="${escapeHTML(item.id)}"
                title="${escapeHTML(item.label)}"
                aria-label="${escapeHTML(item.label)}"
              >
                ${TEACHER_NAV_ICONS[item.id] || ''}
                <span class="teacher-nav-label">${escapeHTML(item.label)}</span>
              </button>
            `
            ).join('')}
          </nav>
        </aside>

        <div class="teacher-portal-main" id="teacherPortalMain">
          <div class="teacher-workspace-toolbar">
            <button
              type="button"
              class="portal-sidebar-toggle teacher-sidebar-toggle"
              id="teacherSidebarToggleBtn"
              aria-expanded="${isCollapsed ? 'false' : 'true'}"
              aria-controls="teacherSidebar"
              aria-label="${toggleActionLabel}"
              title="${toggleActionLabel}"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16"/></svg>
              <span class="teacher-sidebar-toggle-text">${toggleActionLabel}</span>
            </button>
            <span class="teacher-workspace-crumb">
              <span>Teacher Portal</span>
              <span aria-hidden="true">/</span>
              <strong>${escapeHTML(activeItem.label)}</strong>
            </span>
          </div>
          <div class="teacher-portal-view-body" id="teacherPortalViewBody"></div>
        </div>
      </div>
    `;

    const mobileToggle = document.getElementById('teacherMobileNavToggle');
    if (mobileToggle) {
      mobileToggle.onclick = () => {
        appState.mobileNavOpen = !appState.mobileNavOpen;
        renderRoot();
      };
    }

    const railToggle = document.getElementById('teacherSidebarToggleBtn');
    if (railToggle) {
      railToggle.onclick = () => {
        appState.sidebarCollapsed = !appState.sidebarCollapsed;
        writeTeacherSidebarCollapsed(appState.sidebarCollapsed);
        const layoutEl = document.getElementById('teacherPortalLayout');
        if (layoutEl) {
          layoutEl.classList.toggle('is-sidebar-collapsed', appState.sidebarCollapsed);
        }
        const nextLabel = appState.sidebarCollapsed ? 'Show menu' : 'Hide menu';
        railToggle.setAttribute('aria-expanded', appState.sidebarCollapsed ? 'false' : 'true');
        railToggle.setAttribute('aria-label', nextLabel);
        railToggle.setAttribute('title', nextLabel);
        const textSpan = railToggle.querySelector('.teacher-sidebar-toggle-text');
        if (textSpan) textSpan.textContent = nextLabel;
      };
    }

    root.querySelectorAll('[data-teacher-nav]').forEach((btn) => {
      btn.onclick = () => switchTeacherNav(btn.getAttribute('data-teacher-nav') || 'dashboard');
    });

    const viewBodyEl = document.getElementById('teacherPortalViewBody');
    if (!viewBodyEl) return;

    if (!isTeachingSlidesHidden() && appState.activeNav === 'slides') {
      if (appState.viewMode === 'studio' && getActiveDeck()) {
        renderStudioView(viewBodyEl);
      } else {
        renderLibraryView(viewBodyEl);
      }
    } else if (appState.activeNav === 'classes') {
      renderMyClassesSection(viewBodyEl);
    } else if (appState.activeNav === 'progress') {
      renderStudentProgressSection(viewBodyEl);
    } else if (appState.activeNav === 'extra-exercises') {
      renderExtraExercisesSection(viewBodyEl);
    } else if (appState.activeNav === 'student-answers') {
      renderStudentAnswersSection(viewBodyEl);
    } else if (appState.activeNav === 'mock-exams') {
      renderMockExamsSection(viewBodyEl);
    } else if (appState.activeNav === 'online') {
      renderOnlineClassSection(viewBodyEl);
    } else if (appState.activeNav === 'guides') {
      renderLessonGuidesSection(viewBodyEl);
    } else {
      renderDashboardSection(viewBodyEl);
    }
    bindForceRefreshButtons(viewBodyEl);
  }

  function buildTeacherExercisesCtx() {
    return {
      isAdmin: () => isPortalAdminUser(appState.auth),
      getApiBase: () =>
        window.LinguaBackend && typeof window.LinguaBackend.getApiBase === 'function'
          ? window.LinguaBackend.getApiBase()
          : '',
      getAuthHeaders: async () => {
        const hdrs = {};
        const api = getAuthApi();
        let tok = '';
        if (api && typeof api.getAuthToken === 'function') tok = api.getAuthToken() || '';
        if (!tok && api && typeof api.ensureWorkerAuthToken === 'function') {
          try {
            tok = (await api.ensureWorkerAuthToken({ forceRefresh: false })) || '';
          } catch (_) {}
        }
        if (!tok && api && typeof api.getIdToken === 'function') {
          try {
            tok = (await api.getIdToken()) || '';
          } catch (_) {}
        }
        if (tok) hdrs['Authorization'] = `Bearer ${tok}`;
        const uid = appState.auth?.user?.uid || appState.auth?.profile?.uid || '';
        if (uid) {
          hdrs['X-User-Uid'] = uid;
          if (isPortalAdminUser(appState.auth)) hdrs['X-Admin-Uid'] = uid;
        }
        return hdrs;
      },
      getBatches: () => (Array.isArray(appState.batches) ? appState.batches : []),
      getLessons: () => resolveLessonOptionList(),
      showToast: (msg, type) => {
        if (window.LinguaAuthUI && typeof window.LinguaAuthUI.showToast === 'function') {
          window.LinguaAuthUI.showToast(msg, type === 'error' ? 'error' : 'success');
        }
      }
    };
  }

  function renderExtraExercisesSection(container) {
    if (!window.JiedeTeacherExercises || typeof window.JiedeTeacherExercises.mountExtraExercises !== 'function') {
      container.innerHTML = `<div class="teacher-empty-state">Extra Exercises module did not load. Please refresh the page.</div>`;
      return;
    }
    window.JiedeTeacherExercises.mountExtraExercises(container, buildTeacherExercisesCtx());
  }

  function renderStudentAnswersSection(container) {
    if (!window.JiedeTeacherExercises || typeof window.JiedeTeacherExercises.mountStudentAnswers !== 'function') {
      container.innerHTML = `<div class="teacher-empty-state">Student Answers module did not load. Please refresh the page.</div>`;
      return;
    }
    window.JiedeTeacherExercises.mountStudentAnswers(container, buildTeacherExercisesCtx());
  }

  let teacherMockExamManager = null;

  function renderMockExamsSection(container) {
    if (!window.LinguaMockExamManager || typeof window.LinguaMockExamManager.create !== 'function') {
      container.innerHTML = `<div class="teacher-empty-state">Mock Exam manager script did not load. Please refresh the page.</div>`;
      return;
    }
    if (!teacherMockExamManager) {
      teacherMockExamManager = window.LinguaMockExamManager.create({
        isAdmin: () => isPortalAdminUser(appState.auth),
        getApiBase: () =>
          window.LinguaBackend && typeof window.LinguaBackend.getApiBase === 'function'
            ? window.LinguaBackend.getApiBase()
            : '',
        getAuthHeaders: async () => {
          const hdrs = {};
          const api = getAuthApi();
          let tok = '';
          if (api && typeof api.getAuthToken === 'function') {
            tok = api.getAuthToken() || '';
          }
          if (!tok && api && typeof api.ensureWorkerAuthToken === 'function') {
            try {
              tok = (await api.ensureWorkerAuthToken({ forceRefresh: false })) || '';
            } catch (_) {}
          }
          if (tok) hdrs['Authorization'] = `Bearer ${tok}`;
          const uid = appState.auth?.user?.uid || appState.auth?.profile?.uid || '';
          if (uid) {
            hdrs['X-User-Uid'] = uid;
            if (isPortalAdminUser(appState.auth)) hdrs['X-Admin-Uid'] = uid;
          }
          return hdrs;
        },
        getAvailableCourses: () => {
          const lessons = Array.isArray(appState.workbookLessons) ? appState.workbookLessons : [];
          return lessons.map((l) => l?.course || l?.level).filter(Boolean);
        },
        showToast: (msg, type) => {
          if (window.LinguaAuthUI && typeof window.LinguaAuthUI.showToast === 'function') {
            window.LinguaAuthUI.showToast(msg, type === 'error' ? 'error' : 'success');
          }
        }
      });
    }
    teacherMockExamManager.mount(container);
  }

  // Keyboard navigation during Fullscreen Present Stage & Slide Studio Shortcuts
  document.addEventListener('keydown', (e) => {
    const tag = (e.target && e.target.tagName ? e.target.tagName : '').toLowerCase();
    const isTyping = tag === 'input' || tag === 'textarea' || tag === 'select';

    if (appState.isPresenting) {
      if (e.key === 'Escape') {
        e.preventDefault();
        closePresentOverlay();
        return;
      }
      if (isTyping) return;
      const deck = getActiveDeck();
      if (!deck) return;
      const slides = parseDeckSlides(deck);
      if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') {
        e.preventDefault();
        if (appState.activeSlideIndex < slides.length - 1) {
          appState.activeSlideIndex += 1;
          renderPresentOverlay();
        }
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        if (appState.activeSlideIndex > 0) {
          appState.activeSlideIndex -= 1;
          renderPresentOverlay();
        }
      }
      return;
    }

    // Studio keyboard shortcuts
    const modalOpen = !document.getElementById('teacherModalBackdrop')?.hidden;
    if (isTeachingSlidesHidden() || appState.activeNav !== 'slides' || appState.viewMode !== 'studio' || modalOpen || isTyping) return;
    const deck = getActiveDeck();
    const slide = getActiveSlide();
    if (!deck || !slide) return;

    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) {
      e.preventDefault();
      if (undoSlideChanges(slide, deck)) renderRoot();
      return;
    }
    if ((mod && e.key.toLowerCase() === 'y') || (mod && e.shiftKey && e.key.toLowerCase() === 'z')) {
      e.preventDefault();
      if (redoSlideChanges(slide, deck)) renderRoot();
      return;
    }
    if (mod && e.key.toLowerCase() === 'c') {
      const sel = getSelectedElement(slide);
      if (sel) {
        appState.copiedElement = JSON.parse(JSON.stringify(sel));
      }
      return;
    }
    if (mod && e.key.toLowerCase() === 'v') {
      return;
    }

    if ((e.key === 'Delete' || e.key === 'Backspace') && appState.selectedElementId && !appState.editingElementId) {
      e.preventDefault();
      pushSlideUndo(slide);
      slide.elements = (slide.elements || []).filter((x) => x.id !== appState.selectedElementId);
      appState.selectedElementId = null;
      scheduleDeckAutosave(deck);
      renderRoot();
      return;
    }

    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key) && appState.selectedElementId && !appState.editingElementId) {
      const sel = getSelectedElement(slide);
      if (!sel) return;
      e.preventDefault();
      pushSlideUndo(slide);
      const step = e.shiftKey ? 2 : 0.6;
      if (e.key === 'ArrowLeft') sel.xPct = clampPct((Number(sel.xPct) || 0) - step, 0, 100 - (Number(sel.wPct) || 4));
      if (e.key === 'ArrowRight') sel.xPct = clampPct((Number(sel.xPct) || 0) + step, 0, 100 - (Number(sel.wPct) || 4));
      if (e.key === 'ArrowUp') sel.yPct = clampPct((Number(sel.yPct) || 0) - step, 0, 100 - (Number(sel.hPct) || 2));
      if (e.key === 'ArrowDown') sel.yPct = clampPct((Number(sel.yPct) || 0) + step, 0, 100 - (Number(sel.hPct) || 2));
      scheduleDeckAutosave(deck);
      renderRoot();
    }
  });

  // Global Studio Copy/Paste Handler for Images & Copied Slide Elements
  document.addEventListener('paste', (e) => {
    const modalOpen = !document.getElementById('teacherModalBackdrop')?.hidden;
    if (isTeachingSlidesHidden() || appState.activeNav !== 'slides' || appState.viewMode !== 'studio' || appState.isPresenting || modalOpen) return;
    const tag = (e.target && e.target.tagName ? e.target.tagName : '').toLowerCase();
    const isTyping = tag === 'input' || tag === 'textarea' || tag === 'select';
    if (isTyping) return;

    const deck = getActiveDeck();
    const slide = getActiveSlide();
    if (!deck || !slide) return;

    const items = Array.from(e.clipboardData?.items || []);
    const imgItem = items.find((it) => it.type && it.type.startsWith('image/'));
    if (imgItem) {
      const blob = imgItem.getAsFile();
      if (blob) {
        e.preventDefault();
        if (window.LinguaAuthUI?.showToast) {
          window.LinguaAuthUI.showToast('Pasting image onto slide…');
        }
        void insertImageBlobViaUpload(blob, 'pasted-image.png', deck, slide).catch((err) => {
          if (window.LinguaAuthUI?.showToast) {
            window.LinguaAuthUI.showToast(err instanceof Error ? err.message : 'Failed to paste image.', 'error');
          }
        });
        return;
      }
    }

    const text = (e.clipboardData?.getData('text/plain') || '').trim();
    if (text && /^https?:\/\/.+\.(png|jpe?g|webp|gif|svg)(\?.*)?$/i.test(text)) {
      e.preventDefault();
      void measureBlobAspectRatio(text).then((ratio) => {
        addImageElementToSlide(deck, slide, text, 'Pasted image', ratio);
      });
      return;
    }

    if (appState.copiedElement) {
      e.preventDefault();
      materializeSlideElements(slide, deck);
      pushSlideUndo(slide);
      const maxZ = (slide.elements || []).reduce((m, el) => Math.max(m, Number(el.zIndex) || 1), 1) + 1;
      const pasted = JSON.parse(JSON.stringify(appState.copiedElement));
      pasted.id = uidShort('el');
      pasted.xPct = clampPct((Number(pasted.xPct) || 10) + 3, 0, Math.max(0, 100 - (Number(pasted.wPct) || 20)));
      pasted.yPct = clampPct((Number(pasted.yPct) || 10) + 3, 0, Math.max(0, 100 - (Number(pasted.hPct) || 12)));
      pasted.zIndex = maxZ;
      slide.elements.push(pasted);
      appState.selectedElementId = pasted.id;
      scheduleDeckAutosave(deck);
      renderRoot();
    }
  });

  window.addEventListener('resize', () => {
    const activeSlide = getActiveSlide();
    if (!activeSlide) return;
    document.querySelectorAll('.teacher-ink-canvas').forEach((canvas) => {
      redrawCanvasStrokes(canvas, activeSlide);
    });
  });

  window.addEventListener('hashchange', () => {
    const next = resolveInitialNavFromHash();
    if (next !== appState.activeNav) {
      appState.activeNav = next;
      renderRoot();
    }
  });

  function bootstrapTeacherPortal() {
    let lastAuthKey = '';
    const handleAuthUpdate = (nextAuth) => {
      appState.auth = nextAuth;
      const isAuthorized = isTeacherPortalAuthorized(nextAuth);
      const isAdminFlag = isPortalAdminUser(nextAuth) ? '1' : '0';
      const authKey = `${nextAuth?.user?.uid || 'guest'}:${isAuthorized ? '1' : '0'}:${isAdminFlag}`;
      if (authKey !== lastAuthKey) {
        lastAuthKey = authKey;
        appState.batches = [];
        appState.studentSummaries = [];
        appState.guideCourseFilter = 'All';
        appState.guideLessonId = '';
        if (isAuthorized) {
          // 1. Hydrate local caches immediately for instant 0ms first paint
          hydrateCachedPortalData();
          renderRoot();
          // 2. Refresh in the background (API-first, parallel, skipping slow Firestore wait on success)
          if (!isTeachingSlidesHidden()) {
            void loadDecksForUser({ force: false });
          }
          void loadTeacherPortalWorkspace({ force: false });
          void loadCurriculumWorkbookForPortal({ force: false });
        } else {
          renderRoot();
        }
      } else {
        renderRoot();
      }
    };

    const api = getAuthApi();
    if (api && typeof api.subscribe === 'function') {
      api.subscribe(handleAuthUpdate);
    } else {
      window.addEventListener('lingua-auth-change', (e) => {
        if (e?.detail) handleAuthUpdate(e.detail);
      });
      setTimeout(() => {
        const lateApi = getAuthApi();
        if (lateApi && typeof lateApi.subscribe === 'function') {
          lateApi.subscribe(handleAuthUpdate);
        }
      }, 300);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrapTeacherPortal);
  } else {
    bootstrapTeacherPortal();
  }
})();
