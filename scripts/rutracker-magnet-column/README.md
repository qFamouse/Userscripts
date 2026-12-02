# RuTracker Magnet Column

Добавляет на [RuTracker](https://rutracker.org/forum/tracker.php) колонку **MG** рядом с размером в списке трекера и результатах поиска и чинит magnet-ссылки так, чтобы отдача учитывалась на вашем аккаунте.

[![Установить userscript](https://img.shields.io/badge/Userscript-Установить-00796B?style=for-the-badge&logo=javascript&logoColor=white&labelColor=212121)](https://raw.githubusercontent.com/qFamouse/Userscripts/refs/heads/master/scripts/rutracker-magnet-column/rutracker-magnet-column.user.js)

## Что исправляет

Magnet-ссылка с RuTracker содержит анонимный анонс `ann?magnet` без вашего passkey, поэтому трекер не засчитывает отдачу на ваш аккаунт. Скрипт подставляет в magnet ваш passkey (`ann?pk=…`), как в обычном .torrent-файле.

Это работает для колонки MG в списке и для кнопки «Скачать по magnet-ссылке» на странице раздачи: клик открывает magnet в торрент-клиенте уже с ключом.

Passkey берётся из .torrent один раз (при первом клике скачивается один .torrent, счётчик «Скачан» этой раздачи увеличится на 1) и кэшируется в `localStorage` отдельно для каждого аккаунта.

Если вы не вошли в аккаунт, всё работает как на сайте. Если вы вошли, но passkey получить не удалось, откроется обычный magnet, а значок MG станет ⚠: отдача в этом случае не учитывается.

**Не делитесь magnet-ссылками с passkey.**