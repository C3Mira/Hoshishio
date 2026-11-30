/* pages/guide.js —— 首次使用指南：引导区 + 6 步上手卡片 + 小提示 */
(function () {
  window.Pages = window.Pages || {};

  function stepHtml(num, title, body, icon, label, href) {
    return '<li class="card gd-step">' +
      '<span class="gd-num">' + num + '</span>' +
      '<div class="gd-step-body">' +
        '<h3>' + title + '</h3>' +
        '<p>' + body + '</p>' +
        '<a class="hs-btn hs-btn-md hs-btn-soft gd-entry" href="' + href + '">' + MLS.ui.icon(icon) + label + '</a>' +
      '</div>' +
    '</li>';
  }

  window.Pages.guide = function () {
    return '<div class="gd-page">' +
      '<div class="page-head">' +
        '<div><h1>使用指南</h1><div class="sub">两分钟了解星汐学园怎么用，之后随时可以从「我的」回来。</div></div>' +
        '<a class="hs-btn hs-btn-md hs-btn-secondary" href="#/">' + MLS.ui.icon('arrow-left') + '回首页</a>' +
      '</div>' +

      '<section class="card gd-hero">' +
        '<div class="gd-hero-art"><img src="img/shio-star.webp" alt="汐·星愿魔法少女立绘（挥手）" loading="lazy"></div>' +
        '<div class="gd-hero-body">' +
          '<span class="tag gold">开始之前</span>' +
          '<h2>先选一种学习方式</h2>' +
          '<p>可以直接学内置课程，也可以上传自己的 PDF / Word / PPT / Markdown，让汐整理成按节讲解的知识点。</p>' +
          '<div class="gd-hero-actions">' +
            '<a class="hs-btn hs-btn-lg hs-btn-primary" href="#/shelf">去我的课程' + MLS.ui.icon('arrow-right') + '</a>' +
            '<a class="hs-btn hs-btn-lg hs-btn-secondary" href="#/upload">上传课件</a>' +
            '<a class="hs-btn hs-btn-lg hs-btn-ghost" href="#/settings?focus=ai">先配置模型</a>' +
          '</div>' +
        '</div>' +
      '</section>' +

      '<ol class="gd-steps">' +
        stepHtml('1', '准备课程', '内置课程可以直接开始；自己的课件上传后会自动扫描、抽取知识点。课程表可在「课表」里导入 ICS/CSV，或手动排课。', 'book-open', '去我的课程', '#/shelf') +
        stepHtml('2', '按节学习', '进入课程后点某一节，左侧目录可折叠。正文里的「这步没看懂」会带着当前上下文问汐；公式右下角可以放大。', 'book', '去课程学习', '#/shelf') +
        stepHtml('3', '练习与复习', '每节都可以生成练习；错题会自动进入错题本，连续答对 3 次后斩杀。首页的 10 分钟复习流会按遗忘曲线安排。', 'target', '去错题复习', '#/wrongs') +
        stepHtml('4', '模拟考', '可以按课程组卷，也可以让 AI 按难度和提示词出卷；交卷后自动判分并生成四段式解析。', 'exam', '去模拟考', '#/exam') +
        stepHtml('5', '英语专项', '在英语课程里切换中英对照、拆长难句、听发音、加入生词本；单词卡支持键盘 Space 和手机左右滑动。', 'sparkles', '去英语课程', '#/shelf') +
        stepHtml('6', '备份与设置', '设置里可以换主题、字体、开关看板娘/电台/问汐悬浮球；支持导出全量备份、选择恢复和 WebDAV 网盘。', 'settings', '去设置', '#/settings') +
      '</ol>' +

      '<section class="card gd-tips">' +
        '<h2>几个小提示</h2>' +
        '<ul>' +
          '<li>顶部只有一个小圆点表示引擎状态：绿色=可用，金色=未配置/离线；点它进设置。</li>' +
          '<li>课程包 <code>.study</code> 适合分享给同学，默认不带你的练习记录和 API Key。</li>' +
          '<li>右上角问汐悬浮球可以随时问；学习页底部有「目录 / 这步没看懂 / 下一节」。</li>' +
        '</ul>' +
        '<div class="gd-tips-actions">' +
          '<a class="hs-btn hs-btn-md hs-btn-primary" href="#/shelf">开始学习</a>' +
          '<a class="hs-btn hs-btn-md hs-btn-secondary" href="#/settings">打开设置</a>' +
        '</div>' +
      '</section>' +
    '</div>';
  };
})();
