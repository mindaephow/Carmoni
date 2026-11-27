(function () {
  var $ = function (id) { return document.getElementById(id); };
  // 설치형 프로그램이거나 주소에 ?user 가 있으면 시험 도구 없이 앱 화면만 보여 줌
  var DESKTOP = !!window.carmoniDesktop;
  var USER = DESKTOP || !!window.CARMONI_TEST || /[?&]user\b/.test(location.search);
  document.body.classList.toggle('user', USER);
  var FAKE = USER ? '데모' : '가짜';
  var STORE = 'carmoni-pc-v1';
  var ENGINE_V = 13.2, DROP_V = 0.3, HOT = 60, COLD = -15;

  var S = {maker: '', model: '', year: '', fuel: '', btype: 'AGM', cap: '1.3Ah(시험용)', low: 12.2, cut: 11.8,
           cool: '30', interval: '5', off: {}, alerts: [], readings: []};
  try { Object.assign(S, JSON.parse(localStorage.getItem(STORE) || '{}')); } catch (e) {}
  function save() { try { localStorage.setItem(STORE, JSON.stringify(S)); } catch (e) {} }

  var mode = null;          // null | 'ble' | 'fake'
  var device = null, timer = null, busy = false, session = 0, fails = 0;
  var last = null;          // 마지막 측정값 (이번 연결에서만)
  var sent = {};            // 알림 종류별 마지막 시각
  var fake = {v: 12.7, t: 24};

  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]; }); }
  function hhmmss(t) { var d = new Date(t); return [d.getHours(), d.getMinutes(), d.getSeconds()].map(function (n) { return ('0' + n).slice(-2); }).join(':'); }
  function debug(msg) { var d = $('debug'); d.textContent = (d.textContent + hhmmss(Date.now()) + ' ' + msg + '\n').split('\n').slice(-60).join('\n'); d.scrollTop = d.scrollHeight; }
  function toast(msg) { var t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(function () { t.hidden = true; }, 3500); }

  /* ---------- 화면 이동 ---------- */
  var STEPS = [['intro', '소개'], ['start', '처음 시작'], ['car', '차량 정보'], ['battery', '배터리 정보'], ['alerts', '알림 설정'], ['dash', '대시보드'], ['features', '기능'], ['sensors', '센서'], ['log', '알림 기록'], ['history', '측정 기록']];
  STEPS.forEach(function (s, i) { $('steps').insertAdjacentHTML('beforeend', '<li><button data-go="' + s[0] + '"><span class="n">' + (i + 1) + '</span>' + s[1] + '</button></li>'); });
  var current = '';
  function go(v) {
    if (!document.querySelector('[data-v="' + v + '"]')) v = 'intro';
    current = v;
    document.querySelectorAll('.view').forEach(function (el) { el.hidden = el.dataset.v !== v; });
    document.querySelectorAll('.steps button').forEach(function (b) { b.setAttribute('aria-current', String(b.dataset.go === v)); });
    closeDialogs();
    if (v === 'intro') { $('slides').scrollLeft = 0; syncDots(); }
    render();
    document.querySelector('[data-v="' + v + '"]').scrollTop = 0;
    try { history.replaceState(null, '', '#' + v); } catch (e) {}
  }

  /* ---------- 입력값 ---------- */
  var yr = $('year'); yr.add(new Option('고르기', ''));
  for (var y = 2026; y >= 2008; y--) yr.add(new Option(y + '년', String(y)));
  ['model', 'year'].forEach(function (id) { $(id).value = S[id]; $(id).addEventListener('input', function () { S[id] = this.value; save(); }); });
  function recommended() { return {low: S.btype === 'AGM' ? 12.2 : S.btype === 'EFB' ? 12.1 : 12.0, cut: 11.8}; }
  [['thLow', 'low'], ['thCut', 'cut']].forEach(function (p) {
    $(p[0]).value = S[p[1]];
    $(p[0]).addEventListener('change', function () {
      var n = parseFloat(this.value);
      if (!(n >= 9 && n <= 15)) { this.value = S[p[1]]; toast('9V에서 15V 사이로 적어 주세요.'); return; }
      S[p[1]] = n; save(); render();
      if (S.cut >= S.low) toast('방전 위험 기준은 낮음 기준보다 낮아야 해요.');
    });
  });
  function applyRecommended() { var r = recommended(); S.low = r.low; S.cut = r.cut; $('thLow').value = r.low; $('thCut').value = r.cut; save(); render(); }
  $('thReset').addEventListener('click', applyRecommended);
  function syncChips() {
    document.querySelectorAll('[data-group]').forEach(function (g) {
      g.querySelectorAll('.chip').forEach(function (c) { c.setAttribute('aria-pressed', String((c.dataset.val || c.textContent.trim()) === S[g.dataset.group])); });
    });
  }

  /* ---------- 측정과 판단 ---------- */
  function level(v) { if (v >= ENGINE_V) return 3; if (v < S.cut) return 2; if (v < S.low) return 1; return 0; }
  var LV = [['정상', 'var(--ok)'], ['조금 낮음', 'var(--cau)'], ['방전 위험', 'var(--dan)'], ['시동 켜짐', 'var(--eng)']];

  function alertUser(type, feature, title, body, color) {
    if (feature && S.off[feature]) return;
    var now = Date.now();
    if (sent[type] && now - sent[type] < Number(S.cool) * 1000) return;
    sent[type] = now;
    var fakeTag = mode === 'fake' ? '[' + FAKE + '] ' : '';
    S.alerts.unshift({t: now, title: fakeTag + title, body: body, color: color});
    S.alerts = S.alerts.slice(0, 200); save();
    toast(fakeTag + title + ' — ' + body);
    try { if (window.Notification && Notification.permission === 'granted') new Notification('카모니 · ' + fakeTag + title, {body: body}); } catch (e) {}
  }

  function judge(r) {
    var v = r.voltage, lv = level(v), prev = last;
    var vs = v.toFixed(2) + 'V';
    if (lv === 3) {
      if (!prev || level(prev.voltage) !== 3) alertUser('engine', 'engine', '시동 감지 ' + vs, '충전 전압이 올라왔어요. 본인이 아니라면 확인해 주세요.', 'var(--eng)');
    } else {
      if (lv === 2) alertUser('danger', 'low', '방전 위험 ' + vs, '기준 ' + S.cut + 'V 아래예요. 블랙박스 차단은 허브가 있어야 해서 지금은 직접 확인해 주세요.', 'var(--dan)');
      else if (lv === 1) alertUser('low', 'low', '배터리 낮음 ' + vs, '기준 ' + S.low + 'V 아래예요. 충전하거나 30분 이상 운전해 주세요.', 'var(--cau)');
      else if (prev && (level(prev.voltage) === 1 || level(prev.voltage) === 2)) alertUser('recover', null, '정상 회복 ' + vs, '배터리 전압이 돌아왔어요.', 'var(--ok)');
      // 주차 중 급감: 직전 값도 시동 꺼짐이어야 함 (시동 끌 때의 하락은 제외)
      if (prev && level(prev.voltage) !== 3 && prev.voltage - v >= DROP_V - 0.001) alertUser('drop', 'drop', '전압 급감', prev.voltage.toFixed(2) + 'V → ' + vs + '. 실내등이나 문을 확인해 주세요.', 'var(--cau)');
    }
    if (r.temp >= HOT) alertUser('hot', 'temp', '고온 ' + r.temp + '°C', '아이, 반려동물, 보조배터리를 두지 마세요.', 'var(--dan)');
    if (r.temp <= COLD) alertUser('cold', 'temp', '한파 ' + r.temp + '°C', '내일 시동이 어려울 수 있어요.', 'var(--eng)');
  }

  async function readOnce() {
    if (!mode) { toast('먼저 BM6를 연결하거나 가짜 BM6를 켜 주세요.'); return; }
    if (busy) return;
    busy = true; clearTimeout(timer);
    var my = session, how = mode;
    setConn((how === 'fake' ? '가짜 BM6' : 'BM6') + ' 읽는 중…', 'var(--eng)');
    try {
      var r = how === 'fake' ? await BM6.readFake(fake.v, fake.t, debug) : await BM6.readDevice(device, debug);
      if (my !== session) return;
      r.t = Date.now(); r.source = how === 'fake' ? FAKE : 'BM6';
      fails = 0;
      r.label = LV[level(r.voltage)][0];   // 측정할 때의 기준으로 판단한 상태를 남김
      judge(r); last = r;
      S.readings.push(r); S.readings = S.readings.slice(-5000); save();
      setConn(how === 'fake' ? '가짜 BM6 작동 중' : (device.name || 'BM6') + ' 감시 중', 'var(--ok)');
    } catch (e) {
      if (my !== session) return;
      fails++;
      debug('실패 ' + e.message);
      setConn('읽기 실패 ' + fails + '번: ' + e.message, 'var(--dan)');
      if (fails === 3) alertUser('lost', null, 'BM6 연결 끊김', '세 번 연속 읽지 못했어요. 거리와 다른 앱 연결을 확인해 주세요.', 'var(--dan)');
    } finally {
      busy = false;
      if (my === session && mode) timer = setTimeout(readOnce, Number(S.interval) * 1000);
      else if (mode) timer = setTimeout(readOnce, 0);
      render();
    }
  }

  function setConn(text, color) { $('connText').textContent = text; $('connDot').style.background = color; $('uState').textContent = text.replace('가짜 BM6', '데모'); }
  function start(m) { session++; mode = m; last = null; sent = {}; fails = 0; if (current !== 'dash') go('dash'); readOnce(); }
  function stop() { session++; mode = null; clearTimeout(timer); setConn('감시 멈춤', 'var(--line)'); render(); }

  $('bleConnect').addEventListener('click', async function () {
    if (!navigator.bluetooth) { toast('이 브라우저는 블루투스를 지원하지 않아요. 크롬이나 엣지에서 열어 주세요.'); return; }
    try {
      var opt = $('anyName').checked ? {acceptAllDevices: true, optionalServices: [0xfff0]} : {filters: [{namePrefix: 'BM6'}], optionalServices: [0xfff0]};
      if (DESKTOP) { $('pickList').innerHTML = ''; $('dPick').hidden = false; }
      device = await navigator.bluetooth.requestDevice(opt);
      $('dPick').hidden = true;
      debug('선택 ' + (device.name || '이름 없음'));
      start('ble');
    } catch (e) {
      $('dPick').hidden = true;
      debug('선택 안 함: ' + e.message);
      if (e.name !== 'NotFoundError') toast('블루투스 연결 실패: ' + e.message);
    }
  });
  $('fakeStart').addEventListener('click', function () { start('fake'); });
  $('uBle').addEventListener('click', function () { $('bleConnect').click(); });
  $('uDemo').addEventListener('click', function () { setFake(12.7, 24); start('fake'); });
  $('uStop').addEventListener('click', stop);
  // 데모 상황 단추: 시험 도구의 같은 단추를 눌러 줌
  $('uScen').addEventListener('click', function (e) {
    var c = e.target.closest('[data-u]'); if (!c) return;
    document.querySelector('#scen [data-s="' + c.dataset.u + '"]').click();
  });
  // 설치형 프로그램: 블루투스 기기 고르기 창
  if (DESKTOP) {
    window.carmoniDesktop.onDevices(function (list) {
      $('dPick').hidden = false;
      $('pickList').innerHTML = list.map(function (d) { return '<button class="opt" data-dev="' + esc(d.id) + '">' + esc(d.name || '이름 없음') + '<small>눌러서 연결</small></button>'; }).join('');
    });
    $('pickList').addEventListener('click', function (e) {
      var b = e.target.closest('[data-dev]'); if (!b) return;
      e.stopPropagation(); $('dPick').hidden = true; window.carmoniDesktop.choose(b.dataset.dev);
    });
    $('pickCancel').addEventListener('click', function () { $('dPick').hidden = true; window.carmoniDesktop.choose(''); });
  }
  $('readNow').addEventListener('click', readOnce);
  $('stop').addEventListener('click', stop);
  function setFake(v, t) {
    fake.v = v; if (t !== undefined) fake.t = t;
    $('fv').value = v; $('fvOut').textContent = v.toFixed(2) + 'V';
  }
  $('fv').addEventListener('input', function () { setFake(parseFloat(this.value)); });
  $('fv').addEventListener('change', function () { if (mode === 'fake') readOnce(); });
  $('scen').addEventListener('click', function (e) {
    var c = e.target.closest('[data-s]'); if (!c) return;
    if (mode !== 'fake') { toast('먼저 가짜 BM6를 켜 주세요.'); return; }
    if (c.dataset.s === 'drop') setFake(Math.max(10.5, Math.round((fake.v - 0.35) * 100) / 100));
    else { var p = c.dataset.s.split(','); setFake(parseFloat(p[0]), parseInt(p[1], 10)); }
    readOnce();
  });
  $('notiBtn').addEventListener('click', async function () {
    if (!window.Notification) { toast('이 브라우저는 알림을 지원하지 않아요.'); return; }
    var p = await Notification.requestPermission();
    toast(p === 'granted' ? '윈도우 알림을 켰어요.' : '알림이 허용되지 않았어요. 앱 화면에는 계속 표시해요.');
  });

  /* ---------- 그리기 ---------- */
  var FEATS = [
    {id: 'low', name: '배터리 낮음·방전 위험 경고', sens: '전압'},
    {id: 'engine', name: '시동 감지', sens: '충전 전압 13.2V 이상'},
    {id: 'drop', name: '등 켜 둠·문 열림 의심', sens: '주차 중 전압 0.3V 이상 급감'},
    {id: 'temp', name: '고온·한파 경고', sens: 'BM6 온도 (60°C 이상, -15°C 이하)'},
    {name: '블랙박스 자동 차단', sens: '전원 차단 장치', na: '허브 필요'},
    {name: '주차 중 충격 알림', sens: '흔들림 센서', na: '준비 중'},
    {name: '사진 요청', sens: '카메라', na: '준비 중'},
    {name: '원격 알림', sens: '통신망', na: '준비 중'}
  ];
  var LATER = [['온도 센서', '실내·배터리 옆 온도'], ['진동 센서', '차체의 작은 충격'], ['문 열림 센서', '문·트렁크·보닛'], ['침수 센서', '바닥에 물이 들어옴'], ['사람·동물 감지 센서', '남은 아이·반려동물'], ['연기·가스 센서', '타는 냄새'], ['일산화탄소 센서', '차박 중 독가스'], ['카메라', '사진 요청']];
  function row(color, name, sub, right) { return '<div class="srow"><span class="dot" style="background:' + color + '"></span><div>' + name + '<small>' + sub + '</small></div><span class="r">' + (right || '') + '</span></div>'; }

  function render() {
    syncChips();
    var r = recommended();
    $('recommend').innerHTML = '<b>추천 기준 ' + r.low.toFixed(1) + 'V / ' + r.cut.toFixed(1) + 'V</b><br>' + esc(S.btype === '모르겠어요' ? '일반' : S.btype) + ' ' + esc(S.cap) + ' 배터리 기준이에요.';
    $('carName').textContent = ((S.maker + ' ' + S.model).trim()) || '내 차';
    var w = $('watch'); w.textContent = mode === 'fake' ? (USER ? '● 데모' : '● 가짜 BM6') : mode === 'ble' ? (fails ? '● 연결 확인' : '● 감시 중') : '○ 연결 안 됨';
    w.style.color = mode ? (fails ? 'var(--dan)' : mode === 'fake' ? 'var(--cau)' : 'var(--ok)') : '';

    var lo = 11, hi = 15;
    function pct(v) { return (Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo) * 100; }
    var zones = [[lo, S.cut, 'var(--dan)'], [S.cut, S.low, 'var(--cau)'], [S.low, ENGINE_V, 'var(--ok)'], [ENGINE_V, hi, 'var(--eng)']];
    var h = zones.map(function (z) { return '<div class="z" style="left:' + pct(z[0]) + '%;width:' + Math.max(0, pct(z[1]) - pct(z[0])) + '%;background:' + z[2] + '"></div>'; }).join('');
    var shown = last || S.readings[S.readings.length - 1];
    if (shown) {
      var lv = level(shown.voltage);
      h += '<div class="fill" style="width:' + pct(shown.voltage) + '%;background:' + LV[lv][1] + '"></div><div class="mk" style="left:' + pct(shown.voltage) + '%"></div>';
      $('dV').textContent = shown.voltage.toFixed(2);
      $('dState').textContent = LV[lv][0]; $('dState').style.color = LV[lv][1];
      $('dSub').textContent = '충전량 ' + shown.soc + '%, ' + shown.temp + '°C, ' + hhmmss(shown.t) + (shown.source !== 'BM6' ? ' (' + shown.source + ')' : '') + (last ? '' : ' (지난 기록)');
    } else {
      $('dV').textContent = '--.--'; $('dState').textContent = '측정 전'; $('dState').style.color = ''; $('dSub').textContent = 'BM6를 연결해 주세요';
    }
    var ticks = [S.cut, S.low, ENGINE_V].filter(function (x, i, a) { return i === 0 || Math.abs(x - a[i - 1]) >= 0.3; });
    ticks.forEach(function (x) { h += '<span class="tk" style="left:' + pct(x) + '%">' + x.toFixed(1) + '</span>'; });
    $('vbar').innerHTML = h;

    var on = FEATS.filter(function (f) { return f.id && !S.off[f.id]; }).length;
    $('fSum').textContent = on + '개 켜짐'; $('fCount').textContent = on + '개 켜짐';
    var issues = [];
    if (last) { var l = level(last.voltage); if (l) issues.push(LV[l][0]); if (last.temp >= HOT) issues.push('고온'); if (last.temp <= COLD) issues.push('한파'); }
    $('fAlert').textContent = !last ? '측정 전' : issues.length ? '⚠ ' + issues.join(', ') : '이상 없음';
    $('fAlert').style.color = issues.length ? 'var(--cau)' : '';
    $('sSum').textContent = (mode ? 1 : 0) + '개 연결';
    $('sSub').textContent = mode === 'fake' ? (USER ? '데모' : '가짜 BM6') : 'BM6';
    $('uBle').hidden = mode === 'ble'; $('uDemo').hidden = !!mode; $('uStop').hidden = !mode; $('uScen').hidden = mode !== 'fake';
    $('dHint').innerHTML = mode ? '<b>' + (Number(S.interval) < 60 ? S.interval + '초' : S.interval / 60 + '분') + '마다 읽어요.</b><br>이 창을 닫거나 PC가 절전되면 감시가 멈춰요.' : USER ? '<b>시작하기</b><br>BM6 연결하기를 누르세요. 기기가 없으면 데모 보기로 둘러볼 수 있어요.' : '<b>시험 시작</b><br>오른쪽 <b>시험 도구</b>에서 BM6 연결하기 또는 가짜 BM6 켜기를 눌러 주세요.';

    $('featList').innerHTML = FEATS.map(function (f) {
      if (!f.id) return row('var(--line)', f.name, f.sens, '<span style="color:var(--muted)">' + f.na + '</span>');
      return row(S.off[f.id] ? 'var(--line)' : 'var(--ok)', f.name, f.sens, '<button class="tg" role="switch" aria-label="' + f.name + '" aria-checked="' + !S.off[f.id] + '" data-tg="' + f.id + '"></button>');
    }).join('');
    $('sensNow').innerHTML = row(mode ? 'var(--ok)' : 'var(--line)', mode === 'fake' ? '가짜 BM6' : 'BM6 배터리 측정기', '전압·충전량·온도', last ? last.voltage.toFixed(2) + 'V · ' + last.temp + '°' : '연결 안 됨');
    $('sensLater').innerHTML = LATER.map(function (s) { return row('var(--line)', s[0], s[1], '<span style="color:var(--muted)">허브 필요</span>'); }).join('');

    $('logList').innerHTML = S.alerts.length ? S.alerts.map(function (a) {
      return '<div class="alert" style="border-color:' + esc(a.color) + '"><b>' + hhmmss(a.t) + ' ' + esc(a.title) + '</b>' + esc(a.body) + '</div>';
    }).join('') : '<p class="sub" style="margin-top:20px">아직 알림이 없어요.</p>';

    if (current === 'history') {
      $('hCount').textContent = S.readings.length + '건';
      var pts = S.readings.slice(-120);
      if (pts.length > 1) {
        var xy = pts.map(function (p, i) { return (i / (pts.length - 1) * 320).toFixed(1) + ',' + (140 - pct(p.voltage) * 1.3).toFixed(1); }).join(' ');
        var yl = function (v, c) { var y = (140 - pct(v) * 1.3).toFixed(1); return '<line x1="0" x2="320" y1="' + y + '" y2="' + y + '" stroke="' + c + '" stroke-dasharray="4 3" opacity=".6"/>'; };
        $('chart').innerHTML = '<svg viewBox="0 0 320 150" preserveAspectRatio="none" role="img" aria-label="전압 변화">' + yl(S.low, '#F0A83A') + yl(S.cut, '#E2484F') + '<polyline points="' + xy + '" fill="none" stroke="#43B8A6" stroke-width="2"/></svg>';
      } else $('chart').innerHTML = '';
      $('hList').innerHTML = S.readings.slice(-50).reverse().map(function (p) { return row(LV[level(p.voltage)][1], p.voltage.toFixed(2) + 'V', hhmmss(p.t) + ' · ' + p.source, p.soc + '% · ' + p.temp + '°'); }).join('') || '<p class="sub" style="margin-top:20px">아직 측정값이 없어요.</p>';
    }
  }

  $('logClear').addEventListener('click', function () { if (confirm('알림 기록을 모두 지울까요?')) { S.alerts = []; save(); render(); } });
  $('hClear').addEventListener('click', function () { if (confirm('측정 기록을 모두 지울까요?')) { S.readings = []; save(); render(); } });
  $('csv').addEventListener('click', function () {
    if (!S.readings.length) { toast('저장할 측정값이 없어요.'); return; }
    var two = function (n) { return ('0' + n).slice(-2); };
    var stamp = function (t) { var d = new Date(t); return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + ' ' + hhmmss(t); };
    var text = '﻿시간,전압,충전량,온도,상태,출처\n' + S.readings.map(function (p) { return [stamp(p.t), p.voltage.toFixed(2), p.soc, p.temp, p.label || LV[level(p.voltage)][0], p.source].join(','); }).join('\n');
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], {type: 'text/csv'}));
    a.download = 'carmoni_측정기록.csv'; a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  });

  document.addEventListener('click', function (e) {
    var g = e.target.closest('[data-go]'); if (g) { go(g.dataset.go); return; }
    var tg = e.target.closest('[data-tg]'); if (tg) { S.off[tg.dataset.tg] = !S.off[tg.dataset.tg]; save(); render(); return; }
    var o = e.target.closest('.opt'); if (o) { startCount(o.dataset.num); return; }
    if (e.target.closest('[data-close]')) { closeDialogs(); return; }
    var c = e.target.closest('.chip'); if (!c) return;
    var grp = c.parentElement.dataset.group; if (!grp) return;
    S[grp] = c.dataset.val || c.textContent.trim(); save();
    if (grp === 'btype') applyRecommended();
    if (grp === 'interval' && mode && !busy) { clearTimeout(timer); timer = setTimeout(readOnce, Number(S.interval) * 1000); }
    render();
  });

  /* ---------- 긴급 신고 (시험판은 실제로 보내지 않음) ---------- */
  var sos = $('sos'), raf = 0, holdStart = 0, cTimer = null;
  function holdEnd() { cancelAnimationFrame(raf); clearInterval(holdEnd.t); $('sosFill').style.width = '0'; $('sosT').textContent = '긴급 신고'; $('sosS').textContent = '112 · 119, 3초 길게 누르기'; }
  function holdBegin(e) {
    if (e) e.preventDefault(); holdEnd(); holdStart = Date.now();
    holdEnd.t = setInterval(function () {
      var p = Math.min(1, (Date.now() - holdStart) / 3000);
      $('sosFill').style.width = (p * 100) + '%'; $('sosT').textContent = '계속 누르세요'; $('sosS').textContent = Math.ceil(3 - p * 3) + '초';
      if (p >= 1) { holdEnd(); $('dChoose').hidden = false; }
    }, 50);
  }
  sos.addEventListener('pointerdown', holdBegin);
  ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (ev) { sos.addEventListener(ev, holdEnd); });
  sos.addEventListener('keydown', function (e) { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) holdBegin(e); });
  sos.addEventListener('keyup', function (e) { if (e.key === ' ' || e.key === 'Enter') holdEnd(); });
  function startCount(num) {
    $('dChoose').hidden = true; $('dCount').hidden = false; $('cTitle').textContent = num + ' 신고';
    $('cBody').textContent = '보낼 내용 예시: 차량 비상버튼 신고, 현재 위치, ' + (((S.maker + ' ' + S.model).trim()) || '내 차');
    var left = 10;
    function done() { closeDialogs(); toast('PC 시험판이라 실제 신고 문자나 전화는 나가지 않아요.'); }
    function upd() { $('cNum').textContent = left; $('cText').textContent = left + '초 뒤 ' + num + ' 신고를 진행해요. 잘못 눌렀으면 취소하세요.'; }
    upd(); clearInterval(cTimer);
    cTimer = setInterval(function () { left--; if (left <= 0) done(); else upd(); }, 1000);
    $('cNow').onclick = done;
  }
  function closeDialogs() { clearInterval(cTimer); $('dChoose').hidden = true; $('dCount').hidden = true; }

  /* ---------- 소개 화면 ---------- */
  var slides = $('slides');
  function slideIdx() { return Math.round(slides.scrollLeft / (slides.clientWidth || 1)); }
  function syncDots() { var i = slideIdx(); document.querySelectorAll('#dots i').forEach(function (d, k) { d.className = k === i ? 'on' : ''; }); $('introNext').textContent = i >= 3 ? '시작하기' : '다음'; }
  slides.addEventListener('scroll', syncDots);
  $('introNext').addEventListener('click', function () { var i = slideIdx(); if (i >= 3) { go('start'); return; } slides.scrollTo({left: (i + 1) * slides.clientWidth, behavior: 'smooth'}); });

  go((location.hash || '').slice(1) || (S.readings.length ? 'dash' : 'intro'));
})();
