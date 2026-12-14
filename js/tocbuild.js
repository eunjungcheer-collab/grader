// 교재 합본의 목차 쪽을 만드는 공용 코드 (교재 등록 화면·교재 관리 화면이 같이 쓴다)
// PDF 안에서 누르면 다른 쪽으로 가는 링크 (rect = [왼쪽, 아래, 오른쪽, 위], PDF 좌표)
function addPageLink(pdf, fromIdx, rect, toIdx) {
  if (toIdx == null || toIdx < 0 || toIdx >= pdf.getPageCount() || fromIdx < 0 || fromIdx >= pdf.getPageCount()) return;
  const target = pdf.getPage(toIdx), page = pdf.getPage(fromIdx);
  const annot = pdf.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: rect, Border: [0, 0, 0], Dest: [target.ref, PDFLib.PDFName.of('Fit')] });
  page.node.addAnnot(pdf.context.register(annot));
}
// 목차가 없는 교재: 표지 바로 뒤(표지가 없으면 맨 앞)에 목차 쪽을 새로 만들어 끼운다 (단원 이름 · 문제 쪽 · 정답 쪽). 끼운 쪽 수를 돌려준다.
// at = 목차를 끼울 자리(0이면 맨 앞, 1이면 표지 뒤). 끼운 자리 뒤의 쪽 번호만 nIns만큼 밀린다.
function gradeMain(bookName) {
  if ($('new-cover') && $('new-cover').checked && $('cover-color') && COVER_COLORS[$('cover-color').value]) return COVER_COLORS[$('cover-color').value][0];
  return /중\s*1/.test(bookName) ? '#E4566D' : /중\s*2/.test(bookName) ? '#2F7BC0' : /중\s*3/.test(bookName) ? '#7A55C2' : /고\s*1|공통|통합/.test(bookName) ? '#139186' : '#0B1F5C';
}
async function insertGeneratedToc(pdf, secs, bookName, pos, withAns, at, posEnd, stu, fitPages) {
  posEnd = posEnd || ((sec, which) => pos(sec[which]));
  at = at || 0;
  const ref = pdf.getPage(0).getSize(), W = ref.width, H = ref.height;
  const main = gradeMain(bookName);
  // 단원별로 묶는다 (교재 목차와 같은 모양: 단원 띠 + 소단원 줄)
  const groups = []; let lastU = null; const uinfo = unitInfoFor(secs);
  secs.slice().sort((a, b) => a.order - b.order).forEach(sec => {
    const ui = uinfo(sec), ukey = ui.no + '|' + ui.name;
    if (ukey !== lastU) { lastU = ukey; groups.push({ unit: ui.no, name: ui.name, secs: [] }); }
    groups[groups.length - 1].secs.push(sec);
  });
  let ROW = 25, BAN = 30, GAP = 22; const TOP = 124, BOTTOM = H - 64;
  // 쪽 나누기 (단원 띠가 쪽 맨 아래에 혼자 남지 않게). fitPages가 있으면(이미 만든 합본의 목차 쪽 수를 그대로 지켜야 할 때) 줄 높이를 줄여서 그 쪽 수 안에 맞춘다
  const paginate = () => {
    const items = []; groups.forEach((gp, gi) => { items.push({ ban: gp, h: BAN + 12, gap: gi ? GAP : 0 }); gp.secs.forEach(sec => items.push({ sec: sec, h: ROW, gap: 0 })); });
    const pgs = []; let cur = [], used = 0;
    items.forEach((it, k) => {
      const need = it.h + (cur.length ? it.gap : 0) + (it.ban ? ROW : 0);
      if (cur.length && TOP + used + need > BOTTOM) { pgs.push(cur); cur = []; used = 0; }
      used += it.h + (cur.length ? it.gap : 0); cur.push(it);
    });
    if (cur.length) pgs.push(cur);
    return pgs;
  };
  let pages = paginate();
  if (fitPages) { while (pages.length > fitPages && ROW > 11) { ROW -= 1; GAP = Math.max(5, GAP - 1); BAN = Math.max(18, BAN - 0.5); pages = paginate(); } }
  const nIns = Math.max(1, pages.length);
  const shift = p => p + (p > at ? nIns : 0); // 목차가 끼워진 뒤의 실제 쪽 번호
  const sp = p => { const b = stu ? stu.pos(p) : 0; return b > 0 ? (stu.final ? b : shift(b)) : 0; };      // 강사용 합본에만: 같은 문제 쪽이 학생용 합본에서는 몇 쪽인지
  const links = [];
  const FONT = '"Noto Sans KR","Malgun Gothic","Apple SD Gothic Neo",sans-serif', K = 3;
  const qRight = W - 120, aRight = W - 54, L = 54;
  for (let pi = 0; pi < nIns; pi++) {
    const cv = document.createElement('canvas'); cv.width = Math.round(W * K); cv.height = Math.round(H * K);
    const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.scale(K, K); g.textBaseline = 'middle';
    g.fillStyle = '#1B1B2B'; g.font = '800 30px ' + FONT; g.textAlign = 'left'; g.fillText('목 차', L, 66);
    const tw = g.measureText('목 차').width;
    g.fillStyle = '#7A4A55'; g.font = '500 10px ' + FONT; g.fillText((stu ? '강사용 쪽 번호 기준 · 파란 「학생」은 학생 교재 쪽 번호' : '문제편 → 정답편 순서 · 쪽수는 각 쪽 오른쪽 아래 번호 기준') + (nIns > 1 ? ' (' + (pi + 1) + '/' + nIns + ')' : ''), L + tw + 10, 70);
    g.fillStyle = '#6B6070'; g.font = '700 9.5px ' + FONT; g.textAlign = 'right'; g.fillText('문제', qRight, 112); g.fillText('정답·해설', aRight, 112);
    let y = TOP;
    pages[pi].forEach((it, k) => {
      if (k && it.gap) y += it.gap;
      if (it.ban) {
        const gp = it.ban, qs = gp.secs.map(s => pos(s.qa)).concat(gp.secs.map(s => posEnd(s, 'qb'))).filter(n => n > 0), as = gp.secs.filter(s => pos(s.aa) > 0);
        g.fillStyle = main; g.beginPath(); g.roundRect(L, y, W - L * 2, BAN, 9); g.fill();
        g.fillStyle = '#fff'; g.font = '800 13.5px ' + FONT; g.textAlign = 'left'; g.fillText(toRoman(gp.unit) + '단원 ' + gp.name, L + 12, y + BAN / 2 + 0.5);
        g.font = '700 9.5px ' + FONT; g.textAlign = 'right';
        const rng = '문제 ' + shift(Math.min.apply(null, qs)) + '~' + shift(Math.max.apply(null, qs)) + '쪽' + (as.length ? '  ·  정답 ' + shift(Math.min.apply(null, as.map(s => pos(s.aa)))) + '~' + shift(Math.max.apply(null, as.map(s => posEnd(s, 'ab')))) + '쪽' : '');
        g.fillText(rng, W - L - 12, y + BAN / 2 + 0.5);
        links.push({ from: at + pi, rect: [L, H - (y + BAN), W - L, H - y], to: shift(Math.min.apply(null, qs)) - 1 });
        y += BAN + 12; return;
      }
      const sec = it.sec, cy = y + ROW / 2;
      g.textAlign = 'left'; g.fillStyle = '#6B6070'; g.font = '500 8.5px ' + FONT; g.fillText(sec.tag || '', L + 4, cy);
      let nm = sec.name; g.fillStyle = '#16161F'; g.font = '600 11.5px ' + FONT; const maxW = qRight - 70 - (L + 70) - (stu ? 70 : 0);
      while (g.measureText(nm).width > maxW && nm.length > 6) nm = nm.slice(0, -2);
      g.fillText(nm, L + 70, cy);
      const nameEnd = L + 70 + g.measureText(nm).width + 8;
      const qStr = shift(pos(sec.qa)) + '~' + shift(posEnd(sec, 'qb')), hasA = pos(sec.aa) > 0, aStr = hasA ? shift(pos(sec.aa)) + '~' + shift(posEnd(sec, 'ab')) : '';
      g.font = '800 12px ' + FONT; const qw = g.measureText(qStr).width;
      let stStr = '';
      if (stu) { const a1 = sp(sec.qa), b1 = sp(sec.qb); if (a1) stStr = '학생 ' + a1 + (b1 && b1 !== a1 ? '~' + b1 : ''); }
      let dotEnd = qRight - qw - 5;
      if (stStr) { g.font = '700 9.5px ' + FONT; const sw = g.measureText(stStr).width; g.textAlign = 'right'; g.fillStyle = '#2F5DA8'; g.fillText(stStr, qRight - qw - 12, cy); dotEnd = qRight - qw - 12 - sw - 4; }
      g.save(); g.strokeStyle = '#7A7480'; g.lineWidth = 1.1; g.lineCap = 'round'; g.setLineDash([0.1, 2.9]); g.beginPath(); g.moveTo(nameEnd, cy + 4); g.lineTo(Math.max(nameEnd + 6, dotEnd), cy + 4); g.stroke(); g.restore();
      g.textAlign = 'right'; g.font = '800 12px ' + FONT; g.fillStyle = '#16161F'; g.fillText(qStr, qRight, cy);
      if (hasA) { g.fillStyle = '#D6283C'; g.fillText(aStr, aRight, cy); }
      const yTop = H - y, yBot = H - (y + ROW);
      links.push({ from: at + pi, rect: [L, yBot, hasA ? qRight + 6 : W - L, yTop], to: shift(pos(sec.qa)) - 1 });
      if (hasA) links.push({ from: at + pi, rect: [qRight + 6, yBot, W - L + 6, yTop], to: shift(pos(sec.aa)) - 1 });
      y += ROW;
    });
    const img = await pdf.embedPng(await (await fetch(cv.toDataURL('image/png'))).arrayBuffer().then(b => new Uint8Array(b)));
    const page = pdf.insertPage(at + pi, [W, H]); page.drawImage(img, { x: 0, y: 0, width: W, height: H });
  }
  links.forEach(l => addPageLink(pdf, l.from, l.rect, l.to));
  return nIns;
}
