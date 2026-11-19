/* AI 学习站：教材阅读 + 刷题 + 本地进度 */
(function () {
  'use strict';

  var $ = function (sel, root) { return (root || document).querySelector(sel); };

  var LS_READ = 'ai-study.read.v1';
  var LS_QUIZ = 'ai-study.quiz.v1';
  var LS_LAST = 'ai-study.last.v1';

  var store = {
    get: function (key, fallback) {
      try {
        var raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : fallback;
      } catch (e) { return fallback; }
    },
    set: function (key, value) {
      try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* 忽略隐私模式报错 */ }
    }
  };

  var readMap = store.get(LS_READ, {});
  var quizMap = store.get(LS_QUIZ, {});

  /* ---------- 课程数据 ---------- */
  var chapters = [];
  (window.COURSE || []).forEach(function (mod) {
    mod.chapters.forEach(function (ch) {
      chapters.push({
        id: ch.id, title: ch.title, file: ch.file, star: ch.star,
        minutes: ch.minutes, summary: ch.summary,
        moduleId: mod.id, moduleName: mod.name
      });
    });
  });
  var byFile = {};
  chapters.forEach(function (c) { byFile[c.file] = c; });

  var openModules = {};
  var mdCache = {};
  var state = { tab: 'read', current: null };

  /* ---------- 工具 ---------- */
  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function stars(n) {
    n = Math.max(0, Math.min(5, n || 0));
    return new Array(n + 1).join('★') + new Array(6 - n).join('☆');
  }

  function resolvePath(baseFile, rel) {
    if (/^(https?:)?\/\//.test(rel)) return rel;
    var baseParts = baseFile.split('/');
    baseParts.pop();
    var parts = rel.split('/');
    parts.forEach(function (p) {
      if (p === '..') baseParts.pop();
      else if (p !== '.' && p !== '') baseParts.push(p);
    });
    return baseParts.join('/');
  }

  function chapterIndex(file) {
    for (var i = 0; i < chapters.length; i++) if (chapters[i].file === file) return i;
    return -1;
  }

  /* ---------- 侧栏 ---------- */
  function renderTree() {
    var html = '';
    (window.COURSE || []).forEach(function (mod) {
      var open = openModules[mod.id];
      html += '<div class="module ' + (open ? 'open' : '') + '" data-mod="' + mod.id + '">';
      html += '<button class="module-head" data-toggle="' + mod.id + '">' +
        '<span class="caret">▶</span><span class="num">' + mod.id + '</span><span>' + escapeHtml(mod.name) + '</span></button>';
      html += '<div class="chapters">';
      mod.chapters.forEach(function (ch) {
        var done = !!readMap[ch.file];
        var active = state.tab === 'read' && state.current === ch.file;
        html += '<button class="chapter ' + (done ? 'done ' : '') + (active ? 'active' : '') + '" data-file="' + escapeHtml(ch.file) + '">' +
          '<span class="dot"></span><span class="t">' + escapeHtml(ch.title) + '</span></button>';
      });
      html += '</div></div>';
    });
    $('#tree').innerHTML = html;
  }

  function updateMeter() {
    var total = chapters.length;
    var done = chapters.filter(function (c) { return readMap[c.file]; }).length;
    var pct = total ? Math.round((done / total) * 100) : 0;
    $('#readPct').textContent = pct + '%';
    $('#readBar').style.width = pct + '%';
    $('#readCount').textContent = done + ' / ' + total + ' 章';

    var wrong = window.QUESTION_BANK ? window.QUESTION_BANK.filter(function (q) {
      var rec = quizMap[q.id];
      return rec && rec.status !== 'right';
    }).length : 0;
    $('#quizStat').textContent = '错题 ' + wrong;
  }

  /* ---------- Markdown 渲染 ---------- */
  var KEYWORDS = {};
  ('const let var function return if else for while class new await async import export from default type interface extends implements ' +
    'public private protected readonly as of in try catch finally throw switch case break continue typeof instanceof null undefined true false ' +
    'this def elif None True False lambda with yield pass raise and or not print echo cd npm pnpm npx')
    .split(/\s+/).forEach(function (w) { if (w) KEYWORDS[w] = true; });

  var HL_LANGS = { ts: 1, tsx: 1, js: 1, jsx: 1, json: 1, py: 1, python: 1, bash: 1, sh: 1, shell: 1, sql: 1, go: 1, java: 1, vue: 1, html: 1, css: 1, yml: 1, yaml: 1, bat: 1 };

  function highlight(code) {
    var re = /(\/\/[^\n]*|#[^\n]*|"[^"\n]*"|'[^'\n]*'|`[^`\n]*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][\w$]*\b)/g;
    var out = '', last = 0, m;
    while ((m = re.exec(code)) !== null) {
      out += escapeHtml(code.slice(last, m.index));
      var t = m[0], cls = '';
      if (/^(\/\/|#)/.test(t)) cls = 'c';
      else if (/^["'`]/.test(t)) cls = 's';
      else if (/^\d/.test(t)) cls = 'n';
      else if (KEYWORDS[t]) cls = 'k';
      out += cls ? '<span class="tk-' + cls + '">' + escapeHtml(t) + '</span>' : escapeHtml(t);
      last = m.index + t.length;
    }
    out += escapeHtml(code.slice(last));
    return out;
  }

  function inline(text) {
    var codes = [];
    var s = escapeHtml(text).replace(/`([^`]+)`/g, function (m, code) {
      codes.push('<code>' + code + '</code>');
      return '\u0000' + (codes.length - 1) + '\u0000';
    });
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    s = s.replace(/\u0000(\d+)\u0000/g, function (m, i) { return codes[Number(i)]; });
    return s;
  }

  function splitRow(line) {
    var s = line.trim();
    if (s.charAt(0) === '|') s = s.slice(1);
    if (s.charAt(s.length - 1) === '|') s = s.slice(0, -1);
    return s.split('|').map(function (c) { return c.trim(); });
  }

  function isBlockStart(line) {
    var t = line.trim();
    return !t ||
      /^```/.test(t) ||
      /^#{1,6}\s/.test(t) ||
      /^<details/.test(t) ||
      /^>\s?/.test(line) ||
      /^([-*+]|\d+\.)\s+/.test(t) ||
      /^(-{3,}|\*{3,})$/.test(t) ||
      /^\|/.test(t);
  }

  function renderList(lines) {
    var items = [];
    lines.forEach(function (l) {
      var m = l.match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
      if (m) items.push({ indent: m[1].length, ordered: /\d/.test(m[2]), text: m[3] });
      else if (items.length) items[items.length - 1].text += ' ' + l.trim();
    });

    var html = '', i = 0;
    while (i < items.length) {
      var base = items[i].indent;
      var tag = items[i].ordered ? 'ol' : 'ul';
      html += '<' + tag + '>';
      while (i < items.length && items[i].indent <= base) {
        var it = items[i];
        var sub = '';
        i++;
        if (i < items.length && items[i].indent > base) {
          var stag = items[i].ordered ? 'ol' : 'ul';
          sub = '<' + stag + '>';
          while (i < items.length && items[i].indent > base) {
            sub += '<li>' + inline(items[i].text) + '</li>';
            i++;
          }
          sub += '</' + stag + '>';
        }
        html += '<li>' + inline(it.text) + sub + '</li>';
      }
      html += '</' + tag + '>';
    }
    return html;
  }

  function renderBlocks(lines) {
    var out = '', i = 0;
    while (i < lines.length) {
      var raw = lines[i];
      var t = raw.trim();

      if (!t) { i++; continue; }

      var fence = t.match(/^```(\w*)/);
      if (fence) {
        var lang = fence[1] || '';
        i++;
        var buf = [];
        while (i < lines.length && !/^```/.test(lines[i].trim())) buf.push(lines[i++]);
        i++;
        var code = buf.join('\n');
        out += '<pre class="code" data-lang="' + escapeHtml(lang) + '"><code>' +
          (HL_LANGS[lang] ? highlight(code) : escapeHtml(code)) + '</code></pre>';
        continue;
      }

      if (/^<details/.test(t)) {
        i++;
        var summary = '看答案', inner = [];
        while (i < lines.length && !/^<\/details>/.test(lines[i].trim())) {
          var sm = lines[i].trim().match(/^<summary>(.*?)<\/summary>$/);
          if (sm) summary = sm[1];
          else inner.push(lines[i]);
          i++;
        }
        i++;
        out += '<details class="qa"><summary>' + escapeHtml(summary) + '</summary>' +
          '<div class="qa-body">' + renderBlocks(inner) + '</div></details>';
        continue;
      }

      var h = t.match(/^(#{1,6})\s+(.*)$/);
      if (h) {
        var lv = h[1].length;
        out += '<h' + lv + '>' + inline(h[2]) + '</h' + lv + '>';
        i++;
        continue;
      }

      if (/^(-{3,}|\*{3,})$/.test(t)) { out += '<hr>'; i++; continue; }

      if (/^>\s?/.test(raw)) {
        var quote = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) quote.push(lines[i++].replace(/^>\s?/, ''));
        out += '<blockquote>' + renderBlocks(quote) + '</blockquote>';
        continue;
      }

      if (/^\|/.test(t) && i + 1 < lines.length && /^\|[\s:|-]+\|?$/.test(lines[i + 1].trim())) {
        var head = splitRow(lines[i]);
        var align = splitRow(lines[i + 1]).map(function (c) {
          if (/^:.*:$/.test(c)) return 'center';
          if (/:$/.test(c)) return 'right';
          return '';
        });
        i += 2;
        var rows = [];
        while (i < lines.length && /^\|/.test(lines[i].trim())) rows.push(splitRow(lines[i++]));
        out += '<div class="table-wrap"><table><thead><tr>' +
          head.map(function (c, k) { return '<th' + (align[k] ? ' style="text-align:' + align[k] + '"' : '') + '>' + inline(c) + '</th>'; }).join('') +
          '</tr></thead><tbody>' +
          rows.map(function (r) {
            return '<tr>' + r.map(function (c, k) {
              return '<td' + (align[k] ? ' style="text-align:' + align[k] + '"' : '') + '>' + inline(c) + '</td>';
            }).join('') + '</tr>';
          }).join('') + '</tbody></table></div>';
        continue;
      }

      if (/^([-*+]|\d+\.)\s+/.test(t)) {
        var listLines = [];
        while (i < lines.length) {
          var l = lines[i];
          if (!l.trim()) {
            var nxt = lines[i + 1] || '';
            if (/^([-*+]|\d+\.)\s+/.test(nxt.trim()) || /^\s{2,}\S/.test(nxt)) { listLines.push(''); i++; continue; }
            break;
          }
          if (/^([-*+]|\d+\.)\s+/.test(l.trim()) || /^\s{2,}\S/.test(l)) { listLines.push(l); i++; continue; }
          break;
        }
        out += renderList(listLines);
        continue;
      }

      var para = [];
      while (i < lines.length && !isBlockStart(lines[i])) para.push(lines[i++]);
      if (para.length) out += '<p>' + inline(para.join(' ').trim()) + '</p>';
      else i++;
    }
    return out;
  }

  function mdToHtml(src) {
    return renderBlocks(String(src).replace(/\r\n?/g, '\n').split('\n'));
  }

  /* ---------- 阅读器 ---------- */
  function renderTopActions(ch) {
    var idx = chapterIndex(ch.file);
    var done = !!readMap[ch.file];
    var prev = chapters[idx - 1], next = chapters[idx + 1];
    $('#topActions').innerHTML =
      '<button class="btn" data-nav="' + (prev ? escapeHtml(prev.file) : '') + '"' + (prev ? '' : ' disabled') + '>上一章</button>' +
      '<button class="btn" data-nav="' + (next ? escapeHtml(next.file) : '') + '"' + (next ? '' : ' disabled') + '>下一章</button>' +
      '<button class="btn primary ' + (done ? 'done' : '') + '" data-done="1">' + (done ? '已学完' : '标记已学完') + '</button>';

    Array.prototype.forEach.call($('#topActions').querySelectorAll('[data-nav]'), function (btn) {
      btn.addEventListener('click', function () {
        var f = btn.getAttribute('data-nav');
        if (f) openChapter(f);
      });
    });
    var doneBtn = $('#topActions').querySelector('[data-done]');
    doneBtn.addEventListener('click', function () {
      if (readMap[ch.file]) delete readMap[ch.file];
      else readMap[ch.file] = Date.now();
      store.set(LS_READ, readMap);
      renderTopActions(ch);
      renderTree();
      updateMeter();
    });
  }

  function setTab(tab) {
    state.tab = tab;
    Array.prototype.forEach.call($('#tabs').querySelectorAll('button'), function (b) {
      b.classList.toggle('on', b.getAttribute('data-tab') === tab);
    });
    renderTree();
    if (tab === 'read') {
      if (state.current) openChapter(state.current, true);
      else if (chapters.length) openChapter(chapters[0].file);
    } else if (tab === 'quiz') {
      $('#crumbs').textContent = '练习';
      $('#topActions').innerHTML = '';
      if (qs.pool.length) renderQuestion();
      else renderQuizSetup();
    } else {
      $('#crumbs').textContent = '错题本';
      $('#topActions').innerHTML = '';
      renderWrongBook();
    }
  }

  function openChapter(file, silent) {
    var ch = byFile[file];
    if (!ch) return;
    state.current = file;
    store.set(LS_LAST, file);
    openModules[ch.moduleId] = true;
    if (state.tab !== 'read') {
      state.tab = 'read';
      Array.prototype.forEach.call($('#tabs').querySelectorAll('button'), function (b) {
        b.classList.toggle('on', b.getAttribute('data-tab') === 'read');
      });
    }
    renderTree();
    $('#crumbs').textContent = ch.moduleName + ' / ' + ch.title;
    renderTopActions(ch);

    if (location.protocol === 'file:') {
      $('#stage').innerHTML = fileProtocolNotice(ch.file);
      $('#stage').scrollTop = 0;
      return;
    }

    if (mdCache[file]) {
      $('#stage').innerHTML = '<article class="doc">' + mdCache[file] + '</article>';
      $('#stage').scrollTop = 0;
      bindDocLinks(ch.file);
      return;
    }

    $('#stage').innerHTML = '<div class="loading">加载中…</div>';
    fetch('../' + encodeURI(file))
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.text();
      })
      .then(function (md) {
        var html = mdToHtml(md);
        mdCache[file] = html;
        $('#stage').innerHTML = '<article class="doc">' + html + '</article>';
        $('#stage').scrollTop = 0;
        bindDocLinks(ch.file);
      })
      .catch(function (err) {
        $('#stage').innerHTML = fileProtocolNotice(ch.file, err && err.message);
      });
  }

  function bindDocLinks(baseFile) {
    var doc = $('#stage').querySelector('.doc');
    if (!doc) return;
    Array.prototype.forEach.call(doc.querySelectorAll('a'), function (a) {
      var href = a.getAttribute('href') || '';
      if (!/\.md(#.*)?$/.test(href) || /^https?:/.test(href)) return;
      a.addEventListener('click', function (e) {
        e.preventDefault();
        var target = resolvePath(baseFile, href.split('#')[0]);
        if (byFile[target]) openChapter(target);
        else window.open(a.href, '_blank');
      });
    });
  }

  function fileProtocolNotice(file, detail) {
    return '<div class="notice"><b>需要用本地服务打开学习站。</b><br>' +
      '浏览器禁止 <code>file://</code> 读取本地 md 文件（' + escapeHtml(detail || 'fetch 失败') + '）。<br><br>' +
      '回到项目根目录，双击 <code>启动学习站.cmd</code>，或在根目录执行：<br>' +
      '<code>python -m http.server 8765</code><br>' +
      '然后访问 <code>http://localhost:8765/web/index.html</code>。<br><br>' +
      'Chapter: <code>' + escapeHtml(file) + '</code></div>';
  }

  /* ---------- 刷题 ---------- */
  var qs = { pool: [], idx: 0, results: {}, mode: 'quiz' };

  var TYPE_LABEL = { single: '单选', multi: '多选', open: '开放式' };

  function moduleName(id) {
    for (var i = 0; i < (window.COURSE || []).length; i++) {
      if (window.COURSE[i].id === id) return window.COURSE[i].name;
    }
    return id;
  }

  function recordAnswer(q, status) {
    var prev = quizMap[q.id] || {};
    quizMap[q.id] = {
      status: status,
      tries: (prev.tries || 0) + 1,
      wrong: (prev.wrong || 0) + (status === 'right' ? 0 : 1),
      ts: Date.now()
    };
    store.set(LS_QUIZ, quizMap);
    updateMeter();
  }

  function bankStats() {
    var bank = window.QUESTION_BANK || [];
    var answered = 0, right = 0, wrong = 0;
    bank.forEach(function (q) {
      var rec = quizMap[q.id];
      if (!rec) return;
      answered++;
      if (rec.status === 'right') right++;
      else wrong++;
    });
    return { total: bank.length, answered: answered, right: right, wrong: wrong };
  }

  function renderQuizSetup() {
    var bank = window.QUESTION_BANK || [];
    var s = bankStats();
    var opts = (window.COURSE || []).map(function (m) {
      return '<option value="' + m.id + '">' + m.id + ' ' + escapeHtml(m.name) + '</option>';
    }).join('');

    $('#stage').innerHTML =
      '<div class="quiz">' +
      '<h2>刷题</h2>' +
      '<p class="lead">选择题会即时判分；开放式题给出答题要点，自己判断「会不会」。答错或没把握的题会进错题本。</p>' +
      '<div class="stat-row">' +
      '<div class="stat"><b>' + s.total + '</b><span>题库总数</span></div>' +
      '<div class="stat"><b>' + s.answered + '</b><span>已作答</span></div>' +
      '<div class="stat"><b>' + (s.answered ? Math.round((s.right / s.answered) * 100) : 0) + '%</b><span>正确率</span></div>' +
      '<div class="stat"><b>' + s.wrong + '</b><span>待巩固</span></div>' +
      '</div>' +
      '<div class="filters">' +
      '<label>模块<select id="fModule"><option value="all">全部模块</option>' + opts + '</select></label>' +
      '<label>题型<select id="fType"><option value="all">全部题型</option><option value="single">单选</option><option value="multi">多选</option><option value="open">开放式</option></select></label>' +
      '<label>数量<select id="fCount"><option value="10">10 题</option><option value="20" selected>20 题</option><option value="all">全部</option></select></label>' +
      '</div>' +
      '<button class="btn primary" id="startQuiz">开始练习</button>' +
      '</div>';

    $('#startQuiz').addEventListener('click', function () {
      var mod = $('#fModule').value;
      var type = $('#fType').value;
      var count = $('#fCount').value;
      var pool = bank.filter(function (q) {
        if (mod !== 'all' && q.module !== mod) return false;
        if (type !== 'all' && q.type !== type) return false;
        return true;
      });
      pool = pool.slice();
      for (var i = pool.length - 1; i > 0; i--) {
        var j = Math.floor(Math.random() * (i + 1));
        var tmp = pool[i]; pool[i] = pool[j]; pool[j] = tmp;
      }
      if (count !== 'all') pool = pool.slice(0, Number(count));
      if (!pool.length) {
        $('#stage').querySelector('.lead').textContent = '这个筛选条件下没有题目，换个条件试试。';
        return;
      }
      qs.pool = pool;
      qs.idx = 0;
      qs.results = {};
      qs.mode = 'quiz';
      renderQuestion();
    });
  }

  function renderWrongBook() {
    var bank = (window.QUESTION_BANK || []).filter(function (q) {
      var rec = quizMap[q.id];
      return rec && rec.status !== 'right';
    });
    if (!bank.length) {
      $('#stage').innerHTML = '<div class="empty"><b>错题本是空的</b>要么还没开始练，要么全都答对了。去练习页随机做一轮吧。<br><br>' +
        '<button class="btn primary" id="goQuiz">去练习</button></div>';
      $('#goQuiz').addEventListener('click', function () { setTab('quiz'); });
      return;
    }
    qs.pool = bank;
    qs.idx = 0;
    qs.results = {};
    qs.mode = 'wrong';
    renderQuestion();
  }

  function renderQuestion() {
    var q = qs.pool[qs.idx];
    if (!q) { renderQuizSetup(); return; }
    var res = qs.results[q.id];
    var locked = !!res;
    var isOpen = q.type === 'open';
    var letters = ['A', 'B', 'C', 'D', 'E', 'F'];
    var total = qs.pool.length;

    var html = '<div class="quiz">';
    html += '<div class="quiz-bar">' +
      '<div class="quiz-pos">' + (qs.idx + 1) + ' / ' + total + '</div>' +
      '<div class="quiz-prog"><i style="width:' + Math.round((qs.idx / total) * 100) + '%"></i></div>' +
      '<button class="btn" id="quitQuiz">结束</button></div>';

    html += '<div class="qcard">';
    html += '<div class="qmeta">' +
      '<span class="badge">' + escapeHtml(moduleName(q.module)) + '</span>' +
      '<span class="badge plain">' + TYPE_LABEL[q.type] + '</span>' +
      (isOpen ? '<span class="badge open">口述</span>' : '') +
      '<span class="meta-stars">' + stars(q.level) + '</span>' +
      '<span class="meta-id">' + escapeHtml(q.id) + '</span></div>';
    html += '<h3 class="qtext">' + escapeHtml(q.q) + '</h3>';

    if (!isOpen) {
      html += '<div class="options" id="options">';
      (q.options || []).forEach(function (opt, k) {
        var cls = 'opt';
        if (locked) {
          var isAnswer = (q.answer || []).indexOf(k) >= 0;
          var isPicked = (res.picked || []).indexOf(k) >= 0;
          if (isAnswer) cls += ' ok';
          else if (isPicked) cls += ' bad';
        }
        html += '<button class="' + cls + '" data-k="' + k + '"' + (locked ? ' disabled' : '') + '>' +
          '<span class="key">' + letters[k] + '</span><span>' + escapeHtml(opt) + '</span></button>';
      });
      html += '</div>';
    }

    html += '<div id="qbody"></div>';
    html += '</div>';

    html += '<div class="qfoot"><div class="tips">' +
      (isOpen ? '先自己口述一遍，再看要点' : (q.type === 'multi' ? '可多选，选完点提交' : '点击选项即判分')) +
      '</div><div style="display:flex;gap:8px">' +
      '<button class="btn" id="prevQ"' + (qs.idx === 0 ? ' disabled' : '') + '>上一题</button>' +
      '<button class="btn primary" id="nextQ">' + (qs.idx === total - 1 ? '完成' : '下一题') + '</button>' +
      '</div></div>';
    html += '</div>';

    $('#stage').innerHTML = html;
    $('#stage').scrollTop = 0;

    if (locked) renderFeedback(q, res);
    else if (isOpen) bindOpenQuestion(q);
    else bindChoiceQuestion(q);

    $('#quitQuiz').addEventListener('click', function () {
      qs.pool = [];
      qs.results = {};
      renderQuizSetup();
    });
    $('#prevQ').addEventListener('click', function () {
      if (qs.idx > 0) { qs.idx--; renderQuestion(); }
    });
    $('#nextQ').addEventListener('click', function () {
      if (qs.idx < qs.pool.length - 1) { qs.idx++; renderQuestion(); }
      else finishQuiz();
    });
  }

  function bindChoiceQuestion(q) {
    var picked = [];
    var submitted = false;
    var opts = Array.prototype.slice.call($('#options').querySelectorAll('.opt'));

    function submit() {
      if (submitted || !picked.length) return;
      submitted = true;
      var answer = (q.answer || []).slice().sort().join(',');
      var mine = picked.slice().sort().join(',');
      var ok = answer === mine;
      opts.forEach(function (b) {
        var k = Number(b.getAttribute('data-k'));
        var isAnswer = (q.answer || []).indexOf(k) >= 0;
        b.disabled = true;
        if (isAnswer) b.classList.add('ok');
        else if (picked.indexOf(k) >= 0) b.classList.add('bad');
        b.classList.remove('sel');
      });
      var res = { picked: picked.slice(), status: ok ? 'right' : 'wrong' };
      qs.results[q.id] = res;
      recordAnswer(q, res.status);
      renderFeedback(q, res);
    }

    opts.forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (submitted) return;
        var k = Number(btn.getAttribute('data-k'));
        if (q.type === 'multi') {
          var at = picked.indexOf(k);
          if (at >= 0) { picked.splice(at, 1); btn.classList.remove('sel'); }
          else { picked.push(k); btn.classList.add('sel'); }
          var body = $('#qbody');
          var needSubmit = !body.querySelector('[data-submit]');
          if (needSubmit && picked.length) {
            body.innerHTML = '<button class="btn primary" data-submit="1" style="margin-top:16px">提交答案</button>';
            body.querySelector('[data-submit]').addEventListener('click', submit);
          }
          if (!picked.length) body.innerHTML = '';
        } else {
          picked = [k];
          btn.classList.add('sel');
          submit();
        }
      });
    });
  }

  function bindOpenQuestion(q) {
    var body = $('#qbody');
    body.innerHTML = '<button class="btn primary" id="reveal" style="margin-top:18px">显示参考答案</button>';

    $('#reveal').addEventListener('click', function () {
      var points = (q.points || []).map(function (p) { return '<li>' + escapeHtml(p) + '</li>'; }).join('');
      body.innerHTML =
        '<div class="refpoints"><div class="h">答题要点（能覆盖 70% 就算会）</div><ol>' + points + '</ol></div>' +
        (q.explain ? '<div class="fb warn"><b>补充</b><p>' + escapeHtml(q.explain) + '</p></div>' : '') +
        '<div class="selfcheck">' +
        '<button class="btn" data-self="right">会，能讲清</button>' +
        '<button class="btn" data-self="unsure">半会，说不完整</button>' +
        '<button class="btn" data-self="wrong">不会</button>' +
        '</div>';

      Array.prototype.forEach.call(body.querySelectorAll('[data-self]'), function (b) {
        b.addEventListener('click', function () {
          var status = b.getAttribute('data-self');
          qs.results[q.id] = { picked: [], status: status, self: true };
          recordAnswer(q, status);
          renderQuestion();
        });
      });
    });
  }

  function renderFeedback(q, res) {
    var body = $('#qbody');
    var isOpen = q.type === 'open';
    var cls = res.status === 'right' ? 'ok' : res.status === 'unsure' ? 'warn' : 'bad';
    var title = res.status === 'right' ? '回答正确' : res.status === 'unsure' ? '半会，建议回看' : '回答错误';
    if (isOpen) title = res.status === 'right' ? '已标记：会' : res.status === 'unsure' ? '已标记：半会' : '已标记：不会';

    var answerLine = '';
    if (!isOpen) {
      var letters = ['A', 'B', 'C', 'D', 'E', 'F'];
      answerLine = '<p>正确答案：<b>' + (q.answer || []).map(function (k) { return letters[k]; }).join('、') + '</b></p>';
    }
    var points = '';
    if (isOpen && (q.points || []).length) {
      points = '<div class="refpoints"><div class="h">答题要点</div><ol>' +
        q.points.map(function (p) { return '<li>' + escapeHtml(p) + '</li>'; }).join('') + '</ol></div>';
    }

    body.innerHTML = '<div class="fb ' + cls + '"><b>' + title + '</b>' + answerLine +
      (q.explain ? '<p>' + escapeHtml(q.explain) + '</p>' : '') + points +
      (q.chapter ? '<a href="#" class="tolink" data-go="' + escapeHtml(q.chapter) + '">去对应章节复习</a>' : '') +
      '</div>';

    var go = body.querySelector('[data-go]');
    if (go) {
      go.addEventListener('click', function (e) {
        e.preventDefault();
        openChapter(go.getAttribute('data-go'));
      });
    }
  }

  function finishQuiz() {
    var right = 0, wrong = 0, unsure = 0;
    qs.pool.forEach(function (q) {
      var r = qs.results[q.id];
      if (!r) return;
      if (r.status === 'right') right++;
      else if (r.status === 'unsure') unsure++;
      else wrong++;
    });
    var total = qs.pool.length;
    $('#stage').innerHTML =
      '<div class="quiz"><h2>本轮结束</h2>' +
      '<p class="lead">共 ' + total + ' 题，作答 ' + (right + wrong + unsure) + ' 题。</p>' +
      '<div class="stat-row">' +
      '<div class="stat"><b>' + right + '</b><span>答对</span></div>' +
      '<div class="stat"><b>' + wrong + '</b><span>答错</span></div>' +
      '<div class="stat"><b>' + unsure + '</b><span>没把握</span></div>' +
      '<div class="stat"><b>' + Math.round((right / total) * 100) + '%</b><span>本轮正确率</span></div>' +
      '</div>' +
      '<div class="filters" style="display:block;line-height:1.9;color:var(--ink2)">' +
      (wrong + unsure > 0
        ? '没答对或没把握的题已经进错题本。下一轮先清错题，再随机练。'
        : '全部答对。建议切到「开放式」筛选题型，练口述能力。') +
      '</div>' +
      '<div style="display:flex;gap:8px">' +
      '<button class="btn primary" id="againBtn">再练一轮</button>' +
      '<button class="btn" id="wrongBtn">去错题本</button>' +
      '</div></div>';

    $('#againBtn').addEventListener('click', function () {
      qs.pool = [];
      qs.results = {};
      renderQuizSetup();
    });
    $('#wrongBtn').addEventListener('click', function () { setTab('wrong'); });
  }

  /* ---------- 事件绑定 ---------- */
  $('#tabs').addEventListener('click', function (e) {
    var btn = e.target.closest('[data-tab]');
    if (btn) {
      setTab(btn.getAttribute('data-tab'));
      $('#sidebar').classList.remove('open');
    }
  });

  $('#tree').addEventListener('click', function (e) {
    var toggle = e.target.closest('[data-toggle]');
    if (toggle) {
      var id = toggle.getAttribute('data-toggle');
      openModules[id] = !openModules[id];
      renderTree();
      return;
    }
    var ch = e.target.closest('[data-file]');
    if (ch) {
      openChapter(ch.getAttribute('data-file'));
      $('#sidebar').classList.remove('open');
    }
  });

  $('#menuBtn').addEventListener('click', function () {
    $('#sidebar').classList.toggle('open');
  });

  document.addEventListener('keydown', function (e) {
    if (state.tab === 'read') return;
    var tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'select' || tag === 'input' || tag === 'textarea') return;
    if (/^[1-6]$/.test(e.key)) {
      var btn = $('#options') && $('#options').querySelectorAll('.opt')[Number(e.key) - 1];
      if (btn && !btn.disabled) btn.click();
    }
    if (e.key === 'Enter') {
      var next = $('#nextQ');
      if (next) { e.preventDefault(); next.click(); }
    }
  });

  /* ---------- 启动 ---------- */
  function init() {
    updateMeter();
    var last = store.get(LS_LAST, null);
    var start = last && byFile[last] ? last : (chapters[0] ? chapters[0].file : null);
    if (start) {
      openModules[byFile[start].moduleId] = true;
      openChapter(start, true);
    }
    renderTree();
  }

  init();
})();
