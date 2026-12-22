/* ===== 22.12 B176: ОТЗЫВЫ — единый поток. Бот Кокшетау (страница «Отзыв», Supabase) + 2ГИС (письма) → лист «Отзывы» со сменой и админом →
 *  плохой: сразу Даяне в личку; все: в её сообщение в «Управление» рядом с проблемами смен; Куандыку — в «Отчёте Даяны». ===== */
const REV_ = {
  sheet: 'Отзывы', url: 'https://hwmdagezwaiuloylppkg.supabase.co/functions/v1/review',
  head: ['Время', 'Источник', 'Клуб', 'Оценка', 'Отзыв', 'Гость', 'Визит', 'Смена', 'Админ', 'Плохой', 'В «Управление»', 'ID'],
  bad: /(^|[^а-яё])(плохо|плох[ойаяие]{2}|долго|лаг[а-яё]*|хам[а-яё]*|матер[а-яё]*|матом|маты)(?![а-яё])|ужас|кошмар|отврат|грязн|антисанитар|санитарн|запах|воня|вонь|не работа|медленн|тормоз|глюч|груб|обман|верните|жалоб|недовол|не понрав|разочаров|не рекоменд|не советую|накурен|душно|жарко|холодно|сломан|шумно|не убра|не убир|украл|пропал|хуже|нет воды/i,
  good: /отличн|супер|нрав|класс|крут|топ|лучш|хорош|рекоменд|спасибо|уютн|чист|приятн|10\/10/i,
};
function revSheet_() {
  const ss = SpreadsheetApp.openById(CASES_.ss);
  let sh = ss.getSheetByName(REV_.sheet);
  if (!sh) {
    sh = ss.insertSheet(REV_.sheet);
    sh.getRange(1, 1, 1, REV_.head.length).setValues([REV_.head]).setFontWeight('bold');
    sh.getRange('A:A').setNumberFormat('@'); sh.getRange('F:I').setNumberFormat('@'); sh.getRange('K:L').setNumberFormat('@');
    sh.setFrozenRows(1); sh.setColumnWidth(5, 420); sh.getRange('E:E').setWrap(true);
  }
  return sh;
}
function gbHash_() {
  const tok = PropertiesService.getUserProperties().getProperty('GB_TOKEN'); if (!tok) return '';
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, tok, Utilities.Charset.UTF_8).map(b => ('0' + (b & 255).toString(16)).slice(-2)).join('');
}
/** Смена и админ на момент t (мс «наивного» местного времени) */
function revShift_(code, t) {
  try {
    const c = CLUBS.find(x => x.code === code); if (!c) return { label: '', admin: '' };
    const l = langameShifts_(clubCfg_(c), t - 864e5).filter(s => s.st <= t && (s.en === null || s.en >= t));
    const s = l[l.length - 1]; if (!s) return { label: 'между сменами', admin: '' };
    const d = x => Utilities.formatDate(new Date(x), 'UTC', 'dd.MM');
    return { label: s.type === 'день' ? 'день ' + d(s.st) : 'ночь ' + d(s.st) + '→' + d(s.st + 12 * 36e5), admin: String(s.admin || '') };
  } catch (e) { console.log('revShift_: ' + e.message); return { label: 'Langame не ответил', admin: '' }; }
}
/** r: {id, src, code, at, rating, text, tags, guest, username, vf, vt, link, ans, quiet} — записать и, если плохой, сразу сообщить Даяне */
function revAdd_(r) {
  const sh = revSheet_(), n = sh.getLastRow();
  if (n > 1 && sh.getRange(2, 12, n - 1, 1).getDisplayValues().some(x => x[0] === String(r.id))) return false;
  const f = (x, p) => Utilities.formatDate(new Date(x), 'UTC', p);
  const club = (CLUBS.find(c => c.code === r.code) || {}).name || '7PLAY';
  const t = r.vt && r.vt < r.at ? r.vt : r.at;                       // смена — та, при которой гость закончил играть
  const s = r.code ? revShift_(r.code, t) : { label: '', admin: '' };
  const text = String(r.text || '').replace(/\s+/g, ' ').trim(), low = r.rating && r.rating <= 3;
  const bad = !!(low || REV_.bad.test(text));
  const full = [(r.tags || []).join(' · '), text].filter(Boolean).join(' — ');
  const visit = r.vf ? f(r.vf, 'dd.MM HH:mm') + '–' + (r.vt && r.vt < r.at ? f(r.vt, 'HH:mm') : 'играет') : '';
  sh.appendRow([f(r.at, 'dd.MM.yyyy HH:mm'), r.src, club, r.rating || '', full.slice(0, 1500), r.guest || '', visit, s.label, s.admin, bad ? 'да' : '', '', String(r.id)]);
  if (r.quiet || !(bad || r.src === '2ГИС')) return true;
  const L = [(bad ? '🚨 <b>' + (low || !r.rating ? 'Плохой отзыв' : 'Замечание в отзыве') : '⭐ <b>Новый отзыв') + (r.src === '2ГИС' ? ' 2ГИС' : '') + ' — ' + esc_(club) + '</b>'];
  if (r.rating) L.push('★'.repeat(r.rating) + '☆'.repeat(5 - r.rating));
  L.push('🧾 Смена: ' + esc_(s.label || '—') + (s.admin ? ' · ' + esc_(s.admin) : '') + (visit ? '' : ' (по времени отзыва)'));
  if (visit) L.push('🎮 Визит: ' + visit);
  if (r.guest) L.push('👤 ' + esc_(r.guest));
  if (full) L.push('', '💬 ' + esc_(full));
  if (r.ans) L.push('', '✍️ <b>Готовый ответ</b> (скопируй, поправь при необходимости):', '<code>' + esc_(r.ans) + '</code>', (r.link ? '<a href="' + r.link + '">👉 Ответить в 2ГИС</a> · ' : '') + 'ответить за 24 ч (B101)');
  if (bad) L.push('', 'Разбери со сменой и ответь гостю. Что решили — спрошу в отчёте за день, он уйдёт Куандыку.');
  const h = +Utilities.formatDate(new Date(), TZ, 'H');
  const p = { chat_id: dyId_(), parse_mode: 'HTML', text: L.join('\n'), disable_web_page_preview: 'true' };
  if (h >= 22 || h < 9) p.disable_notification = 'true';               // ночью — без звука
  if (bad && r.username) p.reply_markup = JSON.stringify({ inline_keyboard: [[{ text: '💬 Ответить гостю', url: 'https://t.me/' + r.username }]] });
  try { tgCall_('sendMessage', p); } catch (e) { console.log('revAdd_ → Даяна: ' + e.message); }
  return true;
}
/** Новые отзывы со страницы бота. Вызов: сразу после отзыва (doPost ?rv=…) и запасной — rateTick раз в 30 мин. */
function revPull_() {
  const lock = LockService.getScriptLock(); if (!lock.tryLock(60000)) return -1;
  try {
    const P = PropertiesService.getScriptProperties();
    const r = UrlFetchApp.fetch(REV_.url, { method: 'post', contentType: 'application/json', headers: { 'x-bot-hash': gbHash_() }, payload: JSON.stringify({ action: 'pull', after: Number(P.getProperty('REV_LAST') || 6) }), muteHttpExceptions: true });
    if (r.getResponseCode() !== 200) throw new Error('review ' + r.getResponseCode());
    const rows = JSON.parse(r.getContentText()).rows || [];
    rows.forEach(x => {
      const tail = x.phone ? '…' + String(x.phone).slice(-4) : 'номер не привязан';
      revAdd_({ id: 'bot-' + x.id, src: 'бот', code: String(x.club).toUpperCase(), at: parseDt_(x.at), rating: +x.rating, text: x.body, tags: x.tags || [],
        guest: [x.name || 'без имени', x.username ? '@' + x.username : '', tail].filter(Boolean).join(' · '), username: x.username || '', vf: parseDt_(x.v_from), vt: parseDt_(x.v_to) });
      rateSheet_().appendRow([Utilities.formatDate(new Date(parseDt_(x.at)), 'UTC', 'dd.MM.yyyy HH:mm:ss'), x.club, x.phone || '', +x.rating, String(x.body || '').slice(0, 1500), 'Отзывы']);
      if (x.spin === 'given' && !x.spin_used && x.phone) { const g = gbSheet_(), f = gbFind_(g, x.phone, 0); if (f) g.getRange(f.row, 6).setValue('доступно'); }
      P.setProperty('REV_LAST', String(x.id));
    });
    return rows.length;
  } finally { lock.releaseLock(); }
}
function revRows_() {
  const sh = SpreadsheetApp.openById(CASES_.ss).getSheetByName(REV_.sheet); if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 12).getDisplayValues().map((v, i) => ({ row: i + 2, t: dyParseTs_(v[0]), d: v[0].slice(0, 5), src: v[1], club: v[2], n: +v[3] || 0, text: v[4], shift: v[7], admin: v[8], bad: v[9] === 'да', sent: v[10] }));
}
function revStr_(x, k) { return (x.n ? x.n + ' из 5' : '2ГИС') + ' · ' + x.club.slice(0, 3) + ' ' + (x.shift || x.d) + (x.admin ? ' (' + x.admin + ')' : '') + (x.text ? ': «' + x.text.slice(0, k) + '»' : ''); }
/** Для отчёта Даяны: плохие отзывы — в «Проблемы», итог — строкой */
function revSince_(since) {
  const l = revRows_().filter(x => x.t >= since), bad = l.filter(x => x.bad), r = l.filter(x => x.n), g = l.filter(x => x.src === '2ГИС').length;
  return { bad: bad.map(x => '⭐ Отзыв ' + revStr_(x, 160)),
    line: l.length ? l.length + ' (бот ' + (l.length - g) + ', 2ГИС ' + g + ')' + (r.length ? ' · средняя ' + (r.reduce((a, x) => a + x.n, 0) / r.length).toFixed(1).replace('.', ',') : '') + ' · плохих ' + bad.length : 'новых нет' };
}
/** Для сообщения Даяне в «Управление»: ещё не показанные отзывы */
function revBundle_() { const l = revRows_().filter(x => !x.sent); return { bad: l.filter(x => x.bad), good: l.filter(x => !x.bad) }; }
function revBundleDone_(b) { const sh = revSheet_(), s = Utilities.formatDate(new Date(), TZ, 'dd.MM HH:mm'); b.bad.concat(b.good).forEach(x => sh.getRange(x.row, 11).setValue(s)); }
/** Проверка без сообщений: связь, смены, блоки отчёта */
function revTest() {
  console.log('забрано из бота: ' + revPull_() + ' · 2ГИС занесено без рассылки: ' + reviews2gisTick_('import'));
  revRows_().slice(-6).forEach(x => console.log((x.bad ? '🔴 ' : '🟢 ') + x.src + ' ' + revStr_(x, 60)));
  const s = new Date(Date.now() - 3 * 864e5).getTime(), i = dyShiftIssues_(s);
  console.log('в отчёте: ' + i.rev + '\n' + i.probl.slice(0, 3).join('\n'));
}

