# Задание для Codex: обновить мини-ПК

Код уже написан и проверен. Твоя задача — установить его на этом мини-ПК (Windows), ничего не переписывая.

Ветка: `claude/projector-fit-slide-preview` (основана на `main`, коммит `461b04b9`).

## Что меняется

1. **Видео больше не обрезается снизу.** Видео не 16:9 (например, 4:3) раньше выходило за нижний край экрана.
2. **Подгонка под проектор.** Админка → «Экран» → «Подгонка под проектор»: размер 70–100%, сдвиг по вертикали и горизонтали. Действует на весь ТВ-экран сразу и сохраняется в `settings.display` файла `store.json`.
3. **Название файла поверх картинок.** Включается галочкой там же, по умолчанию выключено.
4. **Слайды проповеди.** В админке видно «Сейчас» и «Дальше», слайд открывается на весь экран телефона с увеличением и свайпом. ТВ меняется только по кнопке «Показать на ТВ».

Новый API: `GET` и `PUT /api/settings/display`, событие `display` в `/api/screen/stream`.
Новых зависимостей нет.

## Правила

- Не обновляй во время служения. Если на ТВ сейчас что-то идёт, сначала спроси пользователя.
- `server/data/store.json` — живые данные церкви (песни, план, проповеди). Файл отслеживается git и на этом ПК почти наверняка изменён. **Его нельзя потерять или заменить версией из git.**
- Не трогай `.env` и `server/media/`.
- Не используй `git reset --hard`, `git clean`, `git push --force`.
- Останавливай только процесс `node`, который слушает порт 4000, а не все процессы Node.
- Если изменены ещё какие-то отслеживаемые файлы, кроме `store.json`, или есть конфликт — остановись и покажи пользователю.

## Шаги (PowerShell, из папки проекта)

1. Проверь состояние и запомни текущий коммит для отката:

   ```powershell
   git status -sb
   git branch --show-current
   git rev-parse HEAD
   ```

   Ожидается ветка `main`. Если ветка другая — остановись и спроси.

2. Найди процесс сервера, убедись, что это `node` этого проекта, и останови его:

   ```powershell
   $serverPid = (Get-NetTCPConnection -LocalPort 4000 -State Listen).OwningProcess | Select-Object -First 1
   Get-CimInstance Win32_Process -Filter "ProcessId=$serverPid" | Select-Object ProcessId, Name, CommandLine
   Stop-Process -Id $serverPid
   ```

3. Сделай копию данных вне репозитория, уже после остановки сервера:

   ```powershell
   $backup = "$env:USERPROFILE\church-store-backup-$(Get-Date -Format yyyyMMdd-HHmmss).json"
   Copy-Item server\data\store.json $backup
   (Get-FileHash server\data\store.json).Hash -eq (Get-FileHash $backup).Hash
   ```

   Должно быть `True`.

4. Получи обновление:

   ```powershell
   git fetch origin
   git merge --ff-only origin/claude/projector-fit-slide-preview
   ```

   - Если git отказался **только** из-за изменённого `server/data/store.json`, выполни (копия из шага 3 обязательна):

     ```powershell
     git checkout -- server/data/store.json
     git merge --ff-only origin/claude/projector-fit-slide-preview
     ```

   - Если fast-forward невозможен, потому что здесь есть свои коммиты, остановись и покажи их пользователю: `git log --oneline origin/main..HEAD`.

   В любом случае, даже если слияние не удалось, верни данные этого ПК:

   ```powershell
   Copy-Item $backup server\data\store.json -Force
   ```

5. Собери интерфейс. Это обязательно: `start.bat` не пересобирает уже существующую папку `dist`.

   ```powershell
   if (-not (Test-Path node_modules)) { npm install }
   npm run build
   ```

   Если сборка упала — не запускай новую версию, сделай откат (ниже).

6. Запусти сервер тем же способом, каким он запускался раньше: `start.bat` или `start-server-hidden.vbs`.

7. Закрой старое окно ТВ-экрана и открой его снова через `tv-kiosk.bat`: старая страница новых настроек не знает.

## Проверка

```powershell
Invoke-RestMethod http://localhost:4000/api/health
Invoke-RestMethod http://localhost:4000/api/settings/display
```

Второй запрос должен вернуть `showTitles`, `scale`, `offsetX`, `offsetY` (сначала `False, 100, 0, 0`).

Потом:

- в `http://localhost:4000/admin` на месте план, песни и проповеди, а во вкладке «Экран» есть карточка «Подгонка под проектор»;
- вместе с пользователем: включить псалом, у которого обрезались слова, и проверить низ кадра. Если проектор всё ещё срезает края, уменьшить «Размер картинки»;
- вместе с пользователем: показать проповедь и открыть на телефоне слайд «Дальше». На ТВ при этом ничего не должно измениться. Страницу админки на телефоне сначала обновить.

## Откат

Останови сервер (шаг 2). Подставь коммит из шага 1:

```powershell
Copy-Item server\data\store.json "$env:USERPROFILE\church-store-before-rollback.json"
git checkout -- server/data/store.json
git switch --detach КОММИТ_ИЗ_ШАГА_1
Copy-Item "$env:USERPROFILE\church-store-before-rollback.json" server\data\store.json -Force
npm run build
```

Запусти сервер и сообщи пользователю, что именно не получилось.

## В конце сообщи пользователю

Какой коммит установлен, прошла ли сборка, что вернула проверка, где лежит копия `store.json` и что осталось проверить на проекторе.
