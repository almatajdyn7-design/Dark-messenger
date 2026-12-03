# DARK MESSENGER 0.5.0

Мессенджер в чёрно-графитовом стиле с неоново-зелёными акцентами: сервер (Node.js + PostgreSQL), веб-клиент (PWA) и приложение для Android.

```
server.js, db.js, perms.js   сервер: REST API, WebSocket, сессии, права
economy.js                   DARK монеты, подарки, рынок
calls.js                     звонки WebRTC (сигнализация)
social.js, progress.js       серия, уровень, достижения, миссии, темы, статус, DARK ID, QR
moderation.js, reports.js    роли и команды модерации, жалобы
secret.js, bots.js           секретные чаты, боты и Bot API
examples/echo-bot.js         пример бота
push.js                      push-уведомления через Firebase
migrations/                  миграции PostgreSQL (применяются при запуске)
public/                      веб-клиент (он же внутри Android-приложения)
mobile/                      Android-проект (Capacitor 8) и Gradle-файлы
test/                        integration.js (76), integration-v4.js (52), e2e.js, e2e-gifts-calls.js, e2e-v4.js (браузер, 16 шагов)
render.yaml                  план размещения на Render
.github/workflows/           сборка APK и тесты на GitHub
docs/                        инструкции и честный статус
.env.example                 все переменные окружения (без значений-секретов)
```

## Документы

| Файл | О чём |
|---|---|
| [docs/RENDER.md](docs/RENDER.md) | размещение сервера, база, HTTPS, домен, Render и Railway, лимиты |
| [docs/ANDROID.md](docs/ANDROID.md) | сборка и установка APK, подпись, Google Play |
| [docs/BOTS.md](docs/BOTS.md) | как создать бота и пользоваться Bot API |
| [docs/PUSH.md](docs/PUSH.md) | push при закрытом приложении: Firebase и аккаунт Google |
| [docs/SECURITY.md](docs/SECURITY.md) | как устроена безопасность и её пределы |
| [docs/STATUS.md](docs/STATUS.md) | **что реально работает, что не завершено, что не удалось** |

## Быстрый запуск на своём компьютере

Нужны Node.js 22+ и PostgreSQL 14+.

```bash
createdb dark_messenger
cp .env.example .env                    # впиши DATABASE_URL (и по желанию OWNER_SETUP_CODE)
npm ci
npm run dev                             # применит миграции и запустит http://localhost:3000
```

Первый вход: открой адрес, создай **Owner** (код настройки печатается в консоли, либо это `OWNER_SETUP_CODE`).
Дальше пользователи регистрируются сами (регистрацию можно закрыть в панели Owner).

Только миграции: `npm run migrate`.

## Проверка

```bash
# пустая одноразовая база: тест её очищает!
createdb dm_test
TEST_DATABASE_URL=postgres://localhost/dm_test npm test

# браузерный сквозной тест (нужен Chromium: npx playwright install chromium)
DATABASE_URL=postgres://localhost/dm_e2e ACCESS_TOKEN_TTL_MS=4000 npm start &
npm run e2e
npm run e2e:gifts    # подарки и звонки (Chromium с фейковой камерой)
TEST_DATABASE_URL=postgres://localhost/dm_test npm run test:v4   # новые функции 0.5.0
npm run e2e:v4       # экраны 0.5.0 в браузере
```

## Конфигурация

Всё через переменные окружения, список с пояснениями в `.env.example`. Обязательна одна: `DATABASE_URL`.
Секреты (строка подключения, `OWNER_SETUP_CODE`, ключ DARK AI, ключ подписи APK) в код не записываются и в репозиторий не попадают: `.env` и `*.jks` в `.gitignore`.

## Деньги

Проект не подключает платных услуг. Бесплатные тарифы и их ограничения описаны в `docs/RENDER.md`. DARK AI работает только если ты сам добавишь платный ключ API: без него панель честно отвечает «не подключён».
