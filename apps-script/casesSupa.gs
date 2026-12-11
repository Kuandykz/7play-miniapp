// Кейсы ↔ Supabase (новая страница кейсов в приложении 7PLAY).
// Отдельный проект Apps Script «7PLAY Кейсы ↔ Supabase» (в «7PLAY LANGAME» лимит 20 триггеров занят). Запуск — триггер раз в 5 минут (casesSupaSetup).
// Секрет: Свойства скрипта → CASES_SYNC_SECRET (вставляет владелец, значение — settings.cases_sync_secret в Supabase).
//
// Пока работают обе страницы, пул делится: часть свободных кодов получает статус «выдан» с телефоном «Supabase» —
// старая страница их не трогает (для неё код занят), выдаёт их только новая. Одинаковый код двум гостям не уйдёт.

const CSB_URL = 'https://hwmdagezwaiuloylppkg.supabase.co/functions/v1/cases';
const CSB_SS = '188LrKpEVvrr1ailYcY8GJINwhPWLMP4WlBDz7D5ww7w';
const CSB_SHARE_DEFAULT = 0.5; // доля свободных кодов для новой страницы (свойство CSB_SHARE, 1 — после переключения баннеров)

function casesSupaSync() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;
  try {
    const P = PropertiesService.getScriptProperties();
    const secret = P.getProperty('CASES_SYNC_SECRET');
    if (!secret) throw new Error('Нет CASES_SYNC_SECRET в свойствах скрипта');
    const share = Number(P.getProperty('CSB_SHARE') || CSB_SHARE_DEFAULT);
    const ss = SpreadsheetApp.openById(CSB_SS);
    const poolSh = ss.getSheetByName('Кейсы: пул');
    const logSh = ss.getSheetByName('Кейсы: открытия');
    const gSh = ss.getSheetByName('Гости: Telegram');

    // 1) Делим пул: в каждой группе (клуб + номинал) доля кодов — «Supabase».
    const pv = poolSh.getRange(1, 1, poolSh.getLastRow(), 8).getValues();
    const groups = {};
    for (let i = 1; i < pv.length; i++) {
      const nom = String(pv[i][6] || ''), st = pv[i][1];
      if (!pv[i][0] || !nom || nom[0] === 'j') continue;
      const k = (pv[i][7] || 'auel') + '|' + nom;
      (groups[k] = groups[k] || { free: [], supa: 0 });
      if (st === 'свободен') groups[k].free.push(i); else if (st === 'выдан' && pv[i][2] === 'Supabase') groups[k].supa++;
    }
    const moved = [];
    Object.keys(groups).forEach(function (k) {
      const g = groups[k], need = Math.floor((g.free.length + g.supa) * share) - g.supa;
      for (let j = 0; j < need && g.free.length; j++) { const i = g.free.pop(); pv[i][1] = 'выдан'; pv[i][2] = 'Supabase'; moved.push(i); }
    });
    moved.forEach(function (i) { poolSh.getRange(i + 1, 2, 1, 2).setValues([['выдан', 'Supabase']]); });

    // 2) Запрос: пул, бонус-вращения, разово — история открытий.
    const body = {
      action: 'sync',
      log_after_id: Number(P.getProperty('CSB_LOG_AFTER') || 0),
      bonus_since: P.getProperty('CSB_BONUS_SINCE') || '',
      pool: pv.slice(1).filter(function (r) { return r[0] && r[6] && String(r[6])[0] !== 'j' && r[1] !== 'свободен'; })
        .map(function (r) { return [String(r[0]), r[2] === 'Supabase' ? 'free' : 'выдан', String(r[6]), r[7] || 'auel']; }),
      bonus: gSh.getLastRow() > 1 ? gSh.getRange(2, 1, gSh.getLastRow() - 1, 7).getValues()
        .map(function (r) { return [String(r[0]), r[5], r[6], r[1]]; }) : [],
    };
    if (!P.getProperty('CSB_LOG_DONE') && logSh.getLastRow() > 1) {
      body.log = logSh.getRange(2, 1, logSh.getLastRow() - 1, 8).getDisplayValues().filter(function (r) { return r[0] && r[2]; });
    }
    const res = UrlFetchApp.fetch(CSB_URL, {
      method: 'post', contentType: 'application/json', payload: JSON.stringify(body),
      headers: { 'x-sync-secret': secret }, muteHttpExceptions: true,
    });
    if (res.getResponseCode() !== 200) throw new Error('cases sync ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 200));
    const out = JSON.parse(res.getContentText());

    // 3) Новые открытия на новой странице → «Кейсы: открытия» и отметка кода в пуле.
    if (out.log && out.log.length) {
      out.log.forEach(function (r) { logSh.appendRow(r.slice(1)); }); // appendRow — безопасно при одновременной записи старой страницей
      const idx = {};
      for (let i = 1; i < pv.length; i++) idx[String(pv[i][0])] = i;
      out.log.forEach(function (r) {
        const i = idx[String(r[6])];
        if (i != null) poolSh.getRange(i + 1, 2, 1, 5).setValues([['выдан', r[3], r[5], r[4], r[1]]]);
      });
      P.setProperty('CSB_LOG_AFTER', String(out.log[out.log.length - 1][0]));
    }
    // 4) Бонус-вращения, использованные на новой странице.
    if (out.bonus_used && out.bonus_used.length && gSh.getLastRow() > 1) {
      const used = {}; out.bonus_used.forEach(function (p) { used[p] = 1; });
      const col = gSh.getRange(2, 1, gSh.getLastRow() - 1, 6).getValues();
      col.forEach(function (r, i) { if (used[String(r[0])] && r[5] === 'доступно') gSh.getRange(i + 2, 6).setValue('использовано'); });
    }
    if (body.log) P.setProperty('CSB_LOG_DONE', '1');
    P.setProperty('CSB_BONUS_SINCE', out.now);
  } finally {
    lock.releaseLock();
  }
}

// Один раз: создать триггер каждые 5 минут.
function casesSupaSetup() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'casesSupaSync') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('casesSupaSync').timeBased().everyMinutes(5).create();
  casesSupaSync();
}
