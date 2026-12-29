// How many people visit: one request a visit to GoatCounter (no cookies), with the site they came from and
// the screen's width. Never file names, text, or what is done in the page. CODE is the account's name
// (CODE.goatcounter.com). Counts only on the published site, not test browsers.

const CODE = 'parisaocr';
const HOST = 'givia.github.io';

export function countVisit() {
  if (!CODE || location.hostname !== HOST || navigator.webdriver) return;
  let from = document.referrer;
  // coi.js loads the page a second time on the first visit: one count a tab
  try { if (sessionStorage.getItem('counted')) return; sessionStorage.setItem('counted', '1'); from = sessionStorage.getItem('from') ?? from; } catch { /* no storage: count */ }
  const q = new URLSearchParams({ p: '/ParisaOCR/', t: 'ParisaOCR', r: from.startsWith(location.origin) ? '' : from, s: String(screen.width), rnd: Math.random().toString(36).slice(2, 7) });
  try { navigator.sendBeacon(`https://${CODE}.goatcounter.com/count?${q}`); } catch { /* counting must never disturb the page */ }
}
