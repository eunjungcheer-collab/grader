window.APP_BUILD = '202612201800';
// ── 새 버전 자동 적용: 켤 때마다 build.txt(캐시 없이)와 비교해 다르면 저장본을 비우고 한 번 새로고침 ──
// 화면을 오래 켜 둔 채로 있어도, 다른 앱에 갔다 돌아올 때(2분 이상 지났으면) 다시 확인해서 새 버전이 있으면 아래에 「새로고침」 안내를 띄운다 (작업 중인 화면을 마음대로 새로고침하지는 않는다)
(function () {
  try {
    if (window.self !== window.top) return;
    var wipe = function (t, then) {
      var jobs = [];
      if (window.caches && caches.keys) jobs.push(caches.keys().then(function (ks) { return Promise.all(ks.map(function (x) { return caches.delete(x); })); }));
      if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) jobs.push(navigator.serviceWorker.getRegistrations().then(function (rs) { return Promise.all(rs.map(function (x) { return x.update(); })); }));
      var done = function () { var u = new URL(location.href); u.searchParams.set('_v', t); location.replace(u.toString()); };
      Promise.all(jobs).then(done, done);
    };
    var banner = function (t) {
      if (document.getElementById('newver-bar')) return;
      var d = document.createElement('div'); d.id = 'newver-bar';
      d.style.cssText = 'position:fixed;left:8px;right:8px;bottom:8px;z-index:99998;background:#0e1e5b;color:#fff;border-radius:12px;padding:10px 12px;display:flex;gap:10px;align-items:center;flex-wrap:wrap;box-shadow:0 4px 18px rgba(0,0,0,.3);font-size:14px;';
      d.innerHTML = '<span style="flex:1;min-width:180px;">🔄 새 버전(' + t + ')이 나왔어요. 지금 화면은 옛 버전(' + window.APP_BUILD + ')이에요.</span><button type="button" id="newver-go" style="border:0;border-radius:8px;padding:8px 12px;font-weight:700;background:#ffd24a;color:#222;">지금 새로고침</button><button type="button" id="newver-x" style="border:0;background:transparent;color:#fff;font-size:18px;">✕</button>';
      document.body.appendChild(d);
      document.getElementById('newver-go').onclick = function () { wipe(t); };
      document.getElementById('newver-x').onclick = function () { d.remove(); };
    };
    var lastCheck = 0;
    var check = function (auto) {
      lastCheck = Date.now();
      fetch('build.txt?t=' + Date.now(), { cache: 'no-store' }).then(function (r) { return r.ok ? r.text() : ''; }).then(function (t) {
        t = (t || '').trim(); if (!/^\d{12}$/.test(t) || t === window.APP_BUILD) return;
        var k = 'upd_try_' + t;
        if (auto && !sessionStorage.getItem(k)) { sessionStorage.setItem(k, '1'); wipe(t); return; }
        var show = function () { if (document.body) banner(t); else document.addEventListener('DOMContentLoaded', function () { banner(t); }); };
        show();
      }).catch(function () {});
    };
    check(true);
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible' && Date.now() - lastCheck > 120000) check(false); });
  } catch (e) {}
})();
function renderHeader(opts) {
  if (window.self !== window.top) { const st = document.createElement('style'); st.textContent = '.topbar,.backlink{display:none!important}.wrap{padding-top:6px!important}'; document.head.appendChild(st); }   // 학습 분석 탭 안에 들어가 있을 때는 머리글을 숨긴다
  const isLoggedIn = !!getTeacherPassword();
  const authHtml = isLoggedIn ? `
    <div class="topbar-auth">
      <a href="teacher_change_password.html" class="logout-link">비밀번호 변경</a>
      <span class="topbar-divider">|</span>
      <a href="#" id="logout-link" class="logout-link">로그아웃</a>
    </div>` : '';

  // 뒤로 버튼: 홈·로그인 화면에는 없다. 화면이 안쪽 단계(예: 시험지 하나를 연 상태)면 그 화면이 먼저 목록으로 돌아가고, 아니면 직전 화면으로, 직전 화면이 없으면 홈으로 간다
  const here = (location.pathname.split('/').pop() || 'index.html').toLowerCase();
  const backHtml = (here === 'index.html' || here === 'teacher_login.html' || here === 'student_app.html' || here.indexOf('student_') === 0) ? '' : '<a href="index.html" id="nav-home" class="nav-back">🏠 홈</a>';
  document.body.insertAdjacentHTML('afterbegin', `
    <div class="wrap${opts && opts.wide ? ' wide' : ''}${opts && opts.wider ? ' wider' : ''}">
      <header class="topbar">
        <div class="topbar-inner">
          <div style="display:flex; align-items:center; gap:8px; min-width:0;">${backHtml}<span style="min-width:0;"><a href="index.html" class="brand">📝 자동채점 시스템</a><span style="font-size:10px; color:#9CA3AF; margin-left:6px;">v${window.APP_BUILD}</span></span></div>
          ${authHtml}
        </div>
      </header>
      <main id="main-content"></main>
    </div>
  `);

  // 위쪽 머리글에는 「홈」, 화면 안의 「← 홈으로」 자리는 「← 뒤로」로 바꾼다 (안쪽 단계면 그 화면이 먼저 닫히고, 아니면 직전 화면으로, 없으면 홈으로)
  const goBackNav = function (e) {
    e.preventDefault();
    if (!document.dispatchEvent(new Event('app:back', { cancelable: true }))) return;
    if (window.APP_BACK_TO) { location.href = window.APP_BACK_TO; return; }
    let sameSite = false; try { sameSite = !!document.referrer && new URL(document.referrer).origin === location.origin; } catch (err) {}
    if (window.history.length > 1 && sameSite) history.back(); else location.href = 'index.html';
  };
  const wireBack = function () {
    document.querySelectorAll('.backlink a[href="index.html"]').forEach(function (a) { a.textContent = '← 뒤로'; a.id = 'nav-back'; a.addEventListener('click', goBackNav); });
  };
  if (document.querySelector('.backlink')) wireBack(); else document.addEventListener('DOMContentLoaded', wireBack);
  const logoutLink = document.getElementById('logout-link');
  if (logoutLink) {
    logoutLink.addEventListener('click', function (e) {
      e.preventDefault();
      clearTeacherLogin();
      location.href = 'teacher_login.html';
    });
  }

  // 페이지 본문(<body> 안에 미리 넣어둔 template#page-content)을 main으로 옮긴다.
  const tpl = document.getElementById('page-content');
  if (tpl) {
    document.getElementById('main-content').appendChild(tpl.content.cloneNode(true));
    tpl.remove();
  }
}


