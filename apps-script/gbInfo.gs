// B175: справка в боте @kokshe_7play_bot. Вставить в контроль.gs (правит только Штаб).
// token — тот же токен гостевого бота, которым шлёт gbSend_. true = ответ гостю уже отправлен.
function gbInfo_(update, token) {
  try {
    var h = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, token, Utilities.Charset.UTF_8)
      .map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
    var r = UrlFetchApp.fetch('https://hwmdagezwaiuloylppkg.supabase.co/functions/v1/bot-info', {
      method: 'post', contentType: 'application/json', headers: { 'x-bot-hash': h },
      payload: JSON.stringify({ update: update }), muteHttpExceptions: true });
    return JSON.parse(r.getContentText()).handled === true;
  } catch (e) { return false; }
}
// 1) Вместо отправки «Я пока понимаю только команды меню…»:
//      if (gbInfo_(update, token)) return;   // ниже остаётся старый ответ — запасной
// 2) В начале обработки callback_query гостевого бота:
//      if (String(update.callback_query.data).indexOf('i:') === 0) { gbInfo_(update, token); return; }
// 3) К кнопкам после /start (когда номер уже привязан) и после контакта добавить ряд:
//      [{ text: '📋 Меню', callback_data: 'i:menu' }]
