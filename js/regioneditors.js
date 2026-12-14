// 영역 조정(문제 영역)·답안 영역 고르기 창 — 시험지 등록 화면(teacher_new.html)과 정답 검수 화면(answer_check.html)이 함께 쓴다
// 사용: openCropEditor(x, 번호, 끝났을 때(nums)), openAnswerPicker(x, 번호, 끝났을 때(번호, 그림주소))
// x.fr.contentWindow 는 eval('scanned'|'pdfInfo'|'rcBankQ'|'thumbOf'|'rcClear()')·BankCore·document 를 가진 객체여야 한다 (등록 화면은 숨은 시험지 창, 검수 화면은 같은 모양의 간이 객체)
// 영역 조정 창에서 번호 이름: 서술형으로 지정한 번호는 「서1」「서2」, 나머지는 「25번」 (정답 칸의 표시와 같게)
function edLab(num) { const e = window.__edEssay || [], i = e.indexOf(num); return i >= 0 ? '서' + (i + 1) : num + '번'; }
async function openCropEditor(x, startNum, onDone) {
  const w = x.fr && x.fr.contentWindow; if (!w) { alert('이 시험지 창이 닫혔어요. 다시 올려 주세요.'); return; }
  let sc, info; try { sc = w.eval('scanned'); info = w.eval('pdfInfo'); } catch (e) { alert('시험지 정보를 불러오지 못했어요.'); return; }
  const qs = sc.questions.slice().sort((a, b) => a.num - b.num); if (!qs.length) return;
  let touchedNew = 0;
  const SCALE = 1.4, wr = {};      // wr[번호] = { rect, extra:[{page,rect}] } — 고친 문항만 복사본을 만든다
  const get = q => wr[q.num] || { rect: q.rect, extra: q.extra || [], page: q.page };
  const edit = q => wr[q.num] || (wr[q.num] = { page: q.page, rect: q.rect.slice(), extra: (q.extra || []).map(e => ({ page: e.page, rect: e.rect.slice() })) });
  if (startNum && !qs.some(q => q.num === startNum) && confirm(startNum + '번 문항의 위치를 이 PDF에서 찾지 못했어요.\n\n[확인] 직접 영역을 그려서 이 문항을 추가해요 (바로 열려요)\n[취소] 다른 방법: 번호 찾기를 다시 해 봐요')) {
    // 인식 못 한 문항: 앞 문항 바로 아래에 기본 네모를 만들어 두고, 선생님이 끌어서 맞춘다
    try {
      const prev = qs.filter(q => q.num < startNum).pop() || null, pg = prev ? prev.page : 1;
      const vp = (await info.doc.getPage(pg)).getViewport({ scale: 1 }), W = vp.width, H = vp.height;
      let rect;
      if (prev && prev.rect) { const hh = Math.max(120, prev.rect[3] - prev.rect[1]), t = Math.min(prev.rect[3], H - 140); rect = [prev.rect[0], t, prev.rect[2], Math.min(H - 10, t + hh)]; }
      else rect = [30, 60, W - 30, Math.min(H - 10, 320)];
      const nq = { num: startNum, page: pg, rect: rect, text: '', written: false, top: rect[1], bottom: rect[3], x: rect[0], mr: rect[0] + 30, numRect: null, manual: true };
      sc.questions.push(nq); qs.push(nq); qs.sort((a, b) => a.num - b.num); touchedNew = nq.num;
    } catch (e) { alert('문항을 추가하지 못했어요: ' + (e.message || e)); return; }
  }
  if (startNum && !qs.some(q => q.num === startNum)) {
    alert(startNum + '번 문항의 위치를 이 PDF에서 자동으로 찾지 못했어요.\n\n영역 조정을 빨리 열려고 번호 찾기를 일부만 했어요. 이 창을 닫고 「영역 조정」을 다시 누르면, 이번에는 시간이 더 걸려도 끝까지 찾아서 열어요.');
    try { const ex = x.exam; if (ex) { EDCTX.delete(ex); ex.edFull = true; } if (x.fr) x.fr.remove(); } catch (e) {}
    return;
  }
  let cur = qs.find(q => q.num === startNum) || qs[0], view = cur.page, drawing = false;
  const nPages = info.doc.numPages;
  const ov = document.createElement('div'); ov.style.cssText = 'position:fixed; inset:0; z-index:10000; background:#fff; display:flex; flex-direction:column;';
  ov.innerHTML = '<div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap; padding:8px 12px; border-bottom:1px solid #cbd5e1; background:#F1F5F9;"><b>✂ 문항 영역 조정</b><button type="button" class="btn outline cr-prev" style="padding:4px 12px;">◀ 이전 문항</button><b class="cr-n" style="min-width:56px; text-align:center;"></b><button type="button" class="btn outline cr-next" style="padding:4px 12px;">다음 문항 ▶</button><span style="border-left:1px solid #94A3B8; height:24px;"></span><button type="button" class="btn outline cr-pp" style="padding:4px 10px;">◀ 앞 쪽</button><b class="cr-pg" style="min-width:52px; text-align:center;"></b><button type="button" class="btn outline cr-pn" style="padding:4px 10px;">다음 쪽 ▶</button><button type="button" class="btn outline cr-redraw" style="padding:4px 12px; border-color:#C1392B; color:#C1392B;" title="잘못 잡힌 빨간 네모를 지우고, 문제 위치에 직접 새로 그려요">🖍 빨간 네모 새로 그리기</button><button type="button" class="btn outline cr-add" style="padding:4px 12px; border-color:#EA580C; color:#C2410C;">＋ 이어지는 부분 추가</button><span class="cr-msg hint" style="margin:0;"></span><button type="button" class="btn primary cr-ok" style="padding:6px 18px;">적용</button><button type="button" class="btn outline cr-close" style="padding:6px 16px;">닫기</button></div><div class="hint cr-help" style="margin:0; padding:5px 12px; background:#FFFBEB; border-bottom:1px solid #FDE68A;"></div><div class="cr-body" style="flex:1; overflow:auto; background:#E2E8F0; padding:10px;"><div class="cr-wrap" style="position:relative; margin:0 auto; width:fit-content;"><canvas class="cr-cv" style="display:block; background:#fff;"></canvas><div class="cr-layer" style="position:absolute; left:0; top:0; right:0; bottom:0;"></div></div></div>';
  document.body.appendChild(ov); document.body.style.overflow = 'hidden';
  const cv = ov.querySelector('.cr-cv'), layer = ov.querySelector('.cr-layer'), msg = ov.querySelector('.cr-msg'), body = ov.querySelector('.cr-body'), help = ov.querySelector('.cr-help'), addb = ov.querySelector('.cr-add');
  let drawnPage = 0, pageH = 0, pageW = 0;
  const drawPage = async p => {
    if (drawnPage === p) return; drawnPage = p;
    const pg = await info.doc.getPage(p), vp = pg.getViewport({ scale: SCALE });
    cv.width = Math.ceil(vp.width); cv.height = Math.ceil(vp.height); pageW = vp.width / SCALE; pageH = vp.height / SCALE;
    // 글꼴은 PDF를 연 창(시험지 창)에 올라가 있으므로 그 창 안에서 그린 뒤 복사한다 (여기서 직접 그리면 글자가 네모로 깨진다)
    const tmp = w.document.createElement('canvas'); tmp.width = cv.width; tmp.height = cv.height;
    const tx = tmp.getContext('2d'); tx.fillStyle = '#fff'; tx.fillRect(0, 0, tmp.width, tmp.height);
    await pg.render({ canvasContext: tx, viewport: vp, canvas: tmp }).promise;
    const cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height); cx.drawImage(tmp, 0, 0);
  };
  const touched = () => { msg.textContent = '수정됨 ' + Object.keys(wr).length + '개 문항 (적용을 눌러야 반영돼요)'; };
  const px = (d, r) => { d.style.left = r[0] * SCALE + 'px'; d.style.top = r[1] * SCALE + 'px'; d.style.width = (r[2] - r[0]) * SCALE + 'px'; d.style.height = (r[3] - r[1]) * SCALE + 'px'; };
  // 네모 손잡이: 네 가장자리(위·아래·왼쪽·오른쪽)와 네 모서리를 끌어 늘이고 줄이며, 네모 안쪽을 끌면 통째로 옮긴다. 마우스·손가락(터치) 모두 된다.
  // getR/setR 로 대상 칸(본문 또는 이어지는 부분)의 좌표를 읽고 쓴다
  const handles = (d, getR, setR, color) => {
    const coarse = !!(window.matchMedia && matchMedia('(pointer:coarse)').matches), T = coarse ? 30 : 10, C = coarse ? 20 : 11;
    const drag = (el, mode) => {
      el.style.touchAction = 'none';
      el.addEventListener('pointerdown', ev => {
        if (ev.button && ev.button !== 0) return; if (mode === 'move' && ev.target !== d) return;
        ev.preventDefault(); ev.stopPropagation(); try { el.setPointerCapture(ev.pointerId); } catch (e) {}
        const r0 = getR().slice(), sx = ev.clientX, sy = ev.clientY;
        const mv = e2 => { const nr = r0.slice(), dx = (e2.clientX - sx) / SCALE, dy = (e2.clientY - sy) / SCALE;
          if (mode === 'move') { const w0 = r0[2] - r0[0], h0 = r0[3] - r0[1], nx = Math.min(Math.max(0, r0[0] + dx), Math.max(0, pageW - w0)), ny = Math.min(Math.max(0, r0[1] + dy), Math.max(0, pageH - h0)); nr[0] = nx; nr[1] = ny; nr[2] = nx + w0; nr[3] = ny + h0; }
          else {
            if (mode.indexOf('t') >= 0) nr[1] = Math.max(0, Math.min(r0[3] - 20, r0[1] + dy)); if (mode.indexOf('b') >= 0) nr[3] = Math.min(pageH, Math.max(r0[1] + 20, r0[3] + dy));
            if (mode.indexOf('l') >= 0) nr[0] = Math.max(0, Math.min(r0[2] - 20, r0[0] + dx)); if (mode.indexOf('r') >= 0) nr[2] = Math.min(pageW, Math.max(r0[0] + 20, r0[2] + dx));
          }
          setR(nr); px(d, nr); touched(); };
        const up = () => { el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); };
        el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
      });
    };
    d.style.cursor = 'move'; drag(d, 'move');
    [['t', 'left:0; right:0; top:-' + T / 2 + 'px; height:' + T + 'px; cursor:ns-resize;'], ['b', 'left:0; right:0; bottom:-' + T / 2 + 'px; height:' + T + 'px; cursor:ns-resize;'], ['l', 'top:0; bottom:0; left:-' + T / 2 + 'px; width:' + T + 'px; cursor:ew-resize;'], ['r', 'top:0; bottom:0; right:-' + T / 2 + 'px; width:' + T + 'px; cursor:ew-resize;']].forEach(hd => {
      const h = document.createElement('div'); h.style.cssText = 'position:absolute; background:transparent; ' + hd[1]; d.appendChild(h); drag(h, hd[0]);      // 눈에 안 보이는 넓은 터치 영역
    });
    [['tl', 'left:-' + C / 2 + 'px; top:-' + C / 2 + 'px; cursor:nwse-resize;'], ['tr', 'right:-' + C / 2 + 'px; top:-' + C / 2 + 'px; cursor:nesw-resize;'], ['bl', 'left:-' + C / 2 + 'px; bottom:-' + C / 2 + 'px; cursor:nesw-resize;'], ['br', 'right:-' + C / 2 + 'px; bottom:-' + C / 2 + 'px; cursor:nwse-resize;']].forEach(hd => {
      const h = document.createElement('div'); h.style.cssText = 'position:absolute; width:' + C + 'px; height:' + C + 'px; border-radius:50%; border:1px solid #fff; box-sizing:border-box; background:' + color + '; opacity:.9; ' + hd[1]; d.appendChild(h); drag(h, hd[0]);
    });
  };
  const box = (r, color, bg, label, z) => { const d = document.createElement('div'); d.style.cssText = 'position:absolute; box-sizing:border-box; z-index:' + z + '; border:1px solid ' + color + '; background:' + bg + ';'; px(d, r); d.innerHTML = '<span style="position:absolute; left:2px; top:0; font:700 12px sans-serif; color:' + color + '; background:#fff9;">' + label + '</span>'; return d; };
  const paint = async () => {
    await drawPage(view);
    ov.querySelector('.cr-n').textContent = edLab(cur.num); ov.querySelector('.cr-pg').textContent = view + ' / ' + nPages + '쪽';
    addb.style.background = drawing === 'extra' ? '#FFEDD5' : ''; ov.querySelector('.cr-redraw').style.background = drawing === 'main' ? '#FEE2E2' : ''; layer.style.cursor = drawing ? 'crosshair' : '';
    help.textContent = drawing === 'main' ? '🖍 지금은 「빨간 네모」를 새로 그리는 중이에요. 이 문항이 있는 쪽을 열어 두고, 문제 전체를 마우스(폰은 손가락)로 끌어서 네모를 그리세요. (기존 빨간 네모는 지워지고 새로 그린 것으로 바뀌어요)' : drawing ? '✏️ 지금은 「이어지는 부분」을 그리는 중이에요. 문항이 이어지는 쪽을 열어 두고, 그 부분을 마우스(폰은 손가락)로 끌어서 네모를 그리세요. (다 그리면 자동으로 끝나요)' : '빨간 칸이 ' + cur.num + '번 문항 본문, 주황 칸은 ' + cur.num + '번에 이어 붙인 부분이에요. 굵은 가장자리 선을 끌어 맞추세요. 문항이 다른 단·다른 쪽으로 이어지면 「＋ 이어지는 부분 추가」를 누르고 이어지는 곳을 그리세요. 점선 칸은 다른 문항이에요(눌러서 고를 수 있어요).';
    layer.innerHTML = '';
    qs.forEach(q => {
      if (q === cur) return;
      const g = get(q); [{ page: g.page, rect: g.rect, main: 1 }].concat(g.extra).forEach(sg => {
        if (sg.page !== view) return;
        const d = document.createElement('div'); d.style.cssText = 'position:absolute; box-sizing:border-box; border:1px dashed #64748B; cursor:pointer;'; px(d, sg.rect);
        d.innerHTML = '<span style="position:absolute; left:2px; top:0; font:700 12px sans-serif; color:#475569; background:#fff9;">' + edLab(q.num) + (sg.main ? '' : ' (이어짐)') + '</span>';
        d.addEventListener('click', () => { if (drawing) return; cur = q; view = get(q).page; paint(); }); layer.appendChild(d);
      });
    });
    const g = get(cur);
    if (g.page === view) { const d = box(g.rect, '#C1392B', 'rgba(193,57,43,.07)', edLab(cur.num), 5); handles(d, () => get(cur).rect, nr => { edit(cur).rect = nr; }, '#C1392B'); layer.appendChild(d); }
    g.extra.forEach((ex, i) => {
      if (ex.page !== view) return;
      const d = box(ex.rect, '#EA580C', 'rgba(234,88,12,.08)', edLab(cur.num) + ' 이어짐', 6); handles(d, () => get(cur).extra[i].rect, nr => { edit(cur).extra[i].rect = nr; }, '#EA580C');
      const del = document.createElement('button'); del.type = 'button'; del.textContent = '✕ 이 부분 빼기'; del.style.cssText = 'position:absolute; right:4px; top:2px; font:700 12px sans-serif; padding:2px 8px; background:#fff; border:1px solid #EA580C; color:#C2410C; border-radius:5px; cursor:pointer;';
      del.addEventListener('pointerdown', e => e.stopPropagation()); del.addEventListener('click', () => { edit(cur).extra.splice(i, 1); touched(); paint(); }); d.appendChild(del); layer.appendChild(d);
    });
    layer.style.touchAction = drawing ? 'none' : 'pan-x pan-y';      // 그리는 중에만 손가락이 화면을 밀지 않고 네모를 그린다 (아니면 평소처럼 화면 밀기)
    if (!layer.dataset.dr) {      // 새 빨간 네모·이어지는 부분 그리기 (마우스·손가락)
      layer.dataset.dr = '1';
      layer.addEventListener('pointerdown', ev => {
        if (!drawing) return; ev.preventDefault(); try { layer.setPointerCapture(ev.pointerId); } catch (e) {}
        const lr = layer.getBoundingClientRect(), x0 = ev.clientX - lr.left, y0 = ev.clientY - lr.top;
        const d = document.createElement('div'); d.style.cssText = 'position:absolute; border:2px dashed #EA580C; background:rgba(234,88,12,.1); pointer-events:none;'; layer.appendChild(d);
        const mv = e2 => { const x1 = e2.clientX - lr.left, y1 = e2.clientY - lr.top; d.style.left = Math.min(x0, x1) + 'px'; d.style.top = Math.min(y0, y1) + 'px'; d.style.width = Math.abs(x1 - x0) + 'px'; d.style.height = Math.abs(y1 - y0) + 'px'; };
        const up = e2 => { layer.removeEventListener('pointermove', mv); layer.removeEventListener('pointerup', up); layer.removeEventListener('pointercancel', up);
          const x1 = e2.clientX - lr.left, y1 = e2.clientY - lr.top, r = [Math.max(0, Math.min(x0, x1) / SCALE), Math.max(0, Math.min(y0, y1) / SCALE), Math.min(pageW, Math.max(x0, x1) / SCALE), Math.min(pageH, Math.max(y0, y1) / SCALE)];
          const mode = drawing; drawing = false; if (r[2] - r[0] < 20 || r[3] - r[1] < 12) { paint(); return; }
          if (mode === 'main') { const e0 = edit(cur); e0.rect = r; e0.page = view; e0.extra = []; } else edit(cur).extra.push({ page: view, rect: r }); touched(); paint(); };
        layer.addEventListener('pointermove', mv); layer.addEventListener('pointerup', up); layer.addEventListener('pointercancel', up);
      });
    }
    const r = (g.page === view ? g.rect : (g.extra.find(e => e.page === view) || { rect: [0, 0, 0, 0] }).rect); body.scrollTop = Math.max(0, r[1] * SCALE - 80);
  };
  const go = d => { const i = qs.indexOf(cur) + d; if (i >= 0 && i < qs.length) { cur = qs[i]; view = get(cur).page; drawing = false; paint(); } };
  ov.querySelector('.cr-prev').addEventListener('click', () => go(-1)); ov.querySelector('.cr-next').addEventListener('click', () => go(1));
  ov.querySelector('.cr-pp').addEventListener('click', () => { if (view > 1) { view--; paint(); } }); ov.querySelector('.cr-pn').addEventListener('click', () => { if (view < nPages) { view++; paint(); } });
  addb.addEventListener('click', () => { drawing = drawing === 'extra' ? false : 'extra'; paint(); });
  ov.querySelector('.cr-redraw').addEventListener('click', () => { drawing = drawing === 'main' ? false : 'main'; paint(); });
  const close = () => { ov.remove(); document.body.style.overflow = ''; };
  ov.querySelector('.cr-close').addEventListener('click', () => { if (!Object.keys(wr).length || confirm('조정한 내용을 버리고 닫을까요?')) close(); });
  ov.querySelector('.cr-ok').addEventListener('click', async () => {
    let nums = Object.keys(wr).map(Number);
    if (!nums.length) {      // 고친 곳이 없어도, 지금 보이는 영역으로 이 문항 그림을 다시 만들어 저장할 수 있게 한다 (저장돼 있는 그림이 옛 영역일 때)
      if (!confirm(edLab(cur.num) + '은 고친 곳이 없어요.\n\n지금 화면에 보이는 영역으로 ' + cur.num + '번 문제 그림을 다시 만들어 저장할까요?\n[확인] 다시 만들어 저장  [취소] 그냥 닫기')) { close(); return; }
      edit(cur); nums = [cur.num];
    }
    const okb = ov.querySelector('.cr-ok'); okb.disabled = true; msg.textContent = '문항 그림을 새로 만드는 중...';
    try {
      nums.forEach(n => { const q = sc.questions.find(z => z.num === n); q.rect = wr[n].rect.slice(); q.page = wr[n].page; if (wr[n].extra.length) q.extra = wr[n].extra.map(e => ({ page: e.page, rect: e.rect.slice() })); else delete q.extra; });
      w.eval('rcClear()'); const rb = w.eval('rcBankQ');
      for (const n of nums) { const q = sc.questions.find(z => z.num === n); x.qthumb[n] = w.eval('thumbOf')(await rb(q)); }
      close(); if (onDone) onDone(nums);
    } catch (e) { msg.textContent = '⚠️ ' + e.message; okb.disabled = false; }
  });
  if (touchedNew) { const nq = qs.find(q => q.num === touchedNew); if (nq) { edit(nq); touched(); } }
  paint();
}
// 서술형 답안(모범답안) 영역 고르기: 정답·해설 쪽에서 이 문항의 답안 부분을 마우스로 끌어 네모로 고른다. 고른 부분은 이 문항의 해설 그림으로 붙고, 문항은 서술형(주관식 -)으로 표시된다.
async function openAnswerPicker(x, n, onDone) {
  const w = x.fr && x.fr.contentWindow; if (!w) { alert('이 시험지 창이 닫혔어요. 다시 올려 주세요.'); return; }
  let sc, info; try { sc = w.eval('scanned'); info = w.eval('pdfInfo'); } catch (e) { alert('시험지 정보를 불러오지 못했어요.'); return; }
  const SCALE = 1.4, nPages = info.doc.numPages;
  const segsOf = k => { const o = sc.explanations && sc.explanations[k]; return o && o.segments ? o.segments.map(s => ({ page: s.page, rect: s.rect.slice() })) : []; };
  const viewOf = (k, sg) => { const a1 = sc.answers && sc.answers[k]; return sg.length ? sg[0].page : (a1 && a1.page) || nPages; };
  let segs = segsOf(n), view = viewOf(n, segs), drawnPage = 0, pageW = 0, pageH = 0, dirty = false;
  const store = {};      // 문항을 넘겨 다니며 그린 것: { 번호: { segs, dirty, view } } — 「적용」을 누르면 고친 문항을 모두 저장한다
  const allNums = () => { const e = window.__edEssay || [], tot = (x.answers && x.answers.length) || (sc.questions || []).length || 0; return e.indexOf(n) >= 0 && e.length ? e.slice().sort((p, q) => p - q) : Array.from({ length: tot }, (_, i) => i + 1); };
  const ov = document.createElement('div'); ov.style.cssText = 'position:fixed; inset:0; z-index:10000; background:#fff; display:flex; flex-direction:column;';
  ov.innerHTML = '<div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap; padding:8px 12px; border-bottom:1px solid #cbd5e1; background:#F1F5F9;"><b class="ap-t"></b><button type="button" class="btn outline ap-prevq" style="padding:4px 12px;">◀ 이전 문항</button><button type="button" class="btn outline ap-nextq" style="padding:4px 12px;">다음 문항 ▶</button><span style="border-left:1px solid #94A3B8; height:24px;"></span><button type="button" class="btn outline ap-pp" style="padding:4px 10px;">◀ 앞 쪽</button><b class="ap-pg" style="min-width:60px; text-align:center;"></b><button type="button" class="btn outline ap-pn" style="padding:4px 10px;">다음 쪽 ▶</button><button type="button" class="btn outline ap-draw" style="padding:4px 12px; border-color:#15803D; color:#15803D;">✏️ 새 영역 그리기</button><button type="button" class="btn outline ap-clear" style="padding:4px 10px;">모두 지우기</button><button type="button" class="btn outline ap-prev" style="padding:4px 10px;">👁 결과 미리보기</button><span class="ap-msg hint" style="margin:0;"></span><button type="button" class="btn primary ap-ok" style="padding:6px 18px;">적용</button><button type="button" class="btn outline ap-close" style="padding:6px 16px;">닫기</button></div><div class="hint" style="margin:0; padding:5px 12px; background:#FFFBEB; border-bottom:1px solid #FDE68A;">정답·해설 쪽을 열고, <b class="ap-h"></b>를 그리세요. <b>초록 네모는 끌어서 옮기고, 가장자리·모서리 점을 끌어서 늘이거나 줄일 수 있어요.</b> 「✕」로 빼고 다시 그릴 수 있어요. 답안이 다른 단·다른 쪽으로 이어지면 그 부분도 이어서 그리세요(그린 순서대로 붙어요). <b>폰·태블릿</b>에서는 「✏️ 새 영역 그리기」를 누른 뒤 손가락으로 끌어서 그리세요(그리고 나면 화면 밀기로 돌아와요). 적용하면 이 문항은 서술형(주관식)으로 표시돼요.</div><div class="ap-body" style="flex:1; overflow:auto; background:#E2E8F0; padding:10px;"><div style="position:relative; margin:0 auto; width:fit-content;"><canvas class="ap-cv" style="display:block; background:#fff;"></canvas><div class="ap-layer" style="position:absolute; left:0; top:0; right:0; bottom:0; cursor:crosshair;"></div></div></div>';
  document.body.appendChild(ov); document.body.style.overflow = 'hidden';
  const cv = ov.querySelector('.ap-cv'), layer = ov.querySelector('.ap-layer'), msg = ov.querySelector('.ap-msg'), body = ov.querySelector('.ap-body');
  const drawPage = async p => {
    if (drawnPage === p) return; drawnPage = p;
    const pg = await info.doc.getPage(p), vp = pg.getViewport({ scale: SCALE });
    cv.width = Math.ceil(vp.width); cv.height = Math.ceil(vp.height); pageW = vp.width / SCALE; pageH = vp.height / SCALE;
    const tmp = w.document.createElement('canvas'); tmp.width = cv.width; tmp.height = cv.height;      // 글꼴이 올라가 있는 시험지 창 안에서 그린 뒤 복사한다
    const tx = tmp.getContext('2d'); tx.fillStyle = '#fff'; tx.fillRect(0, 0, tmp.width, tmp.height);
    await pg.render({ canvasContext: tx, viewport: vp, canvas: tmp }).promise;
    const cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height); cx.drawImage(tmp, 0, 0);
  };
  const paint = async () => {
    await drawPage(view); ov.querySelector('.ap-pg').textContent = view + ' / ' + nPages + '쪽'; layer.innerHTML = '';
    ov.querySelector('.ap-t').textContent = '🖍 ' + edLab(n) + ' 답안 영역 선택'; ov.querySelector('.ap-h').textContent = edLab(n) + ' 답안이 적힌 부분을 마우스로 끌어서 네모';
    msg.textContent = segs.length ? '고른 부분 ' + segs.length + '개' + (dirty ? ' (적용을 눌러야 반영돼요)' : '') : '아직 고른 부분이 없어요';
    segs.forEach((sg, i) => {
      if (sg.page !== view) return;
      const d = document.createElement('div'); d.className = 'ap-box'; d.style.cssText = 'position:absolute; box-sizing:border-box; border:2px solid #15803D; background:rgba(21,128,61,.10); cursor:move; touch-action:none;'; place(d, sg.rect);
      const lab = document.createElement('span'); lab.style.cssText = 'position:absolute; left:2px; top:0; font:700 12px sans-serif; color:#15803D; background:#fff9; pointer-events:none;'; lab.textContent = edLab(n) + ' 답안 ' + (i + 1); d.appendChild(lab);
      bindDrag(d, sg, 'move');
      const del = document.createElement('button'); del.type = 'button'; del.textContent = '✕'; del.style.cssText = 'position:absolute; right:2px; top:2px; font:700 14px sans-serif; padding:2px 9px; background:#fff; border:1px solid #15803D; color:#15803D; border-radius:5px; cursor:pointer;';
      del.addEventListener('pointerdown', e => e.stopPropagation()); del.addEventListener('click', () => { segs.splice(i, 1); dirty = true; paint(); }); d.appendChild(del);
      // 늘리고 줄이는 점: 네 모서리 + 네 가장자리 (터치 화면에서는 더 크게)
      const HS = (window.matchMedia && matchMedia('(pointer:coarse)').matches) ? 26 : 12;
      [['nw', 0, 0], ['n', .5, 0], ['ne', 1, 0], ['e', 1, .5], ['se', 1, 1], ['s', .5, 1], ['sw', 0, 1], ['w', 0, .5]].forEach(h => {
        const hd = document.createElement('div'); hd.style.cssText = 'position:absolute; width:' + HS + 'px; height:' + HS + 'px; margin:-' + HS / 2 + 'px 0 0 -' + HS / 2 + 'px; background:#15803D; border:2px solid #fff; border-radius:50%; box-sizing:border-box; left:' + h[1] * 100 + '%; top:' + h[2] * 100 + '%; touch-action:none; cursor:' + (h[0] === 'n' || h[0] === 's' ? 'ns' : h[0] === 'e' || h[0] === 'w' ? 'ew' : (h[0] === 'nw' || h[0] === 'se') ? 'nwse' : 'nesw') + '-resize;';
        bindDrag(hd, sg, h[0], d); d.appendChild(hd);
      });
      layer.appendChild(d);
    });
  };
  // 네모 위치·크기를 화면에 반영
  const place = (el, r) => { el.style.left = r[0] * SCALE + 'px'; el.style.top = r[1] * SCALE + 'px'; el.style.width = (r[2] - r[0]) * SCALE + 'px'; el.style.height = (r[3] - r[1]) * SCALE + 'px'; };
  // 손가락·마우스로 네모를 옮기거나(move) 늘이고 줄이는(nw·n·ne·e·se·s·sw·w) 동작
  const bindDrag = (el, sg, mode, boxEl) => {
    el.addEventListener('pointerdown', ev => {
      if (ev.button && ev.button !== 0) return; ev.preventDefault(); ev.stopPropagation(); try { el.setPointerCapture(ev.pointerId); } catch (e) {}
      const sx = ev.clientX, sy = ev.clientY, r0 = sg.rect.slice(), box = boxEl || el; let moved = false;
      const mv = e => {
        const dx = (e.clientX - sx) / SCALE, dy = (e.clientY - sy) / SCALE; moved = true; let r = r0.slice();
        if (mode === 'move') { const w0 = r0[2] - r0[0], h0 = r0[3] - r0[1], nx = Math.min(Math.max(0, r0[0] + dx), Math.max(0, pageW - w0)), ny = Math.min(Math.max(0, r0[1] + dy), Math.max(0, pageH - h0)); r = [nx, ny, nx + w0, ny + h0]; }
        else {
          if (mode.indexOf('w') >= 0) r[0] = Math.max(0, Math.min(r0[0] + dx, r0[2] - 20)); if (mode.indexOf('e') >= 0) r[2] = Math.min(pageW, Math.max(r0[2] + dx, r0[0] + 20));
          if (mode.indexOf('n') >= 0) r[1] = Math.max(0, Math.min(r0[1] + dy, r0[3] - 12)); if (mode.indexOf('s') >= 0) r[3] = Math.min(pageH, Math.max(r0[3] + dy, r0[1] + 12));
        }
        sg.rect = r; place(box, r);
      };
      const up = () => { el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); if (moved) { dirty = true; paint(); } };
      el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    });
  };
  // 새 영역 그리기: 마우스는 빈 곳을 끌면 바로 그려지고, 터치 화면은 「✏️ 새 영역 그리기」를 켠 동안만 그려진다 (아니면 화면 밀기)
  let drawMode = false;
  const setDraw = on => { drawMode = on; layer.style.touchAction = on ? 'none' : 'pan-x pan-y'; const b = ov.querySelector('.ap-draw'); if (b) { b.textContent = on ? '✏️ 그리는 중 — 끌어서 네모를 그리세요' : '✏️ 새 영역 그리기'; b.style.background = on ? '#DCFCE7' : ''; } };
  setDraw(false);
  ov.querySelector('.ap-draw').addEventListener('click', () => setDraw(!drawMode));
  layer.addEventListener('pointerdown', ev => {
    if (ev.target !== layer) return; if (ev.pointerType === 'touch' && !drawMode) return;
    ev.preventDefault(); try { layer.setPointerCapture(ev.pointerId); } catch (e) {}
    const lr = layer.getBoundingClientRect(), x0 = ev.clientX - lr.left, y0 = ev.clientY - lr.top;
    const d = document.createElement('div'); d.style.cssText = 'position:absolute; border:2px dashed #15803D; background:rgba(21,128,61,.12); pointer-events:none;'; layer.appendChild(d);
    const mv = e2 => { const x1 = e2.clientX - lr.left, y1 = e2.clientY - lr.top; d.style.left = Math.min(x0, x1) + 'px'; d.style.top = Math.min(y0, y1) + 'px'; d.style.width = Math.abs(x1 - x0) + 'px'; d.style.height = Math.abs(y1 - y0) + 'px'; };
    const up = e2 => { layer.removeEventListener('pointermove', mv); layer.removeEventListener('pointerup', up); layer.removeEventListener('pointercancel', up);
      const x1 = e2.clientX - lr.left, y1 = e2.clientY - lr.top, r = [Math.max(0, Math.min(x0, x1) / SCALE), Math.max(0, Math.min(y0, y1) / SCALE), Math.min(pageW, Math.max(x0, x1) / SCALE), Math.min(pageH, Math.max(y0, y1) / SCALE)];
      if (r[2] - r[0] < 20 || r[3] - r[1] < 12) { paint(); return; }
      segs.push({ page: view, rect: r, pw: pageW, ph: pageH }); dirty = true; if (ev.pointerType === 'touch') setDraw(false); paint(); };
    layer.addEventListener('pointermove', mv); layer.addEventListener('pointerup', up); layer.addEventListener('pointercancel', up);
  });
  const goQ = d => {      // 이전·다음 문항: 지금까지 그린 것은 기억해 두고, 그 문항의 답안 영역이 있는 쪽을 바로 보여 준다
    const L = allNums(), i = L.indexOf(n) + d; if (i < 0 || i >= L.length) return;
    store[n] = { segs: segs, dirty: dirty, view: view };
    n = L[i]; const st = store[n];
    if (st) { segs = st.segs; dirty = st.dirty; view = st.view; } else { segs = segsOf(n); dirty = false; view = viewOf(n, segs); }
    paint(); body.scrollTop = 0;
  };
  ov.querySelector('.ap-prevq').addEventListener('click', () => goQ(-1)); ov.querySelector('.ap-nextq').addEventListener('click', () => goQ(1));
  ov.querySelector('.ap-pp').addEventListener('click', () => { if (view > 1) { view--; paint(); } });
  ov.querySelector('.ap-pn').addEventListener('click', () => { if (view < nPages) { view++; paint(); } });
  ov.querySelector('.ap-clear').addEventListener('click', () => { segs.length = 0; dirty = true; paint(); });
  const close = () => { ov.remove(); document.body.style.overflow = ''; };
  const anyDirty = () => dirty || Object.keys(store).some(k => store[k].dirty);
  ov.querySelector('.ap-close').addEventListener('click', () => { if (!anyDirty() || confirm('고른 내용을 버리고 닫을까요?')) close(); });
  const padded = () => segs.map(s => { const P = 3, r = s.rect.slice(); if (s.pw) { r[0] = Math.max(0, r[0] - P); r[1] = Math.max(0, r[1] - P); r[2] = Math.min(s.pw, r[2] + P); r[3] = Math.min(s.ph, r[3] + P); } return { page: s.page, rect: r }; });      // 가장자리가 짤리지 않게 살짝 여유를 둔다
  ov.querySelector('.ap-prev').addEventListener('click', async () => {
    if (!segs.length) { alert('답안 부분을 먼저 끌어서 고르세요.'); return; }
    try { const c = await w.BankCore.renderExplanation(info.doc, { segments: padded(), numRect: null }, 1.2), o = document.createElement('canvas'); o.width = c.width; o.height = c.height; const g = o.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, o.width, o.height); g.drawImage(c, 0, 0);
      const pv = document.createElement('div'); pv.style.cssText = 'position:fixed; inset:0; z-index:10001; background:rgba(0,0,0,.55); display:flex; align-items:center; justify-content:center; padding:20px;';
      pv.innerHTML = '<div style="background:#fff; border-radius:10px; padding:12px; max-width:96vw; max-height:92vh; overflow:auto;"><div style="font-weight:700; margin-bottom:6px;">이렇게 저장돼요 (잘린 부분이 없는지 확인하세요) <button type="button" class="btn outline pv-x" style="padding:3px 12px; margin-left:8px;">닫기</button></div><img style="max-width:100%; border:1px solid #cbd5e1;"></div>';
      pv.querySelector('img').src = o.toDataURL('image/jpeg', 0.8); pv.querySelector('.pv-x').addEventListener('click', () => pv.remove()); pv.addEventListener('click', e => { if (e.target === pv) pv.remove(); }); document.body.appendChild(pv);
    } catch (e) { alert('미리보기를 만들지 못했어요: ' + e.message); }
  });
  ov.querySelector('.ap-ok').addEventListener('click', async () => {
    store[n] = { segs: segs, dirty: dirty, view: view };
    const todo = Object.keys(store).map(Number).filter(k => store[k].dirty && store[k].segs.length).sort((p, q) => p - q);
    if (!todo.length) { alert('답안 부분을 먼저 끌어서 고르세요.'); return; }
    const okb = ov.querySelector('.ap-ok'); okb.disabled = true;
    try {
      const made = [];
      for (const k of todo) {
        msg.textContent = '답안 그림을 만드는 중... (' + edLab(k) + ')';
        const sg = store[k].segs.map(q => ({ page: q.page, rect: q.rect, pw: q.pw, ph: q.ph }));
        const pd = sg.map(q => { const P = 3, r = q.rect.slice(); if (q.pw) { r[0] = Math.max(0, r[0] - P); r[1] = Math.max(0, r[1] - P); r[2] = Math.min(q.pw, r[2] + P); r[3] = Math.min(q.ph, r[3] + P); } return { page: q.page, rect: r }; });
        sc.explanations = sc.explanations || {}; sc.explanations[k] = { segments: pd, numRect: null, manual: true };
        try { w.eval('rcClear()'); } catch (e) {}
        const c = await w.BankCore.renderExplanation(info.doc, sc.explanations[k], 1.6);
        const kk = Math.min(1, 760 / c.width), o = document.createElement('canvas'); o.width = Math.max(1, Math.round(c.width * kk)); o.height = Math.max(1, Math.round(c.height * kk));
        const g = o.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, o.width, o.height); g.drawImage(c, 0, 0, o.width, o.height);
        const url = o.toDataURL('image/jpeg', 0.7); try { const su = w.eval('snipUrls'); if (su) su[k] = url; } catch (e) {}
        made.push([k, url]);
      }
      close(); if (onDone) for (const m of made) await onDone(m[0], m[1]);
    } catch (e) { msg.textContent = '⚠️ ' + e.message; okb.disabled = false; }
  });
  paint();
}
