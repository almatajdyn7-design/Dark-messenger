'use strict';
// npm run migrate: applies pending database migrations and exits.
const { migrate, close } = require('../db');
migrate().then((r) => { console.log('Migrations: ' + r.applied + ' applied, ' + r.total + ' total.'); return close(); })
  .catch((e) => { console.error(e.message); process.exit(1); });
