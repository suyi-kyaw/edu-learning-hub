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

  const appState = {
    auth: null,
    decks: [],
    loadingDecks: false,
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
    const deck = {
      id: String(raw.id || uidShort('deck')),
      title: String(raw.title || 'Untitled Presentation'),
      templateLevel: normalizeTemplateLevel(raw.templateLevel || 'Raw'),
      subject: String(raw.subject || ''),
      ownerUid: String(raw.ownerUid || ''),
      ownerName: String(raw.ownerName || 'Teacher'),
      slideCount: Number(raw.slideCount) || 0,
      slidesJson: String(raw.slidesJson || '[]'),
      createdAt: String(raw.createdAt || new Date().toISOString()),
      updatedAt: String(raw.updatedAt || new Date().toISOString()),
      slides: Array.isArray(raw.slides) ? raw.slides.map((s) => makeSlide(s)) : null
    };
    parseDeckSlides(deck);
    deck.slideCount = deck.slides.length;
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
    const api = getAuthApi();
    if (!api || typeof api.saveTeacherPresentation !== 'function') return;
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
        ownerUid: deck.ownerUid,
        ownerName: deck.ownerName,
        slideCount: deck.slideCount,
        slidesJson: deck.slidesJson,
        createdAt: deck.createdAt
      });
      setSaveStatus('Saved', false);
      if (!silent && window.LinguaAuthUI?.showToast) {
        window.LinguaAuthUI.showToast('Presentation saved.');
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

  async function loadDecksForUser() {
    const api = getAuthApi();
    if (!api || typeof api.fetchTeacherPresentations !== 'function') return;
    appState.loadingDecks = true;
    renderRoot();
    try {
      const rows = await api.fetchTeacherPresentations();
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
      appState.decks = hydrated;
    } catch (_) {
      appState.decks = [];
    } finally {
      appState.loadingDecks = false;
      renderRoot();
    }
  }

  function speakChinese(text) {
    const clean = String(text || '').trim();
    if (!clean) return;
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
      const fit = el.objectFit === 'cover' ? 'cover' : 'contain';
      const br = Number(el.borderRadius) || 0;
      const op = el.opacity != null ? Number(el.opacity) : 1;
      contentHtml = safeSrc
        ? `<img class="teacher-obj-image" src="${escapeHTML(safeSrc)}" alt="${escapeHTML(el.alt || 'Slide image')}" draggable="false" style="object-fit:${fit}; border-radius:${br}px; opacity:${op};" />`
        : `<div class="teacher-obj-broken">Image unavailable</div>`;
    } else if (type === 'audio') {
      const safeSrc = sanitizeSlideMediaUrl(el.src);
      const title = el.title || 'Audio Clip';
      contentHtml = `
        <div class="teacher-audio-widget" data-audio-widget="${escapeHTML(el.id)}">
          <button type="button" class="teacher-audio-play-btn" data-audio-toggle="${escapeHTML(el.id)}" aria-label="Play or pause audio">▶</button>
          <div class="teacher-audio-meta">
            <div class="teacher-audio-title">${escapeHTML(title)}</div>
            <div class="teacher-audio-sub" data-audio-time="${escapeHTML(el.id)}">Click ▶ to play</div>
          </div>
          ${safeSrc ? `<audio preload="metadata" src="${escapeHTML(safeSrc)}" data-audio-el="${escapeHTML(el.id)}"></audio>` : ''}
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
          <span class="teacher-eyebrow">Presentation Builder</span>
          <h2 style="margin:2px 0 4px; font-size:1.3rem;">Create Presentation</h2>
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
          <span class="teacher-eyebrow">AI Lesson Architect</span>
          <h2 style="margin:2px 0 4px; font-size:1.3rem;">AI Generate Lesson Slides</h2>
          <p style="margin:0; font-size:0.88rem; color:var(--text-muted, #64748b);">Enter any course and lesson title to generate an editable 8–10 slide deck with Hanzi, Pinyin, English &amp; a mini quiz.</p>
        </div>
        <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" id="aiModalCloseBtn">✕</button>
      </div>

      <form id="teacherAiGenForm">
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
          <span>Generating 8–10 Mandarin slides (Hanzi, Pinyin, English &amp; Mini Quiz)…</span>
        </div>

        <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:14px;">
          <button type="button" class="teacher-btn teacher-btn-secondary" id="aiModalCancelBtn">Cancel</button>
          <button type="submit" class="teacher-btn teacher-btn-ai" id="aiGenerateSubmitBtn">✨ Generate 8–10 Slides</button>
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
    const submitBtn = document.getElementById('aiGenerateSubmitBtn');
    const cancelBtn = document.getElementById('aiModalCancelBtn');
    const closeBtn = document.getElementById('aiModalCloseBtn');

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

      try {
        const generated = await api.generateTeacherAiSlides({
          course,
          lessonTitle,
          focusNotes,
          accentTheme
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
          window.LinguaAuthUI.showToast(`AI generated ${slides.length} slides for "${lessonTitle}".`);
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
      }
    };
  }

  // --- Upload PowerPoint (.pptx) or PDF Modal ---
  function openUploadDeckModal() {
    const backdrop = document.getElementById('teacherModalBackdrop');
    const dialog = document.getElementById('teacherModalDialog');
    if (!backdrop || !dialog) return;

    let selectedFile = null;
    let isUploading = false;

    dialog.innerHTML = `
      <div style="display:flex; align-items:flex-start; justify-content:space-between; gap:12px; margin-bottom:16px;">
        <div>
          <span class="teacher-eyebrow">PowerPoint &amp; PDF Importer</span>
          <h2 style="margin:2px 0 4px; font-size:1.3rem;">Upload Slides from Device</h2>
          <p style="margin:0; font-size:0.88rem; color:var(--text-muted, #64748b);">Import an editable <strong>.pptx</strong> PowerPoint file or a <strong>.pdf</strong> slide deck directly into the studio.</p>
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

      <div class="teacher-ai-error" id="uploadDeckErr" role="alert" style="margin-top:12px;" hidden></div>
      <div class="teacher-ai-loading" id="uploadDeckProgress" style="margin-top:12px;" hidden>
        <span class="teacher-ai-spinner" aria-hidden="true"></span>
        <span id="uploadDeckProgressText">Processing presentation…</span>
      </div>

      <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:16px;">
        <button type="button" class="teacher-btn teacher-btn-secondary" id="uploadDeckCancelBtn">Cancel</button>
        <button type="button" class="teacher-btn teacher-btn-primary" id="uploadDeckSubmitBtn" disabled>Import &amp; Open Studio</button>
      </div>
    `;

    backdrop.hidden = false;
    backdrop.setAttribute('aria-hidden', 'false');

    const closeModal = () => {
      if (isUploading) return;
      backdrop.hidden = true;
      backdrop.setAttribute('aria-hidden', 'true');
    };
    document.getElementById('uploadDeckCloseBtn').onclick = closeModal;
    document.getElementById('uploadDeckCancelBtn').onclick = closeModal;
    backdrop.onclick = (e) => {
      if (e.target === backdrop) closeModal();
    };

    const dropzone = document.getElementById('uploadDeckDropzone');
    const fileInput = document.getElementById('uploadDeckFileInput');
    const fileLabel = document.getElementById('uploadDeckFileLabel');
    const titleInput = document.getElementById('uploadDeckTitleInput');
    const errBox = document.getElementById('uploadDeckErr');
    const progBox = document.getElementById('uploadDeckProgress');
    const progText = document.getElementById('uploadDeckProgressText');
    const submitBtn = document.getElementById('uploadDeckSubmitBtn');

    function handlePickedFile(file) {
      if (!file) return;
      errBox.hidden = true;
      const lower = String(file.name || '').toLowerCase();
      if (lower.endsWith('.ppt')) {
        selectedFile = null;
        submitBtn.disabled = true;
        errBox.textContent =
          'Legacy binary .ppt files cannot be edited directly. Please open in PowerPoint / Google Slides and Save As .pptx or Export as .pdf first.';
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
      fileLabel.textContent = `${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB)`;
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
      dropzone.classList.add('is-dragover');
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
      errBox.hidden = true;
      progBox.hidden = false;
      submitBtn.disabled = true;
      document.getElementById('uploadDeckCancelBtn').disabled = true;
      document.getElementById('uploadDeckCloseBtn').disabled = true;

      try {
        const lower = String(selectedFile.name || '').toLowerCase();
        const customTitle = String(titleInput?.value || '').trim();
        let importedDeckData = null;

        if (lower.endsWith('.pptx')) {
          progText.textContent = 'Parsing PowerPoint (.pptx) slides & extracting media…';
          if (typeof api.importTeacherPptx !== 'function') {
            throw new Error('PowerPoint importer is still loading. Please refresh and try again.');
          }
          importedDeckData = await api.importTeacherPptx(selectedFile);
        } else {
          if (!window.LinguaPdfImporter || typeof window.LinguaPdfImporter.renderPdfToSlideImages !== 'function') {
            throw new Error('PDF importer module is still loading. Please refresh and try again.');
          }
          if (typeof api.uploadTeacherMedia !== 'function') {
            throw new Error('Media upload service unavailable.');
          }
          progText.textContent = 'Rendering PDF pages…';
          const pages = await window.LinguaPdfImporter.renderPdfToSlideImages(selectedFile, (done, total) => {
            progText.textContent = `Rendering PDF page ${done} of ${total}…`;
          });
          const pdfSlides = [];
          for (let i = 0; i < pages.length; i++) {
            progText.textContent = `Uploading slide image ${i + 1} of ${pages.length}…`;
            const uploaded = await api.uploadTeacherMedia(pages[i].blob, `pdf-slide-${i + 1}.webp`);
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
                    src: uploaded.url,
                    alt: `${selectedFile.name} Page ${i + 1}`,
                    objectFit: 'contain',
                    borderRadius: 0,
                    opacity: 1
                  }
                ]
              })
            );
          }
          importedDeckData = {
            title: selectedFile.name.replace(/\.pdf$/i, '').trim() || 'Imported PDF Deck',
            templateLevel: 'Raw',
            subject: `Imported from ${selectedFile.name}`,
            slides: pdfSlides
          };
        }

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
        closeModal();
        renderRoot();
        await persistDeckNow(newDeck, true);
        if (window.LinguaAuthUI?.showToast) {
          window.LinguaAuthUI.showToast(`Imported ${slides.length} slide${slides.length === 1 ? '' : 's'} into Studio.`);
        }
      } catch (err) {
        isUploading = false;
        progBox.hidden = true;
        errBox.textContent = err instanceof Error ? err.message : 'Slide import failed.';
        errBox.hidden = false;
        submitBtn.disabled = false;
        document.getElementById('uploadDeckCancelBtn').disabled = false;
        document.getElementById('uploadDeckCloseBtn').disabled = false;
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
      return `
        <div class="teacher-inspector-section-head">Slide Properties &amp; Notes</div>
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
          <label for="inspHeading">Slide Label in Sidebar</label>
          <input type="text" class="teacher-inspector-input" id="inspHeading" value="${escapeHTML(slide.heading || '')}" placeholder="Slide title in thumbnail list" />
        </div>

        <div class="teacher-inspector-tip">
          Click any text box, image, audio track, or shape on the canvas to drag, resize, double-click to type, or paste images with <strong>Ctrl/Cmd+V</strong>.
        </div>

        <div class="teacher-inspector-field">
          <label for="inspSpeakerNotes">Typed Presenter Notes (Saved per slide)</label>
          <textarea class="teacher-inspector-textarea" style="min-height:130px;" id="inspSpeakerNotes" placeholder="Type presenter notes or reminders for this slide…">${escapeHTML(slide.speakerNotes || '')}</textarea>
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
          <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" id="studioBackLibraryBtn">← Library</button>
          <input type="text" class="teacher-title-input" id="studioDeckTitleInput" value="${escapeHTML(deck.title)}" aria-label="Presentation Title" />
          <select class="teacher-level-select" id="studioDeckLevelSelect" aria-label="Template Level">
            ${TEMPLATE_CATALOG.map(
              (t) => `<option value="${escapeHTML(t.level)}" ${deck.templateLevel === t.level ? 'selected' : ''}>${escapeHTML(t.code)}</option>`
            ).join('')}
          </select>
        </div>
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
          <span class="teacher-save-status" data-teacher-save-status>${escapeHTML(appState.saveStatus)}</span>
          <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" id="studioSaveNowBtn">Save</button>
          <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" id="studioAddSlideBtn">+ Add Slide</button>
          <button type="button" class="teacher-btn teacher-btn-accent" id="studioPresentBtn">▶ Present Fullscreen</button>
        </div>
      </div>

      <div class="teacher-studio-grid">
        <!-- Left Slide Rail -->
        <aside class="teacher-rail" aria-label="Slides List">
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

        <!-- Center Stage PowerPoint Ribbon, Canvas Preview & Draw Toolbar -->
        <section class="teacher-stage-col" aria-label="Slide Canvas">
          ${renderRibbonHTML(deck, slide)}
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

    // Wire Topbar & Slide Rail
    document.getElementById('studioBackLibraryBtn').onclick = () => {
      void persistDeckNow(deck, true);
      appState.selectedElementId = null;
      appState.editingElementId = null;
      appState.viewMode = 'library';
      renderRoot();
    };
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

  // --- Deck Library View ---
  function renderLibraryView(root) {
    const filterLevels = ['All', 'Raw', 'HSK-Basic', 'HSK01', 'HSK02', 'HSK03', 'HSK04', 'HSK05', 'HSK06'];
    const q = appState.searchQuery.trim().toLowerCase();
    const filteredDecks = appState.decks.filter((d) => {
      if (appState.filterLevel !== 'All' && normalizeTemplateLevel(d.templateLevel) !== appState.filterLevel) {
        return false;
      }
      if (!q) return true;
      return (
        String(d.title || '').toLowerCase().includes(q) ||
        String(d.subject || '').toLowerCase().includes(q) ||
        String(d.templateLevel || '').toLowerCase().includes(q)
      );
    });

    root.innerHTML = `
      <section class="teacher-hero-bar">
        <div>
          <span class="teacher-eyebrow">JiedeEdu Educator Workspace</span>
          <h1>Teacher Presentation Studio</h1>
          <p class="teacher-hero-sub">Create from scratch, HSK templates, AI, or uploaded .pptx/.pdf files — edit everything freely like PowerPoint, present fullscreen, and write or type live notes.</p>
        </div>
        <div class="teacher-hero-actions">
          <button type="button" class="teacher-btn teacher-btn-ai" id="teacherAiGenBtn">✨ AI Generate Slides</button>
          <button type="button" class="teacher-btn teacher-btn-secondary" id="teacherUploadDeckBtn">📤 Upload PPT / PDF</button>
          <button type="button" class="teacher-btn teacher-btn-secondary" id="teacherNewRawBtn">+ Blank Presentation</button>
          <button type="button" class="teacher-btn teacher-btn-primary" id="teacherNewTemplateBtn">+ New from HSK Template</button>
        </div>
      </section>

      <section class="teacher-quick-templates">
        <div class="teacher-section-head">
          <h2>Start Quickly with Editable Templates</h2>
          <span style="font-size:0.84rem; color:var(--text-muted, #64748b);">Click any template card to create an editable copy</span>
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
          <h2>My Presentations (${filteredDecks.length})</h2>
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
          <input type="search" class="teacher-search-input" id="teacherLibrarySearch" value="${escapeHTML(appState.searchQuery)}" placeholder="Search presentations…" aria-label="Search presentations" />
        </div>

        ${
          appState.loadingDecks
            ? `<div class="teacher-gate-card"><p>Loading saved presentations…</p></div>`
            : filteredDecks.length === 0
            ? `<div class="teacher-gate-card" style="margin:24px auto;">
                 <h2>No presentations found</h2>
                 <p>Upload a .pptx or .pdf presentation, let AI generate an 8–10 slide deck, or pick a template above.</p>
                 <div style="display:flex; justify-content:center; gap:10px; flex-wrap:wrap;">
                   <button type="button" class="teacher-btn teacher-btn-ai" id="emptyAiCreateBtn">✨ AI Generate Slides</button>
                   <button type="button" class="teacher-btn teacher-btn-secondary" id="emptyUploadBtn">📤 Upload PPT / PDF</button>
                   <button type="button" class="teacher-btn teacher-btn-primary" id="emptyCreateBtn">+ Create Presentation</button>
                 </div>
               </div>`
            : `<div class="teacher-decks-grid">
                ${filteredDecks
                  .map((d) => {
                    const count = parseDeckSlides(d).length;
                    const updatedStr = d.updatedAt ? String(d.updatedAt).slice(0, 10) : '';
                    return `
                    <article class="teacher-deck-card">
                      <div>
                        <div class="teacher-deck-meta-line">
                          <span>${escapeHTML(d.templateLevel)}</span>
                          <span style="font-variant-numeric:tabular-nums;">${count} slide${count === 1 ? '' : 's'}</span>
                        </div>
                        <h3>${escapeHTML(d.title)}</h3>
                        <p class="teacher-deck-sub">${escapeHTML(d.subject || 'Editable Mandarin slide deck')}${updatedStr ? ` · Updated ${escapeHTML(updatedStr)}` : ''}</p>
                      </div>
                      <div class="teacher-deck-actions">
                        <button type="button" class="teacher-btn teacher-btn-accent teacher-btn-sm" data-deck-present="${escapeHTML(d.id)}">▶ Present</button>
                        <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" data-deck-edit="${escapeHTML(d.id)}">Edit Slides</button>
                        <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" data-deck-dup="${escapeHTML(d.id)}">Duplicate</button>
                        <button type="button" class="teacher-btn teacher-btn-danger teacher-btn-sm" data-deck-del="${escapeHTML(d.id)}">Delete</button>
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

    root.querySelectorAll('[data-deck-present]').forEach((btn) => {
      btn.onclick = () => {
        appState.activeDeckId = btn.getAttribute('data-deck-present');
        appState.activeSlideIndex = 0;
        appState.viewMode = 'studio';
        openPresentOverlay();
      };
    });

    root.querySelectorAll('[data-deck-edit]').forEach((btn) => {
      btn.onclick = () => {
        appState.activeDeckId = btn.getAttribute('data-deck-edit');
        appState.activeSlideIndex = 0;
        appState.selectedElementId = null;
        appState.editingElementId = null;
        appState.viewMode = 'studio';
        renderRoot();
      };
    });

    root.querySelectorAll('[data-deck-dup]').forEach((btn) => {
      btn.onclick = async () => {
        const source = appState.decks.find((x) => x.id === btn.getAttribute('data-deck-dup'));
        if (!source) return;
        const copySlides = JSON.parse(JSON.stringify(parseDeckSlides(source)));
        const copy = hydrateDeckRecord({
          ...source,
          id: uidShort('pres'),
          title: `${source.title} (Copy)`,
          slides: copySlides,
          slidesJson: JSON.stringify(copySlides),
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        });
        appState.decks.unshift(copy);
        renderRoot();
        await persistDeckNow(copy, true);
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
              ? `Signed in as ${escapeHTML(authState.user.email || '')} (Student). Student accounts can view Homepage, Stories, Reels, Games, and Lessons. Ask an Administrator to assign the Teacher role to open the Presentation Studio.`
              : 'Sign in with a Teacher or Administrator account to create Mandarin presentations, write on stage, and save classroom notes.'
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

  function renderRoot() {
    const root = document.getElementById('teacherRoot');
    if (!root) return;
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
    if (appState.viewMode === 'studio' && getActiveDeck()) {
      renderStudioView(root);
    } else {
      renderLibraryView(root);
    }
  }

  // Keyboard navigation during Fullscreen Present Stage & PowerPoint Studio Shortcuts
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

    // Studio PowerPoint keyboard shortcuts
    const modalOpen = !document.getElementById('teacherModalBackdrop')?.hidden;
    if (appState.viewMode !== 'studio' || modalOpen || isTyping) return;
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
      // Let the native 'paste' event handle image/element pasting cleanly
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
    if (appState.viewMode !== 'studio' || appState.isPresenting || modalOpen) return;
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

  function bootstrapTeacherPortal() {
    let lastAuthKey = '';
    const handleAuthUpdate = (nextAuth) => {
      appState.auth = nextAuth;
      const isAuthorized = isTeacherPortalAuthorized(nextAuth);
      const authKey = `${nextAuth?.user?.uid || 'guest'}:${isAuthorized ? '1' : '0'}`;
      if (isAuthorized && authKey !== lastAuthKey) {
        lastAuthKey = authKey;
        void loadDecksForUser();
      } else {
        lastAuthKey = authKey;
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
