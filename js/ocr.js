// 사진(스캔)으로 된 시험지의 글자를 읽는다 (브라우저 안에서 tesseract.js로 읽고, 인터넷에 올리지 않는다).
// 글자가 없는 쪽에서만 쓰이며, 읽은 글자 위치를 PDF 글자와 같은 모양으로 돌려줘서 문항 자르기가 그대로 동작한다.
(function (root) {
  const ED = /[?&]ed=1/.test(location.search);      // 영역 수정용 숨은 창: 빨리 열리는 게 우선 → 일꾼을 더 쓰고 그림은 조금 작게 읽는다
  if (ED && !root.__ocrW) root.__ocrW = 1200;
  const NW = ED ? Math.min(4, Math.max(2, Math.floor((navigator.hardwareConcurrency || 4) / 2))) : 2;                  // 동시에 글자를 읽는 일꾼 수 (쪽을 나눠서 읽어 시간을 줄인다)
  let pool = null, rr = 0;
  const base = () => new URL('js/vendor/tesseract/', document.baseURI).href;
  function loadScript(src) { return new Promise((res, rej) => { if (root.Tesseract) return res(); const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('글자 읽기 모듈을 불러오지 못했어요')); document.head.appendChild(s); }); }
  function mk() { return root.Tesseract.createWorker('kor', 1, { workerPath: base() + 'worker.min.js', corePath: base(), langPath: base(), gzip: true, cacheMethod: 'none' }); }
  async function getWorker() {
    if (!pool) pool = (async () => { await loadScript(base() + 'tesseract.min.js'); return Array.from({ length: NW }, () => ({ p: mk(), busy: Promise.resolve() })); })();
    const ws = await pool, w = ws[rr++ % ws.length];
    return w;
  }
  // 일꾼마다 한 번에 하나씩만 시킨다
  async function run(fn) {
    for (let a = 0; ; a++) {
      const w = await getWorker();
      const job = w.busy.then(() => Promise.race([(async () => fn(await w.p))(), new Promise((_, rej) => setTimeout(() => rej(new Error('ocr-timeout')), 60000))]));
      w.busy = job.catch(() => {});
      try { return await job; }
      catch (e) {
        if (e.message !== 'ocr-timeout' || a >= 1) throw e;
        // 일꾼이 한 쪽에서 멈춰 버렸다: 그 일꾼을 버리고 새로 만들어서 같은 일을 한 번 더 시킨다 (안 그러면 뒤의 쪽이 전부 영원히 기다린다)
        try { Promise.resolve(w.p).then(x => x && x.terminate && x.terminate()).catch(() => {}); } catch (e2) {}
        w.p = mk(); w.busy = Promise.resolve();
      }
    }
  }
  // canvas → [{ text, x0, y0, x1, y1, conf }] (캔버스 픽셀 좌표)
  async function words(canvas, psm) {
    return run(async w => {
    if (psm) await w.setParameters({ tessedit_pageseg_mode: String(psm) });
    const r = await w.recognize(canvas, {}, { blocks: true });
    if (psm) await w.setParameters({ tessedit_pageseg_mode: '3' });
    const out = [];
    ((r.data && r.data.blocks) || []).forEach(b => b.paragraphs.forEach(p => p.lines.forEach(l => l.words.forEach(x => { if (x.text && x.text.trim()) out.push({ text: x.text.trim(), x0: x.bbox.x0, y0: x.bbox.y0, x1: x.bbox.x1, y1: x.bbox.y1, conf: x.confidence }); }))));
    return out;
    });
  }
  // 숫자만 읽는 모드 (문항 번호 자리 좁은 띠를 읽을 때): 번호 "3." 처럼 본문 읽기에서 놓친 것을 되찾는다
  async function digitWords(canvas, psm, whitelist) {
    return run(async w => {
    await w.setParameters({ tessedit_char_whitelist: whitelist || '0123456789.', tessedit_pageseg_mode: String(psm || 6) });
    try {
      const r = await w.recognize(canvas, {}, { blocks: true });
      const out = [];
      ((r.data && r.data.blocks) || []).forEach(b => b.paragraphs.forEach(p => p.lines.forEach(l => l.words.forEach(x => { if (x.text && x.text.trim()) out.push({ text: x.text.trim(), x0: x.bbox.x0, y0: x.bbox.y0, x1: x.bbox.x1, y1: x.bbox.y1, conf: x.confidence }); }))));
      return out;
    } finally { await w.setParameters({ tessedit_char_whitelist: '', tessedit_pageseg_mode: '3' }); }
    });
  }
  root.OcrLite = { words: words, digitWords: digitWords };
})(typeof window !== 'undefined' ? window : globalThis);
