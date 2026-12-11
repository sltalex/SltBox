// Adapted from KuroCat Skills water-reminder 1.0.0 by 玉帅 (MIT).
import { waterHost } from '../../src/waterCardHost';
import { bindWaterFeatures } from '../../src/waterFeatures';

(function () {
  'use strict';

  var MAX_HISTORY_DAYS = 14;
  var RING_LEN = 326.7;
  var QUIET_START_HOUR = 23;
  var QUIET_END_HOUR = 8;
  var MIN_CONFIRM_MS = 900;

  var I18N = {
    zh: {
      appName: '今日补水战绩',
      addCup: '干了一杯 {n} ml',
      addHalf: '只抿一口',
      undo: '这杯不算',
      remindTitle: '喝水提醒',
      remindOff: '已关闭',
      remindQuiet: '免打扰中 · {time} 结束',
      remindDue: '该喝水了',
      remindMet: '今日已达标 · 明天恢复提醒',
      remindNext: '{m} 分钟后',
      intervalFmt: '{n} 分钟',
      intervalLabel: '多久催一次',
      detailsTitle: '今天的账本',
      detailsFmt: '{n} 次 · {ml} ml',
      detailsNote: '关掉卡片后仍会在桌面提醒',
      streakFmt: '连喝 {n} 天，猫猫服气',
      streakZero: '今天还没喝够',
      cupsFmt: '{d} / {t} 杯',
      cupNote: '一杯 {n} ml',
      timelineTitle: '今天几点喝的',
      timelineEmpty: '杯子一天没动，猫猫都替你渴',
      timelineSum: '共 {n} 次 · 第一口 {t}',
      historyTitle: '最近七天',
      historyAvg: '七天平均 {n} ml',
      copy: '存张战绩图',
      save: '存高清 PNG',
      copied: '战绩图复制好了，去群里显摆吧',
      saved: '存好了：{path}',
      copyFail: '没复制成，再点一次？',
      saveFail: '没存成，再点一次？',
      undoOk: '这杯不算，记错了',
      undoEmpty: '没东西可撤，先喝一口',
      resetOk: '今天重新开始',
      clearOk: '账本清空了，猫猫失忆了',
      goalLabel: '一天喝够',
      cupLabel: '一杯多少',
      resetToday: '今天重来',
      clearHistory: '全清了',
      settingsTitle: '猫猫的规矩',
      backToMain: '回到主界面',
      goalMet: '今日达标，猫猫原地转圈 🎉',
      sipLine: '咕嘟——猫猫看着呢',
      demoNote: '这是示例数据，装上桌面端就能看见自家猫',
      posterTitle: '猫猫的补水报告',
      posterLocal: 'Box · 小猫补水记录',
      weekdays: ['日', '一', '二', '三', '四', '五', '六'],
      quoteGoal: [
        '今天的水分，够猫猫羡慕一整晚。',
        '满格收工，猫猫批准你摸鱼。',
        '喝够了，猫都想跟你换身体。'
      ],
      quoteLate: [
        '下午三点了杯子还满着，猫猫已经翻白眼。',
        '这个点才喝第一口，猫猫替你着急。',
        '水没喝上，白眼先翻完了。'
      ],
      quoteEmpty: [
        '杯子空的，猫猫的眼神也是空的。',
        '一口没喝，猫猫表示：你在逗我？',
        '这只杯子今天唯一的用途是占地方。'
      ],
      quoteGood: [
        '喝得不急不慢，猫猫勉强认可。',
        '节奏在线，猫猫尾巴跟着打拍子。',
        '照这个速度，今天能体面收场。'
      ],
      quoteNight: [
        '这个点就别灌了，明早猫猫再催。',
        '夜深了，杯子放下，人也放下。',
        '猫已经睡了，你也该睡了。'
      ],
      bubbles: {
        start: [
          '杯子从早上坐到现在，比猫还稳',
          '猫猫都喝了三轮，你还没动杯子',
          '先喝一口，猫猫就让你继续敲',
          '水杯在这儿，你看它一眼行吗',
          '猫猫盯着杯子，杯子盯着你'
        ],
        low: [
          '才喝这么点，猫猫都替你渴',
          '键盘敲得飞起，水一口没动',
          '杯子轻得能飘起来，端起来喝',
          '猫猫把水推过来了，就一口',
          '再不动杯子，猫猫要踩键盘了'
        ],
        mid: [
          '喝到一半了，猫猫尾巴开始摇',
          '节奏对了，猫猫给你鼓个掌',
          '进度条动了，猫猫不翻白眼了',
          '就差一点，别在终点前摆烂'
        ],
        met: [
          '达标！今天的水够养一条鱼',
          '水喝够了，猫猫赏你一个头锤',
          '满格！猫猫今天不催你了',
          '今日收工，猫猫先去睡了'
        ],
        due: [
          '喵——杯子空了，续上',
          '猫猫把杯子推到你手边了',
          '再拖下去，猫猫要拆键盘了',
          '该喝水了，别装没看见猫'
        ],
        night: [
          '这个点喝水，明天眼睛会肿',
          '猫猫已经窝好了，你也别灌了',
          '夜里不催水，只催你睡觉'
        ]
      }
    },
    en: {
      appName: 'Sip Score',
      addCup: 'Down {n} ml',
      addHalf: 'Just a sip',
      undo: 'That did not count',
      remindTitle: 'Water reminders',
      remindOff: 'Off',
      remindQuiet: 'Quiet hours until {time}',
      remindDue: 'Time to drink',
      remindMet: 'Goal reached · resumes tomorrow',
      remindNext: 'in {m} min',
      intervalFmt: '{n} min',
      intervalLabel: 'Nudge every',
      detailsTitle: 'Today\u2019s ledger',
      detailsFmt: '{n} sips · {ml} ml',
      detailsNote: 'Desktop reminders continue when this card closes',
      streakFmt: '{n}-day streak — cat approves',
      streakZero: 'Not enough yet today',
      cupsFmt: '{d} / {t} cups',
      cupNote: '{n} ml a cup',
      timelineTitle: 'When you sipped',
      timelineEmpty: 'The cup has not moved all day. The cat is judging.',
      timelineSum: '{n} sips · first at {t}',
      historyTitle: 'Last seven days',
      historyAvg: '7-day average {n} ml',
      copy: 'Copy the score card',
      save: 'Save HD PNG',
      copied: 'Score card copied — go show it off',
      saved: 'Saved: {path}',
      copyFail: 'Did not copy. Try again?',
      saveFail: 'Did not save. Try again?',
      undoOk: 'That sip did not count',
      undoEmpty: 'Nothing to undo — take a sip first',
      resetOk: 'Today starts over',
      clearOk: 'Ledger wiped. The cat forgot everything.',
      goalLabel: 'Daily target',
      cupLabel: 'Cup size',
      resetToday: 'Restart today',
      clearHistory: 'Wipe it all',
      settingsTitle: 'House rules',
      backToMain: 'Back to card',
      goalMet: 'Goal hit — the cat is spinning 🎉',
      sipLine: 'Glug. The cat is watching.',
      demoNote: 'Sample data — install the desktop app to see your own cat',
      posterTitle: 'The Cat\u2019s Hydration Report',
      posterLocal: 'Box · Cat hydration log',
      weekdays: ['S', 'M', 'T', 'W', 'T', 'F', 'S'],
      quoteGoal: [
        'Hydrated enough to make a cat jealous.',
        'Full bar. The cat approves an afternoon of slacking.',
        'Enough water to trade bodies with a cat.'
      ],
      quoteLate: [
        '3 p.m. and the cup is still full. The cat is done with you.',
        'First sip this late? The cat is worried.',
        'No water, all side-eye.'
      ],
      quoteEmpty: [
        'Empty cup, empty stare.',
        'Not one sip. The cat says: seriously?',
        'This cup is furniture today.'
      ],
      quoteGood: [
        'Steady sipping. The cat reluctantly approves.',
        'Good rhythm — tail is keeping time.',
        'At this pace, today ends with dignity.'
      ],
      quoteNight: [
        'Stop chugging. The cat will nag you at dawn.',
        'It is late. Put the cup down, and yourself too.',
        'The cat is asleep. You should be too.'
      ],
      bubbles: {
        start: [
          'That cup has not moved since morning',
          'The cat is on round three. You? Zero.',
          'One sip and the cat lets you keep typing',
          'The cup is right there. Look at it.',
          'Cat stares at cup. Cup stares at you.'
        ],
        low: [
          'Barely a sip. The cat is thirsty for you',
          'Keys are flying, water is not',
          'The cup is so light it could float',
          'The cat pushed the water over. One sip.'
        ],
        mid: [
          'Halfway there — tail is wagging',
          'Good rhythm. The cat claps once.',
          'The bar moved. The cat stopped judging.',
          'Almost there. Do not slack at the finish.'
        ],
        met: [
          'Goal hit — enough water to raise a fish',
          'Fully hydrated. Head-bump earned.',
          'Full bar. The cat will not nag today.',
          'Day done. The cat is off to nap.'
        ],
        due: [
          'Meow — cup is empty, refill it',
          'The cat pushed the cup to your hand',
          'Keep stalling and the keyboard gets it',
          'Time to sip. Do not pretend you cannot see the cat.'
        ],
        night: [
          'Water this late and your eyes will pay',
          'The cat is curled up. Do not chug.',
          'No water nagging at night — only sleep nagging'
        ]
      }
    }
  };

  var GOAL_PRESETS = [1200, 1600, 2000, 2500, 3000];
  var CUP_PRESETS = [150, 200, 250, 300];
  var INTERVAL_PRESETS = [30, 45, 60, 90];

  var state = {
    lang: 'zh',
    prefs: { goalMl: 2000, cupMl: 250, reminderEnabled: true, intervalMin: 45, allowNudges: true },
    days: {},
    today: '',
    lastActionAt: Date.now(),
    catUrl: '',
    petMeta: null,
    detailsOpen: false,
    toastTimer: null,
    tickTimer: null,
    sipTimer: null,
    confirmAt: 0,
    lastBubble: '',
    confirming: ''
  };

  function $(id) {
    return document.getElementById(id);
  }

  function dict() {
    return I18N[state.lang] || I18N.zh;
  }

  function fmt(tpl, map) {
    var out = tpl;
    for (var k in map) {
      if (Object.prototype.hasOwnProperty.call(map, k)) {
        out = out.split('{' + k + '}').join(String(map[k]));
      }
    }
    return out;
  }

  function clamp(n, lo, hi) {
    return Math.min(hi, Math.max(lo, n));
  }

  function num(n) {
    var v = Math.max(0, Math.round(Number(n) || 0));
    return v.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function dateKey(d) {
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function todayKey() {
    return dateKey(new Date());
  }

  function shiftKey(key, delta) {
    var p = key.split('-');
    var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
    d.setDate(d.getDate() + delta);
    return dateKey(d);
  }

  function clockHM(d) {
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function goalMl() {
    return clamp(Number(state.prefs.goalMl) || 2000, 500, 6000);
  }

  function cupMl() {
    return clamp(Number(state.prefs.cupMl) || 250, 50, 1000);
  }

  function cupCount() {
    return clamp(Math.round(goalMl() / cupMl()), 1, 24);
  }

  function ensureDay() {
    if (!state.days[state.today] || typeof state.days[state.today] !== 'object') {
      state.days[state.today] = { ml: 0, log: [] };
    }
    var d = state.days[state.today];
    if (!Array.isArray(d.log)) d.log = [];
    d.ml = Math.max(0, Number(d.ml) || 0);
    return d;
  }

  function pruneDays() {
    var keys = Object.keys(state.days).sort();
    var limit = signedIn ? MAX_HISTORY_DAYS : 366;
    while (keys.length > limit) {
      var drop = keys.shift();
      delete state.days[drop];
    }
  }

  /* ---------- storage ---------- */

  var saving = Promise.resolve();
  var editVersion = 0;
  var viewedVersion = -1;
  var refreshing = false;
  var syncKey = '';
  var receivedErrors = new Set();
  var signedIn = false;
  var nudgeRefreshAt = Infinity;
  var renderWaterFeatures;

  function saveStore(mutation) {
    pruneDays();
    var version = ++editVersion;
    var value = structuredClone({ prefs: state.prefs, days: state.days, goals: state.goals, lastActionAt: state.lastActionAt });
    saving = saving.then(function () {
      return waterHost.storage.set(value, mutation);
    }).catch(function () {
      syncKey = '';
      showToast('喝水记录保存失败，请重试。');
    }).finally(function () {
      viewedVersion = version;
    });
    return saving;
  }

  function handleWaterNudge(nudge, decision) {
    var mutation = { kind: 'handle_nudge', nudge: nudge, decision: decision };
    if (decision === 'snooze') mutation.until = Math.floor(Date.now() / 1000) + 15 * 60;
    void saveStore(mutation).then(refreshWaterSync);
  }

  function nudgeButton(label, actions, callback) {
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn-secondary';
    button.textContent = label;
    button.onclick = function () {
      var buttons = actions.querySelectorAll('button');
      buttons.forEach(function (item) { item.disabled = true; });
      if (callback() === false) buttons.forEach(function (item) { item.disabled = false; });
    };
    actions.append(button);
  }

  function renderWaterSync(data) {
    var label = $('water-sync-status');
    label.textContent = !data.signedIn ? '' : data.pending
      ? '本机已保存 · ' + data.pending + ' 项等待同步'
      : data.online ? '' : '云端暂不可用，继续使用本机记录';
    $('water-nudge-option').hidden = !data.signedIn;
    $('chk-water-nudges').checked = state.prefs.allowNudges;
    $('lbl-clear-history').textContent = data.signedIn ? '清除近期记录' : dict().clearHistory;
    if (renderWaterFeatures) renderWaterFeatures(data);
    var inbox = $('water-inbox');
    inbox.replaceChildren();
    inbox.hidden = !data.nudges.length;
    nudgeRefreshAt = Infinity;
    for (var nudge of data.nudges) {
      var until = (nudge.snoozed_until || 0) * 1000;
      var snoozed = until > Date.now();
      if (snoozed) nudgeRefreshAt = Math.min(nudgeRefreshAt, until);
      var row = document.createElement('div');
      var sender = document.createElement('span');
      sender.textContent = nudge.sender_name + ' 提醒你喝水' +
        (snoozed ? ' · ' + clockHM(new Date(until)) + ' 再提醒' : '');
      var actions = document.createElement('span');
      actions.className = 'water-nudge-actions';
      (function (id, buttons, isSnoozed) {
        nudgeButton('喝一杯并回复', buttons, function () { return addDrink(cupMl(), id); });
        if (!isSnoozed) nudgeButton('15 分钟后提醒', buttons, function () { handleWaterNudge(id, 'snooze'); });
        nudgeButton('忽略这条', buttons, function () { handleWaterNudge(id, 'ignore'); });
      })(nudge.id, actions, snoozed);
      row.append(sender, actions);
      inbox.append(row);
    }
    $('water-sent').hidden = data.sent.length === 0;
    var sent = $('water-sent-items');
    sent.replaceChildren();
    var statuses = { pending: '待回复', replied: '已喝水', ignored: '已忽略', expired: '已过期' };
    for (var item of data.sent) {
      var record = document.createElement('li');
      var sentAt = new Date(item.created_at * 1000);
      record.textContent = item.recipient_name + ' · ' + statuses[item.status] + ' · ' +
        sentAt.toLocaleDateString('zh-CN') + ' ' + clockHM(sentAt);
      sent.append(record);
    }
    for (var id of Object.keys(data.errors)) {
      if (receivedErrors.has(id)) continue;
      receivedErrors.add(id);
      showToast(data.errors[id]);
    }
  }

  async function refreshWaterSync() {
    if (refreshing || viewedVersion !== editVersion) return;
    refreshing = true;
    var version = editVersion;
    try {
      var data = await waterHost.storage.get();
      if (version !== editVersion) return;
      var key = JSON.stringify(data);
      if (key === syncKey && Date.now() < nudgeRefreshAt) return;
      syncKey = key;
      signedIn = data.signedIn;
      applyStore(data.log);
      if (!data.log && !data.signedIn) await saveStore();
      renderAll();
      renderWaterSync(data);
    } catch (error) {
      $('water-sync-status').textContent = '暂时无法读取账号饮水记录';
    } finally {
      refreshing = false;
    }
  }

  function applyStore(raw) {
    if (!raw || typeof raw !== 'object') return;
    state.goals = raw.goals || {};
    if (Number.isFinite(raw.lastActionAt) && raw.lastActionAt > 0) state.lastActionAt = raw.lastActionAt;
    if (raw.prefs && typeof raw.prefs === 'object') {
      state.prefs = {
        goalMl: clamp(Number(raw.prefs.goalMl) || 2000, 500, 6000),
        cupMl: clamp(Number(raw.prefs.cupMl) || 250, 50, 1000),
        reminderEnabled: raw.prefs.reminderEnabled !== false,
        allowNudges: raw.prefs.allowNudges !== false,
        intervalMin: clamp(Number(raw.prefs.intervalMin) || 45, 10, 240),
        quietStart: raw.prefs.quietStart || '23:00',
        quietEnd: raw.prefs.quietEnd || '08:00'
      };
    }
    if (raw.days && typeof raw.days === 'object') {
      var clean = {};
      var keys = Object.keys(raw.days);
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) continue;
        var d = raw.days[k];
        if (!d || typeof d !== 'object') continue;
        var log = [];
        if (Array.isArray(d.log)) {
          for (var j = 0; j < d.log.length; j++) {
            var entry = d.log[j];
            if (!entry || typeof entry !== 'object') continue;
            log.push({ id: entry.id, at: entry.at, t: String(entry.t || '--:--').slice(0, 5), ml: clamp(Number(entry.ml) || 0, 0, 20000) });
          }
        }
        clean[k] = { ml: Math.max(0, Number(d.ml) || 0), log: log.slice(-100) };
      }
      state.days = clean;
    }
  }

  /* ---------- rendering ---------- */

  function renderHeader() {
    var d = dict();
    $('brand-name').textContent = d.appName;
    $('today-date').textContent = state.today;
    $('lbl-add-cup').textContent = fmt(d.addCup, { n: cupMl() });
    $('lbl-add-half').textContent = d.addHalf;
    $('lbl-undo').textContent = d.undo;
    $('lbl-details-title').textContent = d.detailsTitle;
    $('lbl-interval').textContent = d.intervalLabel;
    $('remind-hint').textContent = d.detailsNote;
    $('lbl-timeline').textContent = d.timelineTitle;
    $('lbl-history').textContent = d.historyTitle;
    $('lbl-copy').textContent = d.copy;
    $('lbl-save').textContent = d.save;
    $('lbl-settings').textContent = d.settingsTitle;
    $('lbl-goal').textContent = d.goalLabel;
    $('lbl-cup').textContent = d.cupLabel;
    $('lbl-reset-today').textContent = d.resetToday;
    $('cups-note').textContent = fmt(d.cupNote, { n: cupMl() });
    $('btn-settings').setAttribute('aria-label', d.settingsTitle);
  }

  function renderCups() {
    var row = $('cups-row');
    var total = cupCount();
    var ml = ensureDay().ml;
    row.style.setProperty('--cup-count', String(total));
    row.innerHTML = '';
    for (var i = 0; i < total; i++) {
      var rest = ml - i * cupMl();
      var ratio = clamp(rest / cupMl(), 0, 1);
      var cup = document.createElement('div');
      cup.className = 'cup';
      if (ratio >= 1) cup.className += ' full';
      else if (ratio > 0) cup.className += ' current';
      var fill = document.createElement('div');
      fill.className = 'cup-fill';
      fill.style.height = Math.round(ratio * 88) + '%';
      cup.appendChild(fill);
      if (ratio > 0 && ratio < 1) {
        var wave = document.createElement('div');
        wave.className = 'cup-wave';
        wave.style.bottom = Math.round(ratio * 88) + '%';
        cup.appendChild(wave);
      }
      cup.title = num(Math.min(Math.max(rest, 0), cupMl())) + ' / ' + cupMl() + ' ml';
      row.appendChild(cup);
    }
    $('cups-count').textContent = fmt(dict().cupsFmt, {
      d: Math.floor(ml / cupMl()),
      t: total
    });
  }

  function renderRing() {
    var day = ensureDay();
    var goal = goalMl();
    var pct = clamp(day.ml / goal, 0, 1);
    $('ring-bar').style.strokeDashoffset = String(RING_LEN * (1 - pct));
    var water = $('ring-water');
    $('rw-body').style.height = Math.round(pct * 100) + '%';
    if (water) water.style.setProperty('--level', Math.round(pct * 100) + '%');
    var cup = $('cup-water');
    if (cup) cup.style.height = Math.round(pct * 92) + '%';
    var catCup = $('cat-cup');
    if (catCup) catCup.classList.toggle('done', pct >= 1);
    $('ring-pct').textContent = Math.round(pct * 100) + '%';
    $('ring-sub').textContent = num(day.ml) + ' / ' + num(goal) + ' ml';
    var streak = computeStreak();
    var chip = $('streak-chip');
    chip.textContent = streak > 0 ? fmt(dict().streakFmt, { n: streak }) : dict().streakZero;
    chip.className = 'streak-chip' + (streak > 0 ? '' : ' idle');
  }

  function computeStreak() {
    var key = state.today;
    var count = 0;
    var todayMet = (state.days[key] ? Number(state.days[key].ml) || 0 : 0) >= goalFor(key);
    if (!todayMet) key = shiftKey(key, -1);
    for (var i = 0; i < MAX_HISTORY_DAYS; i++) {
      var d = state.days[key];
      if (d && (Number(d.ml) || 0) >= goalFor(key)) {
        count++;
        key = shiftKey(key, -1);
      } else {
        break;
      }
    }
    return count;
  }

  function goalFor(day) {
    return state.goals && state.goals[day] || goalMl();
  }

  function pickBubble() {
    var b = dict().bubbles;
    var day = ensureDay();
    var pct = day.ml / goalMl();
    var hour = new Date().getHours();
    var pool;
    if (pct >= 1) pool = b.met;
    else if (hour >= QUIET_START_HOUR || hour < QUIET_END_HOUR) pool = b.night;
    else if (isOverdue()) pool = b.due;
    else if (pct < 0.34) pool = b.low;
    else if (pct >= 0.6) pool = b.mid;
    else pool = b.start;
    if (!pool || !pool.length) return '';
    var line = pool[Math.floor(Math.random() * pool.length)];
    for (var i = 0; i < 6 && pool.length > 1 && line === state.lastBubble; i++) {
      line = pool[Math.floor(Math.random() * pool.length)];
    }
    state.lastBubble = line;
    return line;
  }

  function renderBubble(force) {
    var el = $('cat-bubble');
    if (!force && el.dataset.locked === '1') return;
    el.textContent = pickBubble();
    el.classList.remove('pop');
    void el.offsetWidth;
    el.classList.add('pop');
  }

  function renderTimeline() {
    var wrap = $('timeline-dots');
    var d = dict();
    var log = ensureDay().log;
    wrap.innerHTML = '';
    if (!log.length) {
      var empty = document.createElement('span');
      empty.className = 'tl-empty';
      empty.textContent = d.timelineEmpty;
      wrap.appendChild(empty);
      $('timeline-sum').textContent = '--';
      return;
    }
    var list = log.slice(-12);
    for (var i = 0; i < list.length; i++) {
      var item = document.createElement('div');
      item.className = 'tl-item';
      var dot = document.createElement('span');
      dot.className = 'tl-dot';
      var time = document.createElement('span');
      time.className = 'tl-time';
      time.textContent = list[i].t;
      item.title = list[i].t + ' · ' + num(list[i].ml) + ' ml';
      item.appendChild(dot);
      item.appendChild(time);
      wrap.appendChild(item);
    }
    $('timeline-sum').textContent = fmt(d.timelineSum, {
      n: log.length,
      t: log[0].t
    });
  }

  function renderHistory() {
    var wrap = $('history-bars');
    var d = dict();
    var keys = [];
    for (var i = 6; i >= 0; i--) keys.push(shiftKey(state.today, -i));
    wrap.innerHTML = '';
    var sum = 0;
    var counted = 0;
    for (var j = 0; j < keys.length; j++) {
      var key = keys[j];
      var goal = goalFor(key);
      var ml = state.days[key] ? Number(state.days[key].ml) || 0 : 0;
      if (ml > 0) {
        sum += ml;
        counted++;
      }
      var col = document.createElement('div');
      col.className = 'hb-col';
      var barWrap = document.createElement('div');
      barWrap.className = 'hb-bar-wrap';
      var bar = document.createElement('div');
      var h = clamp(ml / goal, 0, 1) * 100;
      bar.className = 'hb-bar' + (ml >= goal ? ' met' : '') + (key === state.today ? ' today' : '');
      bar.style.height = Math.max(4, h) + '%';
      bar.title = key + ' · ' + num(ml) + ' ml';
      var goalLine = document.createElement('div');
      goalLine.className = 'hb-goal-line';
      goalLine.style.bottom = '100%';
      barWrap.appendChild(goalLine);
      barWrap.appendChild(bar);
      var label = document.createElement('span');
      var p = key.split('-');
      var dow = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2])).getDay();
      label.className = 'hb-label' + (key === state.today ? ' today' : '');
      label.textContent = d.weekdays[dow];
      col.appendChild(barWrap);
      col.appendChild(label);
      wrap.appendChild(col);
    }
    var avg = counted > 0 ? Math.round(sum / 7) : 0;
    $('history-avg').textContent = fmt(d.historyAvg, { n: num(avg) });
  }

  function renderReminder() {
    var d = dict();
    var enabled = !!state.prefs.reminderEnabled;
    $('chk-remind').checked = enabled;

    var chips = $('interval-chips');
    for (var i = 0; i < chips.children.length; i++) {
      chips.children[i].disabled = !enabled;
      chips.children[i].className =
        'chip' + (Number(chips.children[i].dataset.min) === state.prefs.intervalMin ? ' active' : '');
    }

    var row = document.querySelector('.remind-row');
    $('lbl-remind-title').textContent = d.remindTitle;
    var meta = $('remind-meta');
    if (row) row.classList.remove('idle', 'due');

    if (!enabled) {
      meta.textContent = d.remindOff;
      if (row) row.classList.add('idle');
      return;
    }
    if (ensureDay().ml >= goalMl()) {
      meta.textContent = d.remindMet;
      if (row) row.classList.add('idle');
      return;
    }
    if (isQuietHour()) {
      meta.textContent = fmt(d.remindQuiet, { time: state.prefs.quietEnd || '08:00' });
      if (row) row.classList.add('idle');
      return;
    }
    var due = nextDueAt();
    var left = due - Date.now();
    if (left <= 0) {
      meta.textContent = d.remindDue;
      if (row) row.classList.add('due');
    } else {
      var next = new Date(due);
      meta.textContent = Number.isFinite(due) && dateKey(next) !== state.today
        ? (state.lang === 'zh' ? '明天 ' : 'Tomorrow ') + clockHM(next)
        : Number.isFinite(due) ? fmt(d.remindNext, { m: Math.max(1, Math.round(left / 60000)) })
          : (state.lang === 'zh' ? '已开启' : 'On');
    }
  }

  function renderDetailsSum() {
    var day = ensureDay();
    $('details-sum').textContent = fmt(dict().detailsFmt, { n: day.log.length, ml: num(day.ml) });
  }

  function renderSettingsChips() {
    var goalWrap = $('goal-chips');
    var cupWrap = $('cup-chips');
    var intWrap = $('interval-chips');
    goalWrap.innerHTML = '';
    cupWrap.innerHTML = '';
    intWrap.innerHTML = '';

    for (var k = 0; k < INTERVAL_PRESETS.length; k++) {
      (function (mins) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'chip' + (state.prefs.intervalMin === mins ? ' active' : '');
        btn.dataset.min = String(mins);
        btn.textContent = fmt(dict().intervalFmt, { n: mins });
        btn.addEventListener('click', function () {
          state.prefs.intervalMin = mins;
          state.lastActionAt = Date.now();
          saveStore({ kind: 'prefs', prefs: { intervalMin: mins } });
          renderReminder();
        });
        intWrap.appendChild(btn);
      })(INTERVAL_PRESETS[k]);
    }

    for (var i = 0; i < GOAL_PRESETS.length; i++) {
      (function (v) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'chip' + (goalMl() === v ? ' active' : '');
        btn.textContent = v + ' ml';
        btn.addEventListener('click', function () {
          saveWaterFeature({ kind: 'prefs', prefs: { goalMl: v } });
        });
        goalWrap.appendChild(btn);
      })(GOAL_PRESETS[i]);
    }

    for (var j = 0; j < CUP_PRESETS.length; j++) {
      (function (v) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'chip' + (cupMl() === v ? ' active' : '');
        btn.textContent = v + ' ml';
        btn.addEventListener('click', function () {
          state.prefs.cupMl = v;
          saveStore({ kind: 'prefs', prefs: { cupMl: v } });
          renderAll();
        });
        cupWrap.appendChild(btn);
      })(CUP_PRESETS[j]);
    }
  }

  function renderCat() {
    var img = $('cat-img');
    var fb = $('cat-fallback');
    if (state.catUrl) {
      var petName = state.petMeta && state.petMeta.name ? String(state.petMeta.name) : 'KuroCat';
      img.src = state.catUrl;
      img.alt = petName + ' · KuroCat';
      img.hidden = false;
      fb.hidden = true;
    } else {
      img.hidden = true;
      fb.hidden = false;
    }
  }

  function renderAll() {
    renderHeader();
    renderCups();
    renderRing();
    renderBubble(false);
    renderTimeline();
    renderHistory();
    renderSettingsChips();
    renderReminder();
    renderDetailsSum();
    renderCat();
    $('btn-undo').disabled = ensureDay().log.length === 0;
    $('details').hidden = !state.detailsOpen;
    var card = document.querySelector('.hydro-card');
    if (card) card.classList.toggle('details-open', state.detailsOpen);
    renderGearButton();
  }

  // 右上角那颗按钮：主视图是齿轮，详情页变返回箭头。位置和尺寸不变，点一下就轮换。
  function renderGearButton() {
    var gear = $('btn-settings');
    if (!gear) return;
    var d = dict();
    gear.classList.toggle('is-back', state.detailsOpen);
    gear.textContent = state.detailsOpen ? '\u2039' : '\u2699';
    gear.setAttribute('aria-label', state.detailsOpen ? d.backToMain : d.settingsTitle);
    gear.setAttribute('aria-expanded', state.detailsOpen ? 'true' : 'false');
    gear.title = state.detailsOpen ? d.backToMain : d.settingsTitle;
  }

  /* ---------- reminder timing ---------- */

  function isQuietHour() {
    return waterHost.isQuiet(state.prefs);
  }

  function isOverdue() {
    return state.prefs.reminderEnabled && !isQuietHour() && Date.now() >= nextDueAt();
  }

  function nextDueAt() {
    return waterHost.nextReminder() ?? Infinity;
  }

  function refreshDay() {
    var today = todayKey();
    if (state.today === today) return false;
    state.today = today;
    return true;
  }

  function tick() {
    if (refreshDay()) renderAll();
    else renderReminder();
    if (signedIn) void refreshWaterSync();
  }

  /* ---------- drinking animation ---------- */

  function markPour(beforeMl) {
    var row = $('cups-row');
    if (!row || !row.children.length) return;
    var idx = clamp(Math.floor(beforeMl / cupMl()), 0, row.children.length - 1);
    var cup = row.children[idx] || row.lastElementChild;
    if (!cup) return;
    cup.classList.add('pour');
    window.setTimeout(function () {
      cup.classList.remove('pour');
    }, 1000);
  }

  function floatPlus(amount) {
    var row = document.querySelector('.quick-row');
    if (!row) return;
    var pill = document.createElement('span');
    pill.className = 'sip-plus';
    pill.textContent = '+' + num(amount) + ' ml';
    row.appendChild(pill);
    window.setTimeout(function () {
      if (pill.parentNode) pill.parentNode.removeChild(pill);
    }, 1100);
  }

  function replay(el, cls) {
    if (!el) return;
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
  }

  function playSip(amount, beforeMl, metNow) {
    var visual = document.querySelector('.cat-visual');
    var bubble = $('cat-bubble');
    var ringWrap = document.querySelector('.ring-wrap');
    var rwBody = $('rw-body');
    var water = $('ring-water');
    var pctEl = $('ring-pct');

    replay(visual, 'sip');
    replay(ringWrap, 'pulse');
    replay(pctEl, 'pop');
    replay(rwBody, 'spill');
    replay(water, 'splash');
    markPour(beforeMl);
    floatPlus(amount);

    if (bubble) {
      bubble.dataset.locked = '1';
      bubble.textContent = metNow ? dict().goalMet : dict().sipLine;
      replay(bubble, 'pop');
    }

    if (state.sipTimer) window.clearTimeout(state.sipTimer);
    state.sipTimer = window.setTimeout(function () {
      if (visual) visual.classList.remove('sip');
      if (ringWrap) ringWrap.classList.remove('pulse');
      if (pctEl) pctEl.classList.remove('pop');
      if (rwBody) rwBody.classList.remove('spill');
      if (water) water.classList.remove('splash');
      if (bubble) bubble.dataset.locked = '0';
      renderBubble(true);
    }, 1500);
  }

  /* ---------- actions ---------- */

  function celebrate() {
    var card = document.querySelector('.hydro-card');
    card.classList.add('celebrate');
    window.setTimeout(function () {
      card.classList.remove('celebrate');
    }, 1200);
  }

  function addDrink(ml, nudge, session) {
    refreshDay();
    var day = ensureDay();
    var amount = Math.min(20000 - day.ml, clamp(Math.round(Number(ml) || 0), 1, 3000));
    if (amount <= 0 || day.log.length >= 100) { showToast('今天的记录已达上限。'); return false; }
    var before = day.ml;
    var goal = goalMl();
    day.ml += amount;
    var entry = { id: waterHost.newId(), day: state.today, t: clockHM(new Date()), ml: amount, at: Date.now() };
    day.log.push(entry);
    state.lastActionAt = entry.at;
    saveStore(session ? { kind: 'clink', entry: entry, session: session } :
      { kind: 'add', entry: entry, nudge: nudge }).then(refreshWaterSync);
    renderAll();
    var metNow = before < goal && day.ml >= goal;
    playSip(amount, before, metNow);
    if (metNow) {
      showToast(dict().goalMet);
      celebrate();
      captureCat();
    }
  }

  function saveWaterFeature(op) {
    refreshDay();
    if (op.kind === 'prefs') {
      if (op.prefs.goalMl != null) {
        state.goals = state.goals || {};
        if (!signedIn) {
          for (var date of Object.keys(state.days)) {
            if (date < state.today) state.goals[date] ??= goalMl();
          }
        }
        state.goals[state.today] = op.prefs.goalMl;
      }
      Object.assign(state.prefs, op.prefs);
    }
    if (op.kind === 'add' || op.kind === 'edit') {
      var entry = op.entry;
      var day = state.days[entry.day] || (state.days[entry.day] = { ml: 0, log: [] });
      var index = day.log.findIndex(function (row) { return row.id === entry.id; });
      if (op.kind === 'add') {
        if (day.log.length >= 100) { showToast('该日期的记录已达上限。'); return Promise.resolve(); }
        day.log.push(entry);
        day.ml += entry.ml;
        if (entry.day === state.today) state.lastActionAt = entry.at;
      } else if (index !== -1) {
        day.ml += entry.ml - day.log[index].ml;
        day.log[index] = entry;
      }
    }
    if (op.kind === 'remove') {
      for (var item of Object.values(state.days)) {
        item.log = item.log.filter(function (row) {
          if (!op.ids.includes(row.id)) return true;
          item.ml = Math.max(0, item.ml - row.ml);
          return false;
        });
      }
    }
    renderAll();
    return saveStore(op).then(refreshWaterSync);
  }

  function undo() {
    if (refreshDay()) renderAll();
    var day = ensureDay();
    if (!day.log.length) {
      showToast(dict().undoEmpty);
      return;
    }
    var last = day.log.pop();
    day.ml = Math.max(0, day.ml - (Number(last.ml) || 0));
    saveStore({ kind: 'remove', ids: last.id ? [last.id] : [] });
    renderAll();
    showToast(dict().undoOk);
  }

  function guardedConfirm(action, label) {
    var now = Date.now();
    if (state.confirming === action && now - state.confirmAt < 2600) {
      state.confirming = '';
      state.confirmAt = 0;
      return true;
    }
    state.confirming = action;
    state.confirmAt = now;
    showToast(label);
    return false;
  }

  function resetToday() {
    if (!guardedConfirm('reset', state.lang === 'zh' ? '再点一下，今天就从零开始' : 'Tap again to start today over')) return;
    refreshDay();
    var ids = ensureDay().log.map(function (record) { return record.id; }).filter(Boolean);
    state.days[state.today] = { ml: 0, log: [] };
    saveStore({ kind: 'remove', ids: ids });
    renderAll();
    showToast(dict().resetOk);
  }

  function clearHistory() {
    if (!guardedConfirm('clear', state.lang === 'zh' ? '再点一下，猫猫就真的忘了' : 'Tap again and the cat forgets everything')) return;
    var ids = Object.values(state.days).flatMap(function (day) {
      return day.log.map(function (record) { return record.id; }).filter(Boolean);
    });
    state.days = {};
    refreshDay();
    state.days[state.today] = { ml: 0, log: [] };
    saveStore({ kind: 'remove', ids: ids });
    renderAll();
    showToast(dict().clearOk);
  }

  function showToast(msg) {
    var el = $('toast');
    el.textContent = msg;
    el.hidden = false;
    el.classList.add('show');
    if (state.toastTimer) window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(function () {
      el.classList.remove('show');
      window.setTimeout(function () {
        el.hidden = true;
      }, 240);
    }, 2400);
  }

  /* ---------- cat snapshot ---------- */

  /* ---------- 抓拍裁剪：只留猫，去掉桌面键盘/鼠标 ---------- */

  function shotAlphaProfile(px, W, H) {
    var rows = new Array(H);
    for (var y = 0; y < H; y++) {
      var n = 0;
      var base = y * W * 4;
      for (var x = 0; x < W; x += 2) {
        if (px[base + x * 4 + 3] > 24) n++;
      }
      rows[y] = n * 2;
    }
    return rows;
  }

  // 宿主抓拍的是整块桌面场景（猫 + 键鼠）。键盘是一条贴底、接近满宽的横带，
  // 这里按 alpha 行宽找这条横带并裁掉；找不到就不裁，宁可保留也不切猫脚。
  function cropCatShot(dataUrl) {
    return new Promise(function (resolve) {
      if (!dataUrl || String(dataUrl).indexOf('data:image') !== 0) {
        resolve(dataUrl);
        return;
      }
      var img = new Image();
      img.onload = function () {
        try {
          var W = img.naturalWidth;
          var H = img.naturalHeight;
          if (!W || !H || H < 80) {
            resolve(dataUrl);
            return;
          }
          var canvas = document.createElement('canvas');
          canvas.width = W;
          canvas.height = H;
          var ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(dataUrl);
            return;
          }
          ctx.drawImage(img, 0, 0);
          var rows = shotAlphaProfile(ctx.getImageData(0, 0, W, H).data, W, H);

          var bottom = H - 1;
          while (bottom > 0 && rows[bottom] < W * 0.02) bottom--;

          var cut = bottom + 1;
          var limit = Math.floor(H * 0.62);
          var firstWide = -1;
          var lastWide = -1;
          var wideRows = 0;
          for (var y = bottom; y >= limit; y--) {
            if (rows[y] >= W * 0.72) {
              if (firstWide < 0) firstWide = y;
              lastWide = y;
              wideRows++;
            }
          }
          var need = Math.max(10, Math.round(H * 0.05));
          var contiguous = firstWide > 0 && lastWide > 0 && firstWide - lastWide <= wideRows * 1.8;
          if (wideRows >= need && contiguous && lastWide > H * 0.35) {
            cut = lastWide + 1 - Math.round(H * 0.02);
          }

          if (cut >= H - 2 || cut < H * 0.3) {
            resolve(dataUrl);
            return;
          }
          var out = document.createElement('canvas');
          out.width = W;
          out.height = cut;
          var octx = out.getContext('2d');
          if (!octx) {
            resolve(dataUrl);
            return;
          }
          octx.drawImage(img, 0, 0, W, cut, 0, 0, W, cut);
          resolve(out.toDataURL('image/png'));
        } catch (e) {
          resolve(dataUrl);
        }
      };
      img.onerror = function () {
        resolve(dataUrl);
      };
      img.src = dataUrl;
    });
  }

  function captureCat(retry = true) {
    return waterHost.pet
      .captureSnapshot()
      .then(function (res) {
        if (!res || !res.dataUrl) {
          if (retry) window.setTimeout(function () { void captureCat(false); }, 1000);
          return null;
        }
        return cropCatShot(res.dataUrl).then(function (url) {
          state.catUrl = url || res.dataUrl;
          renderCat();
        });
      })
      .catch(function () {});
  }

  /* ---------- poster ---------- */

  function roundRect(ctx, x, y, w, h, r) {
    var rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }

  function loadImage(src) {
    return new Promise(function (resolve) {
      if (!src) {
        resolve(null);
        return;
      }
      var img = new Image();
      img.onload = function () {
        resolve(img);
      };
      img.onerror = function () {
        resolve(null);
      };
      img.src = src;
    });
  }

  function pickLine(pool) {
    if (!pool || !pool.length) return '';
    return pool[Math.floor(Math.random() * pool.length)];
  }

  function posterQuote() {
    var d = dict();
    var day = ensureDay();
    if (day.ml >= goalMl()) return pickLine(d.quoteGoal);
    var hour = new Date().getHours();
    if (hour >= QUIET_START_HOUR) return pickLine(d.quoteNight);
    if (hour >= 15 && day.ml / goalMl() < 0.4) return pickLine(d.quoteLate);
    if (day.ml === 0) return pickLine(d.quoteEmpty);
    return pickLine(d.quoteGood);
  }

  function drawCatCup(ctx, cx, bottom, w, h, pct) {
    var top = bottom - h;
    var topW = w / 2;
    var botW = (w * 0.86) / 2;

    function bodyPath() {
      ctx.beginPath();
      ctx.moveTo(cx - topW, top);
      ctx.lineTo(cx + topW, top);
      ctx.lineTo(cx + botW, bottom - 12);
      ctx.quadraticCurveTo(cx + botW, bottom, cx + botW - 10, bottom);
      ctx.lineTo(cx - botW + 10, bottom);
      ctx.quadraticCurveTo(cx - botW, bottom, cx - botW, bottom - 12);
      ctx.closePath();
    }

    ctx.save();
    bodyPath();
    ctx.fillStyle = 'rgba(255,255,255,0.78)';
    ctx.fill();

    var level = Math.max(0.05, Math.min(1, pct)) * 0.9;
    var wh = h * level;
    ctx.save();
    bodyPath();
    ctx.clip();
    var grad = ctx.createLinearGradient(0, bottom - wh, 0, bottom);
    grad.addColorStop(0, '#9adcf7');
    grad.addColorStop(1, '#4fa9e4');
    ctx.fillStyle = grad;
    ctx.fillRect(cx - w, bottom - wh, w * 2, wh);
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    ctx.fillRect(cx - w, bottom - wh, w * 2, 4);
    ctx.restore();

    bodyPath();
    ctx.strokeStyle = 'rgba(92,160,205,0.55)';
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.beginPath();
    ctx.ellipse(cx, top, topW, 7, 0, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(92,160,205,0.42)';
    ctx.lineWidth = 3;
    ctx.stroke();

    // 吸管
    ctx.beginPath();
    ctx.strokeStyle = '#f2a860';
    ctx.lineWidth = 9;
    ctx.lineCap = 'round';
    ctx.moveTo(cx + 4, bottom - h * 0.5);
    ctx.lineTo(cx + 20, top - 16);
    ctx.stroke();

    // 玻璃高光
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.fillRect(cx - topW + 12, top + 16, 7, h - 46);
    ctx.restore();
  }

  function drawCupsPoster(ctx, x, y, w, total, ml) {
    var gap = 10;
    var cell = (w - gap * (total - 1)) / total;
        var h = 86;
        for (var i = 0; i < total; i++) {
          var rest = clamp(ml - i * cupMl(), 0, cupMl());
          var ratio = rest / cupMl();
          var cx = x + i * (cell + gap);
          roundRect(ctx, cx, y, cell, h, 10);
          ctx.fillStyle = '#f4f9fd';
          ctx.fill();
          ctx.strokeStyle = ratio >= 1 ? 'rgba(63,159,224,0.65)' : 'rgba(63,159,224,0.22)';
          ctx.lineWidth = 2;
          ctx.stroke();
          if (ratio > 0) {
            ctx.save();
            roundRect(ctx, cx, y, cell, h, 10);
            ctx.clip();
            var fh = h * ratio * 0.88;
            var grad = ctx.createLinearGradient(0, y + h - fh, 0, y + h);
            grad.addColorStop(0, '#8fd5f6');
            grad.addColorStop(1, '#4fa9e4');
            ctx.fillStyle = grad;
            ctx.fillRect(cx, y + h - fh, cell, fh);
            ctx.restore();
          }
        }
  }

  function buildPoster() {
    var d = dict();
    var day = ensureDay();
    var goal = goalMl();
    var pct = clamp(day.ml / goal, 0, 1);
    var W = 1080;
    var H = 1350;
    var canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    var ctx = canvas.getContext('2d');

    var bg = ctx.createLinearGradient(0, 0, W * 0.5, H);
    bg.addColorStop(0, '#ffffff');
    bg.addColorStop(0.5, '#f2f9fd');
    bg.addColorStop(1, '#e6f2fb');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    var glow = ctx.createRadialGradient(160, 120, 20, 160, 120, 460);
    glow.addColorStop(0, 'rgba(111,199,240,0.24)');
    glow.addColorStop(1, 'rgba(111,199,240,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);

    roundRect(ctx, 60, 60, W - 120, H - 120, 40);
    ctx.fillStyle = 'rgba(255,255,255,0.94)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(63,159,224,0.20)';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = '#2b83c2';
    ctx.font = '800 34px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('KuroCat', 116, 116);

    ctx.fillStyle = '#71828f';
    ctx.font = '600 26px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(state.today, W - 116, 120);

    ctx.textAlign = 'left';
    ctx.fillStyle = '#1b2733';
    ctx.font = '800 56px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif';
    ctx.fillText(d.posterTitle, 116, 186);

    // big progress numbers
    ctx.fillStyle = '#2b83c2';
    ctx.font = '800 108px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(Math.round(pct * 100) + '%', 116, 356);

    ctx.fillStyle = '#3c4c5c';
    ctx.font = '700 34px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText(num(day.ml) + ' / ' + num(goal) + ' ml', 116, 400);

    // streak pill
    var streak = computeStreak();
    var streakText = streak > 0 ? fmt(d.streakFmt, { n: streak }) : d.streakZero;
    ctx.font = '700 26px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif';
    var pillW = ctx.measureText(streakText).width + 52;
    roundRect(ctx, W - 116 - pillW, 300, pillW, 54, 27);
    ctx.fillStyle = streak > 0 ? 'rgba(47,184,156,0.14)' : '#f2f6fa';
    ctx.fill();
    ctx.fillStyle = streak > 0 ? '#2fb89c' : '#71828f';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(streakText, W - 116 - pillW / 2, 327);

    // cups
    drawCupsPoster(ctx, 116, 440, W - 232, cupCount(), day.ml);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#71828f';
    ctx.font = '600 24px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif';
    ctx.fillText(fmt(d.cupsFmt, { d: Math.floor(day.ml / cupMl()), t: cupCount() }), 116, 544);

    // cat hero area
    var catY = 570;
    var catH = 330;
    ctx.save();
    ctx.fillStyle = 'rgba(63,159,224,0.10)';
    ctx.beginPath();
    ctx.ellipse(W / 2, catY + catH - 10, 220, 22, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    return loadImage(state.catUrl).then(function (catImg) {
      if (catImg && catImg.naturalWidth > 0) {
        var scale = Math.min((W - 300) / catImg.naturalWidth, catH / catImg.naturalHeight);
        var dw = catImg.naturalWidth * scale;
        var dh = catImg.naturalHeight * scale;
        ctx.drawImage(catImg, (W - dw) / 2, catY + (catH - dh) / 2, dw, dh);
        drawCatCup(ctx, W / 2 - 10, catY + catH - 14, 104, 140, pct);
      } else {
        ctx.fillStyle = '#9fb2c2';
        ctx.font = '600 26px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(d.appName + ' · KuroCat', W / 2, catY + catH / 2);
      }

      // 7-day chart
      var chX = 116;
      var chY = 906;
      var chW = W - 232;
      var chH = 268;
      roundRect(ctx, chX, chY, chW, chH, 26);
      ctx.fillStyle = '#f7fbfe';
      ctx.fill();
      ctx.strokeStyle = 'rgba(63,159,224,0.16)';
      ctx.lineWidth = 2;
      ctx.stroke();

      var barAreaY = chY + 46;
      var barAreaH = 156;
      var barW = 52;
      var step = chW / 7;
      var goal = goalMl();
      for (var i = 0; i < 7; i++) {
        var key = shiftKey(state.today, -(6 - i));
        var ml = state.days[key] ? Number(state.days[key].ml) || 0 : 0;
        var ratio = clamp(ml / goal, 0, 1);
        var bh = Math.max(6, ratio * barAreaH);
        var bx = chX + step * i + (step - barW) / 2;
        var by = barAreaY + barAreaH - bh;
        roundRect(ctx, bx, by, barW, bh, 12);
        var bgrad = ctx.createLinearGradient(0, by, 0, by + bh);
        if (ml >= goal) {
          bgrad.addColorStop(0, '#63d6bb');
          bgrad.addColorStop(1, '#2fb89c');
        } else {
          bgrad.addColorStop(0, '#a9dcf5');
          bgrad.addColorStop(1, '#6bb8e6');
        }
        ctx.fillStyle = bgrad;
        ctx.fill();
        ctx.fillStyle = '#8798a6';
        ctx.font = '600 20px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        var p = key.split('-');
        var dow = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2])).getDay();
        ctx.fillText(d.weekdays[dow], chX + step * i + step / 2, barAreaY + barAreaH + 12);
      }

      // quote
      ctx.fillStyle = '#5c6f7f';
      ctx.font = '600 30px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(posterQuote(), W / 2, 1200);

      ctx.fillStyle = '#9fb2c2';
      ctx.font = '600 22px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.fillText(d.posterLocal, W / 2, 1254);

      return canvas.toDataURL('image/png');
    });
  }

  /* ---------- events ---------- */

  function bindEvents() {
    $('btn-add-cup').addEventListener('click', function () {
      addDrink(cupMl());
    });

    $('btn-add-half').addEventListener('click', function () {
      addDrink(Math.max(1, Math.round(cupMl() / 2)));
    });

    $('btn-undo').addEventListener('click', undo);

    $('chk-remind').addEventListener('change', function (ev) {
      state.prefs.reminderEnabled = !!ev.target.checked;
      state.lastActionAt = Date.now();
      saveStore({ kind: 'prefs', prefs: { reminderEnabled: state.prefs.reminderEnabled } });
      renderReminder();
    });

    $('chk-water-nudges').addEventListener('change', function (ev) {
      state.prefs.allowNudges = !!ev.target.checked;
      if (!state.prefs.allowNudges) $('water-inbox').hidden = true;
      saveStore({ kind: 'prefs', prefs: { allowNudges: state.prefs.allowNudges } }).then(refreshWaterSync);
    });

    $('btn-settings').addEventListener('click', function () {
      state.detailsOpen = !state.detailsOpen;
      renderAll();
    });

    $('btn-reset-today').addEventListener('click', resetToday);
    $('btn-clear-history').addEventListener('click', clearHistory);

    $('cat-bubble').addEventListener('click', function () {
      var el = $('cat-bubble');
      el.dataset.locked = '0';
      renderBubble(true);
    });

    $('btn-copy').addEventListener('click', function () {
      var d = dict();
      buildPoster()
        .then(function (dataUrl) {
          return waterHost.image.copyPng(dataUrl).then(function () {
            showToast(d.copied);
          });
        })
        .catch(function () {
          showToast(dict().copyFail);
        });
    });

    $('btn-save').addEventListener('click', function () {
      buildPoster()
        .then(function (dataUrl) {
          var fname = 'KuroCat-Water-' + state.today + '.png';
          return waterHost.image.savePng(dataUrl, fname).then(function (res) {
            if (res && res.path) {
              showToast(fmt(dict().saved, { path: res.path }));
            } else {
              showToast(dict().saved.replace('{path}', fname));
            }
          });
        })
        .catch(function () {
          showToast(dict().saveFail);
        });
    });

    window.addEventListener('beforeunload', function () {
      if (state.tickTimer) window.clearInterval(state.tickTimer);
    });
  }

  function fallbackCatSvg() {
    var wrap = $('cat-fallback');
    if (!wrap) return;
    wrap.innerHTML =
      '<svg viewBox="0 0 200 150" width="200" height="150" fill="none" xmlns="http://www.w3.org/2000/svg">' +
      '<ellipse cx="100" cy="141" rx="46" ry="7" fill="#dbe8f2"/>' +
      '<path d="M142 116c20-4 24-20 16-32" stroke="#262a33" stroke-width="11" stroke-linecap="round"/>' +
      '<ellipse cx="100" cy="106" rx="36" ry="31" fill="#262a33"/>' +
      '<path d="M74 84C74 60 84 48 100 48c16 0 26 12 26 36 0 20-10 30-26 30S74 104 74 84Z" fill="#262a33"/>' +
      '<path d="M78 62 70 34c-1-4 3-6 6-4l16 12Z" fill="#262a33"/>' +
      '<path d="M122 62 130 34c1-4-3-6-6-4l-16 12Z" fill="#262a33"/>' +
      '<path d="M79 52 74 38l9 7Z" fill="#e58fa4" opacity="0.55"/>' +
      '<path d="M121 52 126 38l-9 7Z" fill="#e58fa4" opacity="0.55"/>' +
      '<ellipse cx="90" cy="80" rx="7.5" ry="8.5" fill="#c8f538"/>' +
      '<ellipse cx="110" cy="80" rx="7.5" ry="8.5" fill="#c8f538"/>' +
      '<ellipse cx="90" cy="80" rx="3.4" ry="6" fill="#12151a"/>' +
      '<ellipse cx="110" cy="80" rx="3.4" ry="6" fill="#12151a"/>' +
      '<circle cx="91.6" cy="77" r="1.5" fill="#ffffff" opacity="0.9"/>' +
      '<circle cx="111.6" cy="77" r="1.5" fill="#ffffff" opacity="0.9"/>' +
      '<path d="M96 92h8l-4 4z" fill="#e58fa4"/>' +
      '<path d="M100 96v3M100 99c-1.5 2-4 2-5 .5M100 99c1.5 2 4 2 5 .5" stroke="#7d8a96" stroke-width="1.4" stroke-linecap="round"/>' +
      '<path d="M78 86h-9M78 91h-9M122 86h9M122 91h9" stroke="#8b98a4" stroke-width="1.3" stroke-linecap="round"/>' +
      '<ellipse cx="80" cy="132" rx="11" ry="7" fill="#262a33"/>' +
      '<ellipse cx="120" cy="132" rx="11" ry="7" fill="#262a33"/>' +
      '<rect x="76" y="98" width="48" height="42" rx="7" fill="#ffffff" stroke="#c9e2f2" stroke-width="2"/>' +
      '<path d="M78 118h44v18a6 6 0 0 1-6 6H84a6 6 0 0 1-6-6z" fill="#8fd5f6"/>' +
      '<path d="M124 108c6 0 9 3 9 8s-3 8-9 8" stroke="#c9e2f2" stroke-width="2.4"/>' +
      '<path d="M78 118h44" stroke="#ffffff" stroke-width="1.6" opacity="0.8"/>' +
      '<path d="M86 92h20" stroke="#e6eff7" stroke-width="2" stroke-linecap="round"/>' +
      '</svg>';
  }

  function detectLang(init) {
    var loc = '';
    if (init && typeof init.locale === 'string') loc = init.locale;
    else if (navigator && navigator.language) loc = navigator.language;
    return String(loc || '').toLowerCase().indexOf('zh') === 0 ? 'zh' : 'en';
  }

  async function bootstrap() {
    state.today = todayKey();
    fallbackCatSvg();
    try {
      var init = await waterHost.ready();
      state.lang = detectLang(init);
      state.petMeta = init.petMeta;
    } catch (error) {
      console.warn('[SevenPaws] 无法读取猫咪信息', error);
    }
    viewedVersion = editVersion;
    renderWaterFeatures = bindWaterFeatures(saveWaterFeature,
      function (id) { if (addDrink(cupMl(), undefined, id) === false) syncKey = ''; }, showToast);
    await refreshWaterSync();
    bindEvents();
    state.tickTimer = window.setInterval(tick, 3000);
    void captureCat();
    waterHost.onPetChanged(function () { void captureCat(); });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }
})();
