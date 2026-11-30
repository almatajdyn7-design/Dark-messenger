'use strict';
(function () {
  if ('serviceWorker' in navigator && location.protocol !== 'file:' && !window.DM.native) navigator.serviceWorker.register('/sw.js').catch(() => {});
  window.DM.init().then(() => window.DM.start());
})();
