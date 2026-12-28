/* ===================== NEO, HOSTED: PHONE WIDGET ================== */
/* Help → iPhone Widget…: the dialog where a writer pairs a Home        */
/* Screen widget with their account. The widget (made in the Claude     */
/* app) shows a six-letter code; the writer types it here; from then    */
/* on the widget reads their word counts and goals, and nothing else,   */
/* with a token it keeps for itself. The same dialog lists the widgets  */
/* that are paired and lets the writer unpair any of them. The server   */
/* side is widget-store.js and the /widget/* routes; nothing here is    */
/* in the desktop app.                                                  */

(function () {
  'use strict';

  const { t } = window.NeoI18n;
  const hosted = window.neoHosted;

  let open = null;

  /** "Paired Dec 28" or "Last read Dec 28", in the writer's language. */
  function whenLabel(widget) {
    const fmt = (iso) => new Date(iso).toLocaleDateString(window.NeoI18n.getLocale(), { month: 'short', day: 'numeric' });
    return widget.lastUsedAt ? t('last read {date}', { date: fmt(widget.lastUsedAt) }) : t('paired {date}', { date: fmt(widget.createdAt) });
  }

  function openWidget() {
    if (open) { open.focus(); return; }
    const bd = document.createElement('div');
    bd.className = 'modal-backdrop hosted-widget';
    bd.tabIndex = -1;
    bd.innerHTML = `
      <div class="modal hosted-widget-modal" role="dialog" aria-labelledby="hosted-widget-title">
        <h2 id="hosted-widget-title" style="font-size:16px">${t('iPhone Widget')}</h2>
        <div class="hw-lead">
          <p>${t('A Home Screen widget can show your words for today, the book\u2019s total and both goals. Add the NEO writing widget in the Claude app; it shows a six-letter code. Type the code here.')}</p>
        </div>
        <div class="hw-pair">
          <input class="hw-code" type="text" inputmode="text" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="7" aria-label="${t('Pairing code')}"/>
          <button class="hw-pair-btn btn-gold">${t('Pair')}</button>
        </div>
        <p class="hh-note hw-note"></p>
        <ul class="hw-list"></ul>
        <p class="hw-empty" hidden>${t('No widget is paired yet.')}</p>
        <div class="hh-actions">
          <span class="hh-note"></span>
          <button class="hw-close btn-quiet">${t('Close')}</button>
        </div>
      </div>`;
    document.body.appendChild(bd);
    open = bd;
    const code = bd.querySelector('.hw-code');
    const pairButton = bd.querySelector('.hw-pair-btn');
    const note = bd.querySelector('.hw-note');
    const list = bd.querySelector('.hw-list');
    const empty = bd.querySelector('.hw-empty');
    const close = () => { bd.remove(); open = null; watching = 99; };

    async function refresh() {
      let widgets = [];
      try { widgets = await window.neo.listWidgets(); } catch (err) { note.textContent = String((err && err.message) || err); }
      list.innerHTML = '';
      empty.hidden = widgets.length > 0;
      for (const w of widgets) {
        const li = document.createElement('li');
        const name = document.createElement('span');
        name.textContent = w.label;
        const when = document.createElement('span');
        when.className = 'hw-when';
        when.textContent = whenLabel(w);
        const remove = document.createElement('button');
        remove.className = 'btn-quiet';
        remove.textContent = t('Unpair');
        remove.onclick = async () => {
          remove.disabled = true;
          try { await window.neo.removeWidget(w.id); } catch (err) { note.textContent = String((err && err.message) || err); }
          await refresh();
        };
        li.append(name, when, remove);
        list.appendChild(li);
      }
    }

    async function pair() {
      const typed = code.value.trim();
      if (!typed) { code.focus(); return; }
      pairButton.disabled = true;
      note.textContent = t('Pairing…');
      try {
        const paired = await window.neo.pairWidget(typed);
        if (paired) {
          note.textContent = t('Paired. The widget fills in within a minute.');
          code.value = '';
          await refresh();
          watchForTheWidget();
        } else {
          note.textContent = t('That code is not waiting to be paired. Codes last ten minutes; ask the widget for a new one.');
        }
      } catch (err) {
        note.textContent = String((err && err.message) || err);
      }
      pairButton.disabled = false;
    }

    // The widget's row appears once the phone has collected its token, a
    // few seconds after the code is typed: look for it while the dialog is open.
    let watching = 0;
    function watchForTheWidget() {
      const before = list.children.length;
      const look = async () => {
        if (!open || watching++ > 20) return;
        await refresh();
        if (list.children.length === before) setTimeout(look, 3000);
      };
      watching = 0;
      setTimeout(look, 3000);
    }

    pairButton.onclick = pair;
    code.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); pair(); } });
    bd.querySelector('.hw-close').onclick = close;
    bd.addEventListener('click', (e) => { if (e.target === bd) close(); });
    bd.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
    refresh();
    code.focus();
  }

  hosted.openWidget = openWidget;
})();