/** 21.12 B138 / 22.12 B176: новый отзыв 2ГИС (письмо на почту владельца) → revAdd_: лист «Отзывы», смена, Даяне с готовым ответом.
 *  Вызов — из seatsTick (каждый час). Обработанные письма — в свойстве G2_DONE. mode: true — только в журнал, 'import' — в лист без рассылки. */
function reviews2gisTick_(mode) {
  const P = PropertiesService.getScriptProperties();
  let done = []; try { done = JSON.parse(P.getProperty('G2_DONE') || '[]'); } catch (e) {}
  const th = GmailApp.search('from:account.2gis.com newer_than:3d (пікір OR отзыв)', 0, 20);
  let sent = 0;
  th.forEach(tr => tr.getMessages().forEach(msg => {
    const id = msg.getId(); if (!mode && done.indexOf(id) >= 0) return;
    const raw = msg.getPlainBody() || '';
    const txt = raw.replace(/<https?:[^>]*>/g, ' ').replace(/https?:\S+/g, ' ').replace(/[|*\[\]()]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!/жазылды|оставил|отзыв/i.test(txt)) { if (!mode) done.push(id); return; }
    const code = /Сулейменова/i.test(txt) ? 'SUL' : /Ауельбекова/i.test(txt) ? 'AUEL' : '';
    const mm = txt.match(/(?:жазылды|отзыв)\s*:\s*(.+?)\s+(?:Толығымен оқу|Читать полностью|Подробнее)/i);
    let body = mm ? mm[1].trim() : txt.slice(0, 300), author = '';
    const am = body.match(/^(.{2,40}?)\s+\.\s+(.+)$/); if (am) { author = am[1].trim(); body = am[2].trim(); }
    const lm = raw.match(/(https?:\/\/track\.direct\.2gis\.com\/[^\s>)\]]*account\.2gis\.com%2Fgo%2F[^\s>)\]]*)/);
    const hi = author ? ', ' + author : '', neg = REV_.bad.test(body);
    const ans = neg ? 'Здравствуйте' + hi + '! Спасибо, что написали, нам жаль, что так вышло. Уже разбираемся со сменой. Напишите нам, пожалуйста, в WhatsApp клуба — хотим всё исправить 🙏'
      : REV_.good.test(body) ? 'Спасибо за отзыв' + hi + '! Рады, что вам у нас понравилось 🎮 Ждём вас снова в 7PLAY!'
      : 'Спасибо за отзыв' + hi + '! Ждём вас снова в 7PLAY 🎮';
    if (mode === true) { console.log(code + ' | ' + author + ' | ' + body + ' | плохой: ' + neg); sent++; return; }
    const ok = revAdd_({ id: 'gis-' + id, src: '2ГИС', code: code, at: parseDt_(Utilities.formatDate(msg.getDate(), TZ, 'yyyy-MM-dd HH:mm:ss')), rating: 0, text: body, guest: author, link: lm ? lm[1] : '', ans: ans, quiet: mode === 'import' });
    if (!mode) done.push(id); if (ok) sent++;
  }));
  if (!mode) P.setProperty('G2_DONE', JSON.stringify(done.slice(-300)));
  return sent;
}
function reviews2gisTest() { console.log('найдено: ' + reviews2gisTick_(true)); }