// 자동 등록이 끝나고 넘어온 화면 위쪽에 결과 요약을 띄운다 (닫기 전까지 남아 있다)
document.addEventListener('DOMContentLoaded', () => {
  let raw = null; try { raw = sessionStorage.getItem('autoRegSummary'); if (raw) sessionStorage.removeItem('autoRegSummary'); } catch (e) {}
  if (!raw) return;
  let d; try { d = JSON.parse(raw); } catch (e) { return; }
  const esc = v => String(v).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed; top:56px; left:50%; transform:translateX(-50%); width:min(680px, 94vw); max-height:70vh; overflow:auto; z-index:9999; background:#fff; border:2px solid #0B1F5C; border-radius:12px; padding:14px 16px; box-shadow:0 8px 30px rgba(0,0,0,.25); font-size:14px; line-height:1.6;';
  const list = (t, arr, col) => arr && arr.length ? '<div style="margin-top:8px;"><b style="color:' + col + ';">' + t + '</b><br>' + arr.map(esc).join('<br>') + '</div>' : '';
  box.innerHTML = '<div style="display:flex; justify-content:space-between; align-items:center;"><b style="font-size:16px;">⚡ 자동 등록이 끝났어요</b><button type="button" style="border:0; background:none; font-size:20px; cursor:pointer;">✕</button></div>' +
    '<div style="margin-top:6px;">✅ ' + (d.ok || 0) + '개 등록' + ((d.skipped || []).length ? ' · ⏭ ' + d.skipped.length + '개 건너뜀' : '') + ((d.stuck || []).length ? ' · ⚠️ ' + d.stuck.length + '개 직접 확인 필요' : '') + '</div>' +
    (d.unassigned ? '<div style="margin-top:6px;">📂 단원을 못 정한 문항 <b>' + d.unassigned + '개</b> — 아래 화면에 그 문항만 모아 두었어요. 단원을 골라 주세요.</div>' : '') +
    list('직접 확인 필요 (이 파일들만 다시 올려 정답을 채워 주세요)', d.stuck, '#C1392B') + list('건너뜀', d.skipped, '#6B7280') + list('알림', d.notes, '#B45309');
  box.querySelector('button').addEventListener('click', () => box.remove());
  document.body.appendChild(box);
});

// 스마트폰 홈 화면 아이콘의 숫자 배지 (홈 화면에 추가한 앱에서만 보여요). n=0이면 지운다.
function setAppBadgeCount(n) {
  try {
    if (n > 0 && navigator.setAppBadge) navigator.setAppBadge(n).catch(function () {});
    else if (navigator.clearAppBadge) navigator.clearAppBadge().catch(function () {});
  } catch (e) {}
}
