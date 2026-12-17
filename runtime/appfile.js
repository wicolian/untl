'use strict';

// Guests receive only the page and, when there is one, the theme. The settings
// block keeps untl, title and theme; steps, assistant, embed and the server
// action never travel in the HTML.
const APP_OPEN = '<script type="application/json" id="untl-app">';
const SERVER_OPEN = '<script type="text/plain" id="untl-server">';

function takeBlock(text, open) {
  const start = text.indexOf(open);
  if (start < 0) return null;
  const after = start + open.length;
  const end = text.indexOf('</script>', after);
  if (end < 0) return null;
  return [text.slice(0, start) + text.slice(end + 9), text.slice(after, end)];
}

function insertAfterHead(html, block) {
  const lower = html.toLowerCase();
  const start = lower.indexOf('<head');
  if (start >= 0) {
    const gt = lower.indexOf('>', start);
    if (gt >= 0) {
      const at = gt + 1;
      const rest = html.slice(at);
      return html.slice(0, at) + '\n' + block + (rest.startsWith('\n') ? '' : '\n') + rest;
    }
  }
  const doctype = lower.indexOf('<!doctype html>');
  if (doctype >= 0) {
    const at = doctype + '<!doctype html>'.length;
    return html.slice(0, at) + '<head>\n' + block + '\n</head>' + html.slice(at);
  }
  return block + '\n' + html;
}

function guestHtml(html) {
  if (typeof html !== 'string') return html;
  let page = html;
  const server = takeBlock(page, SERVER_OPEN);
  if (server) page = server[0];
  let block = null;
  const found = takeBlock(page, APP_OPEN);
  if (found) {
    page = found[0];
    try {
      const value = JSON.parse(found[1]);
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const settings = {
          untl: 1,
          title: typeof value.title === 'string' ? value.title : 'Untitled app',
        };
        if (value.theme && typeof value.theme === 'object' && !Array.isArray(value.theme))
          settings.theme = value.theme;
        const pretty = JSON.stringify(settings, null, 2).replace(/<\/script/gi, '<\\/script');
        block = `${APP_OPEN}\n${pretty}\n</script>`;
      }
    } catch {
      // A broken settings block is removed, never sent to a guest.
    }
  }
  for (;;) {
    const more = takeBlock(page, APP_OPEN) || takeBlock(page, SERVER_OPEN);
    if (!more) break;
    page = more[0];
  }
  return block ? insertAfterHead(page, block) : page;
}

module.exports = { guestHtml };
