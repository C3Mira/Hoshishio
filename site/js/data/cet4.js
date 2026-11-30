/* data/cet4.js —— 内置大学英语四级高频词汇与每日短文（纯数据）
   仅声明 window.MLS_CET4，不依赖其它脚本，不含逻辑。
   groups[].words[]: { word, phonetic, pos, meaning, example, exampleZh, root, similar }
   passages[]: { id, title, subtitle, level, topic, keyWords, paragraphs:[{ en, zh }] }
   由 pages/english.js 读取并合并进现有词库 / 单词卡 / 阅读与 TTS 流程。 */
window.MLS_CET4 = {
  version: '1.0.0',
  title: '大学英语四级高频词汇',
  note: '按主题与字母分组，共 120 个四级高频词；每个词都配例句、词根词缀和近义词提示。',
  groups: [
    {
      id: 'academic',
      name: '学术与学习',
      words: [
        { word: 'acquire', phonetic: '/əˈkwaɪər/', pos: 'v.', meaning: '获得；学到', example: 'Students acquire new skills through practice and careful reading.', exampleZh: '学生通过练习和仔细阅读获得新技能。', root: 'ac-（加强）+ quir（寻求）→ 不断寻求而获得', similar: 'obtain 获得；gain 得到' },
        { word: 'analyze', phonetic: '/ˈænəlaɪz/', pos: 'v.', meaning: '分析', example: 'Scientists analyze the data before they draw a conclusion.', exampleZh: '科学家在得出结论之前会分析数据。', root: 'ana-（分开）+ lys（松开）+ -ize → 拆开来看', similar: 'examine 检查；evaluate 评估' },
        { word: 'approach', phonetic: '/əˈprəʊtʃ/', pos: 'n./v.', meaning: '方法；接近', example: 'This approach is simple, but it works well in practice.', exampleZh: '这个方法很简单，但在实践中效果很好。', root: 'ap-（向）+ proach（靠近）→ 靠近', similar: 'method 方法；access 接近' },
        { word: 'assess', phonetic: '/əˈses/', pos: 'v.', meaning: '评估；评价', example: 'Teachers assess student work with a clear set of standards.', exampleZh: '教师用一套清晰的标准评估学生作业。', root: 'as-（向）+ sess（坐）→ 坐下来定价', similar: 'evaluate 评估；estimate 估计' },
        { word: 'concept', phonetic: '/ˈkɒnsept/', pos: 'n.', meaning: '概念；观念', example: 'The concept of infinity is difficult for many beginners.', exampleZh: '无限这个概念对许多初学者来说很难。', root: 'con-（共同）+ cept（拿取）→ 共同把握的想法', similar: 'notion 概念；idea 想法' },
        { word: 'context', phonetic: '/ˈkɒntekst/', pos: 'n.', meaning: '语境；背景', example: 'In this context, the word carries a special meaning.', exampleZh: '在这个语境中，这个词有特殊含义。', root: 'con-（共同）+ text（编织）→ 一起编织出的背景', similar: 'background 背景；setting 环境' },
        { word: 'derive', phonetic: '/dɪˈraɪv/', pos: 'v.', meaning: '获得；源于', example: 'We derive useful information from a small sample.', exampleZh: '我们从小样本中获得有用的信息。', root: 'de-（从）+ rive（河流）→ 从源头引出', similar: 'obtain 获得；originate 起源' },
        { word: 'evaluate', phonetic: '/ɪˈvæljueɪt/', pos: 'v.', meaning: '评价；评估', example: 'Managers evaluate each plan before they spend money.', exampleZh: '管理者在花钱之前会评估每个计划。', root: 'e-（出）+ valu（价值）+ -ate → 估出价值', similar: 'assess 评估；judge 判断' },
        { word: 'evidence', phonetic: '/ˈevɪdəns/', pos: 'n.', meaning: '证据；迹象', example: 'There is clear evidence that the climate is changing.', exampleZh: '有明确的证据表明气候正在变化。', root: 'e-（出）+ vid（看）+ -ence → 看得见的东西', similar: 'proof 证明；sign 迹象' },
        { word: 'hypothesis', phonetic: '/haɪˈpɒθəsɪs/', pos: 'n.', meaning: '假设；假说', example: 'The hypothesis must be tested against real data.', exampleZh: '这个假设必须用真实数据来检验。', root: 'hypo-（下面）+ thesis（放置）→ 放在下面作前提', similar: 'assumption 假设；theory 理论' }
      ]
    },
    {
      id: 'thinking',
      name: '思维与逻辑',
      words: [
        { word: 'assume', phonetic: '/əˈsjuːm/', pos: 'v.', meaning: '假定；认为', example: 'We assume that the machine is working correctly.', exampleZh: '我们假定机器运转正常。', root: 'as-（向）+ sume（拿）→ 拿过来当前提', similar: 'suppose 假定；presume 推测' },
        { word: 'conclude', phonetic: '/kənˈkluːd/', pos: 'v.', meaning: '得出结论；结束', example: 'Researchers conclude that sleep improves memory.', exampleZh: '研究人员得出结论：睡眠能改善记忆。', root: 'con-（共同）+ clude（关闭）→ 一起收口', similar: 'infer 推断；deduce 演绎' },
        { word: 'contrast', phonetic: '/ˈkɒntrɑːst/', pos: 'n./v.', meaning: '对比；差异', example: 'The contrast between the two pictures is easy to see.', exampleZh: '两张图片之间的差异很容易看出来。', root: 'contra-（相反）+ st（站）→ 相对而立', similar: 'compare 比较；difference 差异' },
        { word: 'define', phonetic: '/dɪˈfaɪn/', pos: 'v.', meaning: '定义；界定', example: 'Please define the term before you use it in the essay.', exampleZh: '在文章中使用这个术语之前，请先定义它。', root: 'de-（加强）+ fine（边界）→ 划出边界', similar: 'specify 明确；describe 描述' },
        { word: 'distinguish', phonetic: '/dɪˈstɪŋɡwɪʃ/', pos: 'v.', meaning: '区分；辨别', example: 'It is hard to distinguish the twins by their voices.', exampleZh: '很难通过声音区分这对双胞胎。', root: 'dis-（分开）+ stingu（刺）+ -ish → 做记号分开', similar: 'differentiate 区分；tell apart 分辨' },
        { word: 'infer', phonetic: '/ɪnˈfɜːr/', pos: 'v.', meaning: '推断；推论', example: 'From the data we infer that sales will rise.', exampleZh: '从数据中我们推断销售额会上升。', root: 'in-（进入）+ fer（带来）→ 把结论带进来', similar: 'deduce 推断；conclude 断定' },
        { word: 'interpret', phonetic: '/ɪnˈtɜːprɪt/', pos: 'v.', meaning: '解释；口译', example: 'Readers may interpret the ending in several ways.', exampleZh: '读者可能会以多种方式解读这个结局。', root: 'inter-（在…之间）+ pret（价值/交易）→ 在双方之间沟通', similar: 'explain 解释；translate 翻译' },
        { word: 'justify', phonetic: '/ˈdʒʌstɪfaɪ/', pos: 'v.', meaning: '证明…合理；辩护', example: 'You must justify your choice with strong evidence.', exampleZh: '你必须用有力的证据证明你的选择是合理的。', root: 'just（公正）+ -ify（使）→ 使显得公正', similar: 'defend 辩护；support 支持' },
        { word: 'relevant', phonetic: '/ˈreləvənt/', pos: 'adj.', meaning: '相关的；切题的', example: 'Please provide relevant examples in your report.', exampleZh: '请在报告中提供相关的例子。', root: 're-（再）+ lev（举起）+ -ant → 能举到题上的', similar: 'related 相关的；applicable 适用的' },
        { word: 'sufficient', phonetic: '/səˈfɪʃənt/', pos: 'adj.', meaning: '足够的；充分的', example: 'The evidence is sufficient to support the claim.', exampleZh: '这些证据足以支持这一主张。', root: 'suf-（下面）+ fic（做）+ -ient → 做到位就够', similar: 'adequate 足够的；enough 充足的' }
      ]
    },
    {
      id: 'science',
      name: '科学与技术',
      words: [
        { word: 'component', phonetic: '/kəmˈpəʊnənt/', pos: 'n.', meaning: '组成部分；零件', example: 'Each component of the system has a specific job.', exampleZh: '系统的每个组成部分都有特定的任务。', root: 'com-（共同）+ pon（放置）+ -ent → 共同放进去的部件', similar: 'element 元素；part 部分' },
        { word: 'function', phonetic: '/ˈfʌŋkʃn/', pos: 'n./v.', meaning: '功能；函数；运作', example: 'The main function of the heart is to pump blood.', exampleZh: '心脏的主要功能是泵血。', root: 'funct（执行）+ -ion → 执行的作用', similar: 'role 作用；duty 功能' },
        { word: 'generate', phonetic: '/ˈdʒenəreɪt/', pos: 'v.', meaning: '产生；生成', example: 'The reaction can generate a large amount of heat.', exampleZh: '这个反应能产生大量热量。', root: 'gener（产生）+ -ate → 使产生', similar: 'produce 产生；create 创造' },
        { word: 'mechanism', phonetic: '/ˈmekənɪzəm/', pos: 'n.', meaning: '机制；机械装置', example: 'The mechanism behind the effect is still unknown.', exampleZh: '这种效应背后的机制仍然未知。', root: 'mechan（机器）+ -ism → 机器般的运作方式', similar: 'system 系统；process 过程' },
        { word: 'modify', phonetic: '/ˈmɒdɪfaɪ/', pos: 'v.', meaning: '修改；调整', example: 'We need to modify the design to save energy.', exampleZh: '我们需要修改设计以节省能源。', root: 'mod（尺度）+ -ify → 按尺度调整', similar: 'adjust 调整；alter 改变' },
        { word: 'phenomenon', phonetic: '/fəˈnɒmɪnən/', pos: 'n.', meaning: '现象', example: 'This phenomenon appears only at very low temperatures.', exampleZh: '这种现象只在极低温度下出现。', root: 'phen（显现）+ -omenon → 显现出来的事', similar: 'occurrence 现象；event 事件' },
        { word: 'potential', phonetic: '/pəˈtenʃl/', pos: 'adj./n.', meaning: '潜在的；潜力', example: 'The new method has great potential for saving time.', exampleZh: '这种新方法在节省时间方面有很大潜力。', root: 'pot（能力）+ -ent + -ial → 有能力但未显现', similar: 'possible 可能的；capability 能力' },
        { word: 'precise', phonetic: '/prɪˈsaɪs/', pos: 'adj.', meaning: '精确的；准确的', example: 'The measurement is precise enough for our experiment.', exampleZh: '这个测量对我们的实验来说足够精确。', root: 'pre-（预先）+ cise（切）→ 预先切得整整齐齐', similar: 'accurate 准确的；exact 精确的' },
        { word: 'transform', phonetic: '/trænsˈfɔːm/', pos: 'v.', meaning: '转变；改造', example: 'Computers transform the way people learn languages.', exampleZh: '计算机改变了人们学习语言的方式。', root: 'trans-（越过）+ form（形状）→ 改变形状', similar: 'convert 转换；change 改变' },
        { word: 'variable', phonetic: '/ˈveəriəbl/', pos: 'n./adj.', meaning: '变量；多变的', example: 'Temperature is a key variable in this experiment.', exampleZh: '温度是这个实验中的一个关键变量。', root: 'vari（变化）+ -able → 会变化的量', similar: 'factor 因素；changeable 易变的' }
      ]
    },
    {
      id: 'society',
      name: '社会与人文',
      words: [
        { word: 'community', phonetic: '/kəˈmjuːnəti/', pos: 'n.', meaning: '社区；群体', example: 'The whole community helped rebuild the old library.', exampleZh: '整个社区都参与重建了那座旧图书馆。', root: 'com-（共同）+ mun（服务）+ -ity → 共同互助的群体', similar: 'neighborhood 社区；society 社会' },
        { word: 'culture', phonetic: '/ˈkʌltʃər/', pos: 'n.', meaning: '文化', example: 'Local culture shapes the way people greet each other.', exampleZh: '当地文化塑造了人们互相问候的方式。', root: 'cult（耕种）+ -ure → 精神上的耕作', similar: 'tradition 传统；custom 习俗' },
        { word: 'economy', phonetic: '/ɪˈkɒnəmi/', pos: 'n.', meaning: '经济；节约', example: 'The local economy depends on tourism and farming.', exampleZh: '当地经济依赖旅游业和农业。', root: 'eco（家）+ nom（管理）+ -y → 管家之道', similar: 'finance 金融；industry 产业' },
        { word: 'establish', phonetic: '/ɪˈstæblɪʃ/', pos: 'v.', meaning: '建立；确立', example: 'They plan to establish a new research center.', exampleZh: '他们计划建立一个新的研究中心。', root: 'e-（出）+ stabl（站稳）+ -ish → 站稳脚跟', similar: 'found 创建；set up 建立' },
        { word: 'influence', phonetic: '/ˈɪnfluəns/', pos: 'n./v.', meaning: '影响', example: 'Parents influence their children in many small ways.', exampleZh: '父母在许多小事上影响孩子。', root: 'in-（进入）+ flu（流）+ -ence → 流入并改变', similar: 'affect 影响；impact 冲击' },
        { word: 'institution', phonetic: '/ˌɪnstɪˈtjuːʃn/', pos: 'n.', meaning: '机构；制度', example: 'The research institution publishes a report every year.', exampleZh: '这家研究机构每年发布一份报告。', root: 'in-（内）+ stitut（建立）+ -ion → 建立起来的东西', similar: 'organization 组织；system 制度' },
        { word: 'policy', phonetic: '/ˈpɒləsi/', pos: 'n.', meaning: '政策；方针', example: 'The new policy aims to reduce air pollution.', exampleZh: '新政策旨在减少空气污染。', root: 'polic（城邦管理）+ -y → 治理之道', similar: 'rule 规则；plan 方案' },
        { word: 'population', phonetic: '/ˌpɒpjuˈleɪʃn/', pos: 'n.', meaning: '人口', example: 'The city population has grown quickly in ten years.', exampleZh: '这座城市的人口在十年间增长很快。', root: 'popul（人民）+ -ation → 全体人民', similar: 'residents 居民；people 人口' },
        { word: 'respond', phonetic: '/rɪˈspɒnd/', pos: 'v.', meaning: '回应；反应', example: 'Please respond to the email before Friday.', exampleZh: '请在周五之前回复这封邮件。', root: 're-（回）+ spond（承诺）→ 回话', similar: 'reply 回复；react 反应' },
        { word: 'structure', phonetic: '/ˈstrʌktʃər/', pos: 'n.', meaning: '结构；构造', example: 'The structure of the essay is clear and logical.', exampleZh: '这篇文章的结构清晰而有逻辑。', root: 'struct（建造）+ -ure → 建造方式', similar: 'framework 框架；organization 构造' }
      ]
    },
    {
      id: 'nature',
      name: '环境与自然',
      words: [
        { word: 'adapt', phonetic: '/əˈdæpt/', pos: 'v.', meaning: '适应；改编', example: 'Animals adapt to changes in food and weather.', exampleZh: '动物会适应食物和天气的变化。', root: 'ad-（向）+ apt（合适）→ 变得合适', similar: 'adjust 调整；fit 适应' },
        { word: 'climate', phonetic: '/ˈklaɪmət/', pos: 'n.', meaning: '气候', example: 'The climate here is mild, with plenty of rain.', exampleZh: '这里的气候温和，雨水充足。', root: 'clim（倾斜）+ -ate → 阳光倾斜决定气候', similar: 'weather 天气；environment 环境' },
        { word: 'conserve', phonetic: '/kənˈsɜːv/', pos: 'v.', meaning: '保护；节约', example: 'We must conserve water during the dry season.', exampleZh: '在旱季我们必须节约用水。', root: 'con-（共同）+ serv（保存）→ 一起保存', similar: 'preserve 保护；save 节省' },
        { word: 'decline', phonetic: '/dɪˈklaɪn/', pos: 'v./n.', meaning: '下降；拒绝', example: 'Sales decline when the weather becomes very cold.', exampleZh: '天气变得很冷时，销售额会下降。', root: 'de-（向下）+ cline（倾斜）→ 向下倾斜', similar: 'decrease 减少；refuse 拒绝' },
        { word: 'ecosystem', phonetic: '/ˈiːkəʊsɪstəm/', pos: 'n.', meaning: '生态系统', example: 'A healthy ecosystem supports many kinds of life.', exampleZh: '健康的生态系统支持多种生命。', root: 'eco（家园）+ system（系统）→ 家园系统', similar: 'environment 环境；habitat 栖息地' },
        { word: 'emit', phonetic: '/iˈmɪt/', pos: 'v.', meaning: '排放；发出', example: 'Cars emit gases that can harm the air.', exampleZh: '汽车排放的气体会损害空气。', root: 'e-（出）+ mit（送）→ 送出去', similar: 'release 释放；discharge 排放' },
        { word: 'environment', phonetic: '/ɪnˈvaɪrənmənt/', pos: 'n.', meaning: '环境', example: 'The environment improves when people plant more trees.', exampleZh: '当人们种更多树时，环境会改善。', root: 'environ（包围）+ -ment → 包围着我们的一切', similar: 'surroundings 环境；setting 环境' },
        { word: 'resource', phonetic: '/rɪˈsɔːs/', pos: 'n.', meaning: '资源', example: 'Water is a limited resource in many dry regions.', exampleZh: '在许多干旱地区，水是一种有限的资源。', root: 're-（再）+ source（源泉）→ 可再取用的源泉', similar: 'material 材料；supply 供给' },
        { word: 'survive', phonetic: '/səˈvaɪv/', pos: 'v.', meaning: '生存；幸存', example: 'Few plants survive in such salty soil.', exampleZh: '很少有植物能在这样盐分高的土壤中存活。', root: 'sur-（超过）+ vive（活）→ 活过难关', similar: 'endure 忍耐；last 持续' },
        { word: 'sustainable', phonetic: '/səˈsteɪnəbl/', pos: 'adj.', meaning: '可持续的', example: 'We need a sustainable plan for the city.', exampleZh: '我们需要一个面向城市的可持续计划。', root: 'sus-（下面）+ tain（握住）+ -able → 能从下面托住', similar: 'renewable 可再生的；lasting 持久的' }
      ]
    },
    {
      id: 'business',
      name: '工作与商业',
      words: [
        { word: 'achieve', phonetic: '/əˈtʃiːv/', pos: 'v.', meaning: '实现；达到', example: 'She worked hard to achieve her goal this year.', exampleZh: '她今年努力工作以实现自己的目标。', root: 'a-（向）+ chieve（头）→ 达到顶点', similar: 'accomplish 完成；attain 达到' },
        { word: 'benefit', phonetic: '/ˈbenɪfɪt/', pos: 'n./v.', meaning: '好处；受益', example: 'Regular exercise can benefit both body and mind.', exampleZh: '规律锻炼对身心都有好处。', root: 'bene-（好）+ fit（做）→ 做好事', similar: 'advantage 优势；profit 收益' },
        { word: 'consume', phonetic: '/kənˈsjuːm/', pos: 'v.', meaning: '消耗；消费', example: 'Modern homes consume less energy than old ones.', exampleZh: '现代住宅比旧住宅消耗更少的能源。', root: 'con-（完全）+ sume（拿）→ 全部用掉', similar: 'use up 耗尽；spend 花费' },
        { word: 'demand', phonetic: '/dɪˈmɑːnd/', pos: 'n./v.', meaning: '需求；要求', example: 'The demand for online courses keeps growing.', exampleZh: '对在线课程的需求持续增长。', root: 'de-（加强）+ mand（命令）→ 强烈要求', similar: 'require 需要；request 请求' },
        { word: 'efficient', phonetic: '/ɪˈfɪʃnt/', pos: 'adj.', meaning: '高效的；效率高的', example: 'The new engine is efficient and very quiet.', exampleZh: '新发动机效率高，而且非常安静。', root: 'ef-（出）+ fic（做）+ -ient → 做出成果的', similar: 'effective 有效的；productive 高产的' },
        { word: 'employ', phonetic: '/ɪmˈplɔɪ/', pos: 'v.', meaning: '雇用；使用', example: 'The company plans to employ thirty new workers.', exampleZh: '公司计划雇用三十名新员工。', root: 'em-（进入）+ ploy（折叠）→ 纳入工作中', similar: 'hire 雇用；use 使用' },
        { word: 'finance', phonetic: '/ˈfaɪnæns/', pos: 'n./v.', meaning: '金融；资助', example: 'He studies finance and hopes to work in a bank.', exampleZh: '他学习金融，希望在一家银行工作。', root: 'fin（结束/结算）+ -ance → 结清账目', similar: 'fund 资金；funding 融资' },
        { word: 'industry', phonetic: '/ˈɪndəstri/', pos: 'n.', meaning: '工业；行业', example: 'The car industry provides many jobs in this area.', exampleZh: '汽车行业在这个地区提供了许多工作。', root: 'indu（在内）+ stru（建造）+ -y → 内部建造生产', similar: 'business 行业；manufacture 制造业' },
        { word: 'invest', phonetic: '/ɪnˈvest/', pos: 'v.', meaning: '投资；投入', example: 'They decide to invest in clean energy projects.', exampleZh: '他们决定投资清洁能源项目。', root: 'in-（进入）+ vest（衣服）→ 给项目穿上资本', similar: 'fund 资助；contribute 投入' },
        { word: 'strategy', phonetic: '/ˈstrætədʒi/', pos: 'n.', meaning: '策略；战略', example: 'Our strategy is to listen first and act later.', exampleZh: '我们的策略是先倾听，后行动。', root: 'strat（军队）+ ag（引导）+ -y → 统帅之道', similar: 'plan 计划；tactic 战术' }
      ]
    },
    {
      id: 'emotion',
      name: '情感与态度',
      words: [
        { word: 'anxious', phonetic: '/ˈæŋkʃəs/', pos: 'adj.', meaning: '焦虑的；渴望的', example: 'She feels anxious before every important exam.', exampleZh: '每次重要考试前她都会感到焦虑。', root: 'anx（收紧）+ -ious → 心里发紧', similar: 'nervous 紧张的；worried 担心的' },
        { word: 'appreciate', phonetic: '/əˈpriːʃieɪt/', pos: 'v.', meaning: '欣赏；感激', example: 'I really appreciate your help with this project.', exampleZh: '我非常感激你在这个项目上的帮助。', root: 'ap-（向）+ preci（价值）+ -ate → 看到价值', similar: 'value 重视；thank 感谢' },
        { word: 'attitude', phonetic: '/ˈætɪtjuːd/', pos: 'n.', meaning: '态度；看法', example: 'His attitude toward failure helped him improve.', exampleZh: '他对待失败的态度帮助他进步。', root: 'att（姿态）+ -itude → 表现出的姿态', similar: 'outlook 看法；approach 态度' },
        { word: 'confident', phonetic: '/ˈkɒnfɪdənt/', pos: 'adj.', meaning: '自信的；有把握的', example: 'She feels confident after a week of practice.', exampleZh: '练习一周后，她感到自信。', root: 'con-（完全）+ fid（信任）+ -ent → 完全信任自己', similar: 'assured 有把握的；certain 确定的' },
        { word: 'desire', phonetic: '/dɪˈzaɪər/', pos: 'n./v.', meaning: '渴望；欲望', example: 'He has a strong desire to travel the world.', exampleZh: '他有一个强烈的愿望，想周游世界。', root: 'de-（从）+ sire（星）→ 仰望星辰般期盼', similar: 'wish 愿望；long for 渴望' },
        { word: 'disappoint', phonetic: '/ˌdɪsəˈpɔɪnt/', pos: 'v.', meaning: '使失望', example: 'I do not want to disappoint the people who trust me.', exampleZh: '我不想让信任我的人失望。', root: 'dis-（否定）+ appoint（安排）→ 没按安排实现', similar: 'let down 使失望；discourage 使泄气' },
        { word: 'encourage', phonetic: '/ɪnˈkʌrɪdʒ/', pos: 'v.', meaning: '鼓励；促进', example: 'Teachers encourage students to ask difficult questions.', exampleZh: '老师鼓励学生提出困难的问题。', root: 'en-（使）+ courage（勇气）→ 给人勇气', similar: 'inspire 激励；support 支持' },
        { word: 'express', phonetic: '/ɪkˈspres/', pos: 'v./adj.', meaning: '表达；快速的', example: 'Please express your idea in one clear sentence.', exampleZh: '请用一句清楚的话表达你的想法。', root: 'ex-（出）+ press（压）→ 压出来', similar: 'convey 传达；state 陈述' },
        { word: 'motivate', phonetic: '/ˈməʊtɪveɪt/', pos: 'v.', meaning: '激励；促使', example: 'Good leaders motivate their teams with trust.', exampleZh: '优秀的领导者用信任激励团队。', root: 'mot（移动）+ -ivate → 推动去做', similar: 'inspire 激励；drive 驱动' },
        { word: 'sensitive', phonetic: '/ˈsensətɪv/', pos: 'adj.', meaning: '敏感的；体贴的', example: 'The sensor is sensitive to small changes in light.', exampleZh: '这个传感器对光线的微小变化很敏感。', root: 'sens（感觉）+ -itive → 容易感知的', similar: 'responsive 敏感的；delicate 微妙的' }
      ]
    },
    {
      id: 'action',
      name: '行为与动作',
      words: [
        { word: 'adjust', phonetic: '/əˈdʒʌst/', pos: 'v.', meaning: '调整；适应', example: 'Please adjust the chair before you start reading.', exampleZh: '开始阅读前请调整好椅子。', root: 'ad-（向）+ just（合适）→ 调到合适', similar: 'modify 修改；adapt 适应' },
        { word: 'attempt', phonetic: '/əˈtempt/', pos: 'v./n.', meaning: '尝试；企图', example: 'They attempt to solve the problem in a new way.', exampleZh: '他们尝试用新方法解决这个问题。', root: 'at-（向）+ tempt（试）→ 试着去做', similar: 'try 尝试；effort 努力' },
        { word: 'conduct', phonetic: '/kənˈdʌkt/', pos: 'v./n.', meaning: '实施；行为', example: 'We will conduct the survey next week.', exampleZh: '我们将在下周进行这项调查。', root: 'con-（共同）+ duct（引导）→ 带领进行', similar: 'carry out 执行；behavior 行为' },
        { word: 'demonstrate', phonetic: '/ˈdemənstreɪt/', pos: 'v.', meaning: '证明；演示', example: 'The results demonstrate that the method is reliable.', exampleZh: '结果表明这个方法是可靠的。', root: 'de-（完全）+ monstr（展示）+ -ate → 展示出来', similar: 'show 展示；prove 证明' },
        { word: 'focus', phonetic: '/ˈfəʊkəs/', pos: 'v./n.', meaning: '集中；焦点', example: 'Please focus on one task at a time.', exampleZh: '请一次专注于一项任务。', root: 'foc（炉火）+ -us → 像聚光一样集中', similar: 'concentrate 集中；center 中心' },
        { word: 'maintain', phonetic: '/meɪnˈteɪn/', pos: 'v.', meaning: '维持；保养', example: 'It is important to maintain a steady daily routine.', exampleZh: '保持稳定的日常作息很重要。', root: 'main（手）+ tain（握住）→ 用手握住', similar: 'keep 保持；preserve 维持' },
        { word: 'participate', phonetic: '/pɑːˈtɪsɪpeɪt/', pos: 'v.', meaning: '参与；参加', example: 'Students participate in group discussions every Friday.', exampleZh: '学生每周五参加小组讨论。', root: 'parti（部分）+ cip（拿）+ -ate → 拿到一份', similar: 'join 加入；engage 参与' },
        { word: 'perform', phonetic: '/pəˈfɔːm/', pos: 'v.', meaning: '执行；表演', example: 'The team will perform the experiment twice.', exampleZh: '团队将把这个实验做两次。', root: 'per-（完全）+ form（形式）→ 完整做成', similar: 'carry out 执行；act 表演' },
        { word: 'pursue', phonetic: '/pəˈsjuː/', pos: 'v.', meaning: '追求；从事', example: 'She decided to pursue a career in medicine.', exampleZh: '她决定从事医学职业。', root: 'pur-（向前）+ sue（跟随）→ 跟着往前', similar: 'seek 寻求；chase 追逐' },
        { word: 'reveal', phonetic: '/rɪˈviːl/', pos: 'v.', meaning: '揭示；显露', example: 'The study may reveal a better way to learn.', exampleZh: '这项研究可能揭示一种更好的学习方式。', root: 're-（反/再）+ veal（面纱）→ 揭开面纱', similar: 'disclose 揭露；show 显示' }
      ]
    },
    {
      id: 'description',
      name: '描述与程度',
      words: [
        { word: 'abundant', phonetic: '/əˈbʌndənt/', pos: 'adj.', meaning: '丰富的；充足的', example: 'The region has abundant water and rich soil.', exampleZh: '这个地区水资源丰富，土壤肥沃。', root: 'ab-（离开）+ und（波浪）+ -ant → 多得像波浪', similar: 'plentiful 丰富的；rich 充足的' },
        { word: 'apparent', phonetic: '/əˈpærənt/', pos: 'adj.', meaning: '明显的；表面的', example: 'It is apparent that the plan needs more time.', exampleZh: '很明显，这个计划需要更多时间。', root: 'ap-（向）+ par（出现）+ -ent → 显现出来的', similar: 'obvious 明显的；seeming 表面的' },
        { word: 'complex', phonetic: '/ˈkɒmpleks/', pos: 'adj.', meaning: '复杂的；复合的', example: 'The problem is complex, so we need a clear plan.', exampleZh: '问题很复杂，所以我们需要一个清晰的计划。', root: 'com-（共同）+ plex（编织）→ 交织在一起', similar: 'complicated 复杂的；intricate 错综的' },
        { word: 'considerable', phonetic: '/kənˈsɪdərəbl/', pos: 'adj.', meaning: '相当大的；可观的', example: 'The project needs considerable time and money.', exampleZh: '这个项目需要相当多的时间和金钱。', root: 'consider（考虑）+ -able → 值得考虑的', similar: 'substantial 大量的；significant 显著的' },
        { word: 'essential', phonetic: '/ɪˈsenʃl/', pos: 'adj.', meaning: '必要的；本质的', example: 'Water is essential for every living thing.', exampleZh: '水对每一种生物都是必需的。', root: 'ess（存在）+ -ential → 关乎存在的', similar: 'necessary 必要的；vital 至关重要的' },
        { word: 'frequent', phonetic: '/ˈfriːkwənt/', pos: 'adj.', meaning: '频繁的；常见的', example: 'He makes frequent trips between the two cities.', exampleZh: '他频繁地往返于两座城市之间。', root: 'frequ（拥挤）+ -ent → 挤在一起反复出现', similar: 'common 常见的；repeated 反复的' },
        { word: 'gradual', phonetic: '/ˈɡrædʒuəl/', pos: 'adj.', meaning: '逐渐的；渐进的', example: 'The recovery is gradual but clearly steady.', exampleZh: '恢复是逐渐的，但明显很稳定。', root: 'grad（步）+ -ual → 一步一步的', similar: 'steady 平稳的；progressive 渐进的' },
        { word: 'obvious', phonetic: '/ˈɒbviəs/', pos: 'adj.', meaning: '明显的；显而易见的', example: 'The answer is obvious once you see the pattern.', exampleZh: '一旦你看出规律，答案就显而易见了。', root: 'ob-（在前）+ vi（路）+ -ous → 挡在路上的', similar: 'apparent 明显的；clear 清楚的' },
        { word: 'significant', phonetic: '/sɪɡˈnɪfɪkənt/', pos: 'adj.', meaning: '重要的；显著的', example: 'The change is significant for the whole team.', exampleZh: '这个变化对整个团队来说很重要。', root: 'sign（标记）+ fic（做）+ -ant → 做了标记的', similar: 'important 重要的；notable 显著的' },
        { word: 'typical', phonetic: '/ˈtɪpɪkl/', pos: 'adj.', meaning: '典型的；有代表性的', example: 'This is a typical example of careful design.', exampleZh: '这是精心设计的一个典型例子。', root: 'typ（类型）+ -ical → 符合类型的', similar: 'representative 有代表性的；standard 标准的' }
      ]
    },
    {
      id: 'connectors',
      name: '连接与时间',
      words: [
        { word: 'consequently', phonetic: '/ˈkɒnsɪkwəntli/', pos: 'adv.', meaning: '因此；所以', example: 'He missed the bus and consequently arrived late.', exampleZh: '他错过了公共汽车，因此迟到了。', root: 'con-（共同）+ sequ（跟随）+ -ent + -ly → 跟着发生', similar: 'therefore 因此；as a result 结果' },
        { word: 'eventually', phonetic: '/ɪˈventʃuəli/', pos: 'adv.', meaning: '最终；终于', example: 'They eventually found a quiet place to study.', exampleZh: '他们最终找到了一个安静的学习地方。', root: 'event（发生）+ -ual + -ly → 事情发展的最后', similar: 'finally 最后；ultimately 最终' },
        { word: 'furthermore', phonetic: '/ˌfɜːðəˈmɔːr/', pos: 'adv.', meaning: '此外；而且', example: 'Furthermore, the plan is cheap and easy to follow.', exampleZh: '此外，这个计划便宜且容易执行。', root: 'further（更远）+ more（更多）→ 再往前说', similar: 'moreover 此外；besides 而且' },
        { word: 'hence', phonetic: '/hens/', pos: 'adv.', meaning: '因此；由此', example: 'The road is closed; hence we must take another route.', exampleZh: '道路封闭了，因此我们必须走另一条路线。', root: '古英语 henne（从这里）→ 由此', similar: 'therefore 因此；thus 因而' },
        { word: 'meanwhile', phonetic: '/ˈmiːnwaɪl/', pos: 'adv.', meaning: '同时；与此同时', example: 'Meanwhile, the other students prepared the classroom.', exampleZh: '与此同时，其他学生布置了教室。', root: 'mean（中间）+ while（一段时间）→ 在此期间', similar: 'at the same time 同时；simultaneously 同时' },
        { word: 'nevertheless', phonetic: '/ˌnevəðəˈles/', pos: 'adv.', meaning: '然而；尽管如此', example: 'It was difficult; nevertheless, they kept trying.', exampleZh: '这很困难；尽管如此，他们还是继续尝试。', root: 'never（不）+ the + less（少）→ 一点也不因此减少', similar: 'however 然而；nonetheless 尽管如此' },
        { word: 'therefore', phonetic: '/ˈðeəfɔːr/', pos: 'adv.', meaning: '因此；所以', example: 'The data is clear; therefore, we can trust the result.', exampleZh: '数据很清楚，因此我们可以相信这个结果。', root: 'there（那里）+ fore（为了）→ 为了那个原因', similar: 'thus 因此；consequently 所以' },
        { word: 'whereas', phonetic: '/ˌweərˈæz/', pos: 'conj.', meaning: '而；然而；尽管', example: 'Some prefer tea, whereas others drink coffee all day.', exampleZh: '有些人喜欢茶，而另一些人整天喝咖啡。', root: 'where（哪里）+ as（如同）→ 对比两处', similar: 'while 而；although 尽管' },
        { word: 'initially', phonetic: '/ɪˈnɪʃəli/', pos: 'adv.', meaning: '起初；最初', example: 'Initially, the task looked much harder than it was.', exampleZh: '起初，这项任务看起来比实际难得多。', root: 'in-（进入）+ it（走）+ -ial + -ly → 刚走进来', similar: 'at first 起初；originally 最初' },
        { word: 'subsequently', phonetic: '/ˈsʌbsɪkwəntli/', pos: 'adv.', meaning: '随后；后来', example: 'The team subsequently revised the plan and tried again.', exampleZh: '团队随后修改了计划并再次尝试。', root: 'sub-（下面）+ sequ（跟随）+ -ent + -ly → 跟在后面', similar: 'afterwards 之后；later 后来' }
      ]
    },
    {
      id: 'alphabet-a-d',
      name: '字母 A–D',
      words: [
        { word: 'accurate', phonetic: '/ˈækjərət/', pos: 'adj.', meaning: '准确的；精确的', example: 'The report gives an accurate picture of the market.', exampleZh: '这份报告准确描绘了市场情况。', root: 'ac-（向）+ cur（关心）+ -ate → 用心做到', similar: 'precise 精确的；correct 正确的' },
        { word: 'adequate', phonetic: '/ˈædɪkwət/', pos: 'adj.', meaning: '足够的；适当的', example: 'The room provides adequate space for ten people.', exampleZh: '这个房间为十个人提供了足够的空间。', root: 'ad-（向）+ equ（相等）+ -ate → 达到相等', similar: 'sufficient 足够的；enough 充足的' },
        { word: 'alternative', phonetic: '/ɔːlˈtɜːnətɪv/', pos: 'n./adj.', meaning: '替代选择；备用的', example: 'We need an alternative plan if it rains.', exampleZh: '如果下雨，我们需要一个替代方案。', root: 'alter（另一个）+ -native → 另一个可选项', similar: 'option 选择；substitute 替代品' },
        { word: 'capable', phonetic: '/ˈkeɪpəbl/', pos: 'adj.', meaning: '有能力的；能够的', example: 'She is capable of finishing the work alone.', exampleZh: '她有能力独自完成这项工作。', root: 'cap（拿）+ -able → 拿得住的', similar: 'able 能够的；competent 有能力的' },
        { word: 'crucial', phonetic: '/ˈkruːʃl/', pos: 'adj.', meaning: '关键的；至关重要的', example: 'Sleep is crucial for clear thinking and good health.', exampleZh: '睡眠对清晰思考和良好健康至关重要。', root: 'cruc（十字路口）+ -ial → 处在岔路口的', similar: 'critical 关键的；vital 至关重要的' },
        { word: 'current', phonetic: '/ˈkʌrənt/', pos: 'adj./n.', meaning: '当前的；水流', example: 'The current situation calls for a careful decision.', exampleZh: '当前的情况需要谨慎的决定。', root: 'curr（跑）+ -ent → 正在跑的', similar: 'present 当前的；flow 水流' },
        { word: 'distinct', phonetic: '/dɪˈstɪŋkt/', pos: 'adj.', meaning: '不同的；清晰的', example: 'The two ideas are distinct and should not be mixed.', exampleZh: '这两个想法不同，不应混为一谈。', root: 'dis-（分开）+ stinct（刺）→ 刺出记号分开', similar: 'different 不同的；clear 清晰的' },
        { word: 'diverse', phonetic: '/daɪˈvɜːs/', pos: 'adj.', meaning: '多样的；不同的', example: 'The city has a diverse population and rich food culture.', exampleZh: '这座城市人口多样，饮食文化丰富。', root: 'di-（分开）+ vers（转）→ 转向不同方向', similar: 'varied 多样的；various 各种各样的' },
        { word: 'domestic', phonetic: '/dəˈmestɪk/', pos: 'adj.', meaning: '国内的；家庭的', example: 'The domestic market grew faster than the foreign one.', exampleZh: '国内市场比国外市场增长得更快。', root: 'dom（家）+ -estic → 家里的', similar: 'household 家庭的；internal 国内的' },
        { word: 'dramatic', phonetic: '/drəˈmætɪk/', pos: 'adj.', meaning: '戏剧性的；显著的', example: 'There was a dramatic change in the weather overnight.', exampleZh: '一夜之间天气发生了显著变化。', root: 'drama（戏剧）+ -tic → 像戏剧一样', similar: 'striking 显著的；sudden 突然的' }
      ]
    },
    {
      id: 'alphabet-e-p',
      name: '字母 E–P',
      words: [
        { word: 'enable', phonetic: '/ɪˈneɪbl/', pos: 'v.', meaning: '使能够；使成为可能', example: 'This key will enable you to open the back door.', exampleZh: '这把钥匙能让你打开后门。', root: 'en-（使）+ able（能够）→ 使有能力', similar: 'allow 允许；empower 使能够' },
        { word: 'enhance', phonetic: '/ɪnˈhɑːns/', pos: 'v.', meaning: '提高；增强', example: 'The software can enhance the quality of old photos.', exampleZh: '这款软件可以提高旧照片的质量。', root: 'en-（使）+ hance（高）→ 使变高', similar: 'improve 改善；boost 提升' },
        { word: 'ensure', phonetic: '/ɪnˈʃʊər/', pos: 'v.', meaning: '确保；保证', example: 'Please ensure that the door is locked at night.', exampleZh: '请确保晚上门是锁好的。', root: 'en-（使）+ sure（确定）→ 使确定', similar: 'guarantee 保证；secure 确保' },
        { word: 'expand', phonetic: '/ɪkˈspænd/', pos: 'v.', meaning: '扩展；扩大', example: 'The company plans to expand into new markets.', exampleZh: '公司计划扩展到新的市场。', root: 'ex-（向外）+ pand（展开）→ 向外展开', similar: 'extend 延伸；enlarge 扩大' },
        { word: 'external', phonetic: '/ɪkˈstɜːnl/', pos: 'adj.', meaning: '外部的；外来的', example: 'External pressure can change the shape of the metal.', exampleZh: '外部压力会改变金属的形状。', root: 'extern（外面）+ -al → 外面的', similar: 'outer 外部的；outside 外面的' },
        { word: 'illustrate', phonetic: '/ˈɪləstreɪt/', pos: 'v.', meaning: '说明；给…加插图', example: 'The chart can illustrate how the two trends differ.', exampleZh: '这张图表可以说明两种趋势有何不同。', root: 'il-（使）+ lustr（光）+ -ate → 照亮说明', similar: 'explain 解释；demonstrate 说明' },
        { word: 'imply', phonetic: '/ɪmˈplaɪ/', pos: 'v.', meaning: '暗示；意味着', example: 'His words imply that he is not ready to decide.', exampleZh: '他的话暗示他还没准备好做决定。', root: 'im-（进入）+ ply（折叠）→ 折在里面', similar: 'suggest 暗示；indicate 表明' },
        { word: 'indicate', phonetic: '/ˈɪndɪkeɪt/', pos: 'v.', meaning: '表明；指出', example: 'The results indicate a strong link between the two.', exampleZh: '结果表明两者之间有很强的联系。', root: 'in-（向）+ dic（说）+ -ate → 说出指向', similar: 'show 显示；signal 示意' },
        { word: 'inevitable', phonetic: '/ɪnˈevɪtəbl/', pos: 'adj.', meaning: '不可避免的；必然的', example: 'Change is inevitable, so we should plan for it.', exampleZh: '变化不可避免，所以我们应该为它做计划。', root: 'in-（不）+ evit（避免）+ -able → 不能避免的', similar: 'unavoidable 不可避免的；certain 必然的' },
        { word: 'intense', phonetic: '/ɪnˈtens/', pos: 'adj.', meaning: '强烈的；紧张的', example: 'The intense heat made it hard to work outside.', exampleZh: '强烈的炎热使户外工作变得困难。', root: 'in-（向内）+ tens（拉紧）+ -e → 拉得很紧', similar: 'strong 强烈的；extreme 极端的' }
      ]
    }
  ],
  passages: [
    {
      id: 'sky-red',
      title: 'Why the Sky Turns Red at Sunset',
      subtitle: 'A short science story about light and air',
      level: '四级 · 科普',
      topic: '科学 / 自然',
      keyWords: ['phenomenon', 'evidence', 'variable', 'interpret', 'precise', 'component', 'intense', 'sufficient'],
      paragraphs: [
        { en: 'On a clear evening, the sky may turn orange, pink, or deep red. This familiar phenomenon has a simple cause: sunlight must pass through more air before it reaches your eyes. The change is easy to observe, but the evidence behind it is not obvious at first.', zh: '在晴朗的傍晚，天空可能变成橙色、粉色或深红色。这个熟悉的现象有一个简单的原因：阳光在到达你的眼睛之前，必须穿过更多的空气。变化很容易观察，但背后的证据起初并不明显。' },
        { en: 'Sunlight contains many colors. When it enters the atmosphere, tiny particles scatter the shorter blue waves in every direction. The longer red waves survive the journey and reach us directly. As the sun drops lower, the path grows longer, so the effect becomes more intense.', zh: '阳光包含许多颜色。当它进入大气层时，微小的颗粒会把较短的蓝色波向四面八方散射。较长的红色波则能走完全程，直接到达我们这里。太阳越低，光路越长，因此效果变得更强烈。' },
        { en: 'Scientists can model this process with a few variables. Dust, water vapor, and smoke all modify the result. A precise forecast of the evening color is therefore difficult, even though the general mechanism is well understood.', zh: '科学家可以用几个变量来模拟这个过程。尘埃、水蒸气和烟雾都会改变结果。因此，尽管总体机制已被充分理解，精确预报傍晚的颜色仍然很难。' },
        { en: 'The next time you see a red sunset, you are watching a small experiment in the sky. It reveals how light, air, and distance work together. No special equipment is needed: your own eyes are sufficient to appreciate the phenomenon.', zh: '下次你看到红色晚霞时，你正在观看天空中的一个小实验。它揭示了光、空气和距离如何共同作用。不需要特殊设备：你自己的眼睛就足以欣赏这个现象。' }
      ]
    },
    {
      id: 'library',
      title: 'The Library That Never Closes',
      subtitle: 'A small story about a quiet promise',
      level: '四级 · 小故事',
      topic: '故事 / 成长',
      keyWords: ['community', 'establish', 'maintain', 'appreciate', 'encourage', 'eventually', 'attitude', 'influence'],
      paragraphs: [
        { en: 'When Maya was a child, the town library closed at six. Many workers could not visit it after their shifts. Maya believed that a community should have a place where everyone could read, so she started to write letters to the local council.', zh: '玛雅小时候，镇上的图书馆六点就关门。许多工人下班后无法去那里。玛雅认为，一个社区应该有一个所有人都能阅读的地方，于是她开始给地方议会写信。' },
        { en: 'At first, few people responded. Maya did not give up. She collected evidence: how many residents supported the idea, how often the library was full, and how much a longer schedule might cost. Her careful attitude gradually influenced the discussion.', zh: '起初，很少有人回应。玛雅没有放弃。她收集证据：有多少居民支持这个想法，图书馆有多经常满座，以及延长开放时间可能花多少钱。她认真的态度逐渐影响了讨论。' },
        { en: 'A retired teacher helped her establish a small volunteer group. They took turns to keep the doors open until nine. The staff were surprised by the number of visitors. Students, parents, and older people began to appear every evening.', zh: '一位退休教师帮助她建立了一个小型志愿者团体。他们轮流把门开到晚上九点。工作人员对来访人数感到惊讶。学生、家长和老人开始每天晚上出现。' },
        { en: 'Two years later, the council approved a new budget. The library now stays open late five days a week. Maya eventually became a librarian herself. She often tells children that a quiet promise, maintained for a long time, can change a whole community.', zh: '两年后，议会批准了新预算。图书馆现在每周有五天开放到很晚。玛雅最终自己也成了一名图书管理员。她经常告诉孩子们，一个被长期坚守的安静承诺，可以改变整个社区。' }
      ]
    },
    {
      id: 'bees-home',
      title: 'How Bees Choose a New Home',
      subtitle: 'A tiny decision made by a swarm',
      level: '四级 · 科普',
      topic: '自然 / 生物',
      keyWords: ['adapt', 'evaluate', 'demonstrate', 'mechanism', 'resource', 'survive', 'indicate', 'conduct'],
      paragraphs: [
        { en: 'When a honeybee colony becomes too large, part of the group leaves to find a new home. The swarm may rest on a branch while scouts search for candidates. This process is a remarkable example of collective decision making.', zh: '当蜜蜂群体变得太大时，一部分蜜蜂会离开去寻找新家。蜂群可能停在树枝上，而侦察蜂则去寻找候选地点。这个过程是集体决策的一个非凡例子。' },
        { en: 'Each scout evaluates a possible site. She measures its size, checks how well it can be defended, and notes the distance from flowers. A good site must provide enough resources for the colony to survive the winter.', zh: '每只侦察蜂评估一个可能的地点。她测量其大小，检查其防御能力，并记录与花丛的距离。一个好的地点必须提供足够的资源，让蜂群度过冬天。' },
        { en: 'The scouts then return and perform a dance. The dance indicates the direction and quality of the site. Other bees watch, fly out to check, and join the dance if they agree. Over time, support for the best site grows.', zh: '然后侦察蜂返回并跳一支舞。舞蹈表明地点的方向和质量。其他蜜蜂观看，飞出去核实，如果同意就加入舞蹈。随着时间推移，对最佳地点的支持不断增加。' },
        { en: 'This mechanism allows a small insect to adapt to a changing environment without a leader. Scientists study the bees to understand how groups make reliable choices. The answer may help us design better networks and teams.', zh: '这种机制使一种小昆虫能够在没有领导者的情况下适应变化的环境。科学家研究蜜蜂，以理解群体如何做出可靠的选择。答案可能有助于我们设计更好的网络和团队。' }
      ]
    },
    {
      id: 'kitchen-yeast',
      title: 'A Quiet Experiment in the Kitchen',
      subtitle: 'What makes bread rise?',
      level: '四级 · 生活科普',
      topic: '生活 / 科学',
      keyWords: ['hypothesis', 'generate', 'transform', 'sufficient', 'evidence', 'analyze', 'precise', 'variable'],
      paragraphs: [
        { en: 'Baking bread looks simple, but it is really a small science experiment. Flour, water, salt, and yeast are mixed into a soft dough. The yeast consumes sugar and releases gas. Tiny bubbles form inside the dough and make it expand.', zh: '烤面包看起来简单，但它实际上是一个小型科学实验。面粉、水、盐和酵母被混合成柔软的面团。酵母消耗糖并释放气体。微小的气泡在面团内形成，使它膨胀。' },
        { en: 'A baker can test a hypothesis by changing one variable at a time. For example, warm water may generate more gas than cold water. The result should be compared with a control loaf that receives the same treatment except for temperature.', zh: '面包师可以通过一次改变一个变量来检验假设。例如，温水可能比冷水产生更多气体。结果应与对照面包进行比较，对照面包除了温度外接受相同的处理。' },
        { en: 'The evidence is easy to collect: measure the height, record the time, and analyze the texture. A sufficient rise produces a light loaf; too much heat, however, may kill the yeast and stop the process. Precise notes make the next attempt more reliable.', zh: '证据很容易收集：测量高度、记录时间并分析质地。充分的发酵会产生轻盈的面包；然而，过热可能会杀死酵母并停止过程。精确的记录使下一次尝试更可靠。' },
        { en: 'This kitchen experiment transforms simple materials into something warm and useful. It also demonstrates a basic rule of science: a clear question, a careful test, and honest evidence are often enough to reveal how the world works.', zh: '这个厨房实验把简单的材料变成温暖而有用的东西。它也展示了科学的一条基本规则：一个清晰的问题、一次仔细的测试和诚实的证据，往往就足以揭示世界如何运作。' }
      ]
    },
    {
      id: 'city-forest',
      title: 'The City That Planted a Forest',
      subtitle: 'How one neighborhood cooled its streets',
      level: '四级 · 环保',
      topic: '环境 / 城市',
      keyWords: ['sustainable', 'environment', 'conserve', 'community', 'benefit', 'influence', 'assess', 'establish', 'demand'],
      paragraphs: [
        { en: 'A crowded city district suffered from extreme summer heat. The streets had few trees, and the old buildings consumed a great deal of energy for cooling. Residents demanded a practical solution, not just a temporary fix.', zh: '一个拥挤的城市区域饱受夏季极端高温之苦。街道上几乎没有树，老建筑消耗大量能源用于降温。居民要求一个实际的解决方案，而不仅仅是临时的修补。' },
        { en: 'The local government established a sustainable plan: plant a small forest on unused land and add trees along the main roads. Experts assessed the soil and chose native species that could survive with little water.', zh: '地方政府制定了一项可持续计划：在闲置土地上种植一片小森林，并沿主要道路增加树木。专家评估了土壤，并选择了能在少水条件下存活的本地树种。' },
        { en: 'The benefits appeared faster than expected. Shade reduced street temperatures, and the trees absorbed dust and noise. Small shops attracted more visitors, while children used the new green space after school. The whole community began to appreciate the change.', zh: '好处出现得比预期更快。树荫降低了街道温度，树木吸收了灰尘和噪音。小商店吸引了更多顾客，孩子们放学后使用新的绿地。整个社区开始欣赏这一变化。' },
        { en: 'The project did not solve every problem, but it demonstrated that a city can conserve resources and improve daily life at the same time. Other districts are now studying the plan. A simple idea, carried out with care, can influence a much larger environment.', zh: '这个项目并没有解决所有问题，但它表明，城市可以同时节约资源并改善日常生活。其他地区现在正在研究这个计划。一个简单的想法，只要认真执行，就能影响更大的环境。' }
      ]
    }
  ]
};
