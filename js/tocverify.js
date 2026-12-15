// 교재 합본의 목차 점검: 목차의 「눌러서 이동」 링크가 목차에 적힌 쪽 번호와 같은 쪽으로 가는지 확인한다.
// (목차 쪽 번호는 인쇄할 때 입력하는 실제 쪽 번호라서, 링크 도착 쪽 = 줄 끝의 쪽 번호여야 한다)
const TocVerify = (function () {
  const SKIP = /학생\s*(교재|용)?\s*\d+\s*(~|-)?\s*\d*\s*쪽/g;      // 강사용 목차의 「학생교재 12쪽」 표시는 이 합본의 쪽 번호가 아니므로 뺀다
  async function check(bytes, say, maxTocPages) {
    try { if (!pdfjsLib.GlobalWorkerOptions.workerSrc) pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('js/vendor/pdf.worker.min.js', location.href).href; } catch (e) {}
    const doc = await pdfjsLib.getDocument({ data: bytes.slice ? bytes.slice(0) : bytes }).promise, N = doc.numPages, lim = Math.min(N, maxTocPages || 10);
    const idxOf = async dest => {
      try { let d = dest; if (typeof d === 'string') d = await doc.getDestination(d); if (!Array.isArray(d)) return -1; const r = d[0]; return typeof r === 'object' ? await doc.getPageIndex(r) : (+r || 0); } catch (e) { return -1; }
    };
    const res = { pages: N, links: 0, ok: 0, bad: [], unchecked: 0, tocPages: [] };
    for (let p = 1; p <= lim; p++) {
      if (say) say(p + '/' + lim + '쪽 목차 링크 확인 중...');
      const pg = await doc.getPage(p), ann = (await pg.getAnnotations()).filter(a => a.subtype === 'Link' && (a.dest || a.action === 'GoTo'));
      if (!ann.length) continue; res.tocPages.push(p);
      const tc = await pg.getTextContent(), items = tc.items.map(it => ({ s: String(it.str || ''), x: it.transform[4], y: it.transform[5], w: it.width || 0, h: it.height || 8 })).filter(z => z.s.trim());
      for (const a of ann) {
        const to = await idxOf(a.dest); if (to < 0) continue; res.links++;
        const [x0, y0, x1, y1] = a.rect, inside = items.filter(z => z.x + z.w / 2 >= x0 - 1 && z.x + z.w / 2 <= x1 + 1 && z.y >= y0 - 3 && z.y <= y1 + 1);
        inside.sort((m, n) => m.x - n.x);
        const label = inside.map(z => z.s).join(' ').replace(SKIP, ' ').replace(/\s+/g, ' ').trim();
        const m = label.match(/(\d{1,4})\s*$/);          // 줄 끝의 쪽 번호
        if (!m) { res.unchecked++; continue; }
        const said = +m[1];
        if (said === to + 1) res.ok++; else res.bad.push({ tocPage: p, label: label.slice(0, 60), said: said, goes: to + 1 });
      }
    }
    res.noLinks = res.links === 0;
    return res;
  }
  function describe(r) {
    if (r.noLinks) return '⚠ 목차에 눌러서 이동하는 링크를 찾지 못했어요 (원본 목차가 그림이면 링크가 없을 수 있어요).';
    let t = '목차 링크 ' + r.links + '개 중 ' + r.ok + '개가 쪽 번호와 일치해요';
    if (r.unchecked) t += ' (쪽 번호가 안 적힌 ' + r.unchecked + '개는 확인 못 함)';
    if (r.bad.length) t += '\n\n❌ 어긋난 줄 ' + r.bad.length + '개:\n' + r.bad.slice(0, 12).map(b => '• ' + b.tocPage + '쪽 「' + b.label + '」: 목차에는 ' + b.said + '쪽, 실제 이동은 ' + b.goes + '쪽').join('\n') + (r.bad.length > 12 ? '\n… 외 ' + (r.bad.length - 12) + '개' : '');
    return t;
  }
  return { check: check, describe: describe };
})();
