import AjaxDataHandler from '@typo3/backend/ajax-data-handler.js';
import AjaxRequest from '@typo3/core/ajax/ajax-request.js';
import Notification from '@typo3/backend/notification.js';
import Persistent from '@typo3/backend/storage/persistent.js';

const SELECTOR = 'details.headliner';

// Remember in the settings of the backend user whether the box is collapsed. The PHP side reads it, so the box
// is rendered closed right away.
let wasOpen = true;
document.addEventListener('toggle', (event) => {
  const box = event.target;
  // The browser also fires "toggle" for the state the box was rendered with; only a real change is saved.
  if (box instanceof HTMLDetailsElement && box.matches('.headliner') && box.open !== wasOpen) {
    wasOpen = box.open;
    Persistent.set('headliner.collapsed', box.open ? 0 : 1);
  }
}, true);

// Hovering a heading marks all the headings of the same content element, and the element itself in the page module
// below: the headings of one element belong together.
let relatedGroup = null;
function clearRelated() {
  document.querySelectorAll('.headliner__item--related, .headliner-related-element').forEach((element) => {
    element.classList.remove('headliner__item--related', 'headliner-related-element');
  });
  relatedGroup = null;
}
document.addEventListener('mouseover', (event) => {
  const row = event.target instanceof Element ? event.target.closest('.headliner__item[data-headliner-group]') : null;
  const group = row?.dataset.headlinerGroup ?? null;
  if (group === relatedGroup) {
    return;
  }
  clearRelated();
  if (group === null) {
    return;
  }
  relatedGroup = group;
  document.querySelectorAll(`.headliner__item[data-headliner-group="${CSS.escape(group)}"]`).forEach((related) => {
    related.classList.add('headliner__item--related');
  });
  const element = document.querySelector(`.t3js-page-ce[data-uid="${CSS.escape(group)}"]`);
  if (element) {
    element.style.setProperty('--headliner-hue', row.style.getPropertyValue('--headliner-hue'));
    element.classList.add('headliner-related-element');
  }
});

// The page module only holds a placeholder: the page is checked here, afterwards, so the rendering of the frontend
// does not delay the page module. This also happens while the box is collapsed, so its summary shows the problems.
// The url and the error text are only on the placeholder; the box of the server, which replaces it, has neither. So
// they are read once, when the document is parsed, and kept for every later load.
let url;
let errorText = '';

// Gets the box from the server and puts it in the place of the current one. Keeps what the user did meanwhile: an
// open or closed box.
async function load() {
  const current = document.querySelector(SELECTOR);
  if (!url || !current) {
    return false;
  }
  try {
    const response = await new AjaxRequest(url)
      .withQueryArguments({ returnUrl: window.location.pathname + window.location.search })
      .get();
    const html = (await response.resolve()).trim();
    if (html === '') {
      // nothing to show for this page
      current.remove();
      return true;
    }
    const template = document.createElement('template');
    template.innerHTML = html;
    const box = template.content.firstElementChild;
    box.open = current.open;
    wasOpen = box.open;
    clearRelated();
    current.replaceWith(box);
    return true;
  } catch {
    const body = current.querySelector('.card-body');
    if (body) {
      body.replaceChildren(Object.assign(document.createElement('div'), {
        className: 'alert alert-warning',
        textContent: errorText,
      }));
    }
    current.querySelector('.headliner__loading-badge')?.remove();
    return false;
  }
}

// The TYPO3 backend loads its module scripts with `async`: with cached modules and a slow HTML response (page switch
// on a slow connection) this script can run while the page module is still being parsed, before the placeholder is
// there. So the first load waits for the placeholder, and only for it: it starts as soon as the parser has created it,
// not at the end of the document. The end of the document is the last chance, for a page without a placeholder.
function whenPlaceholder(callback) {
  if (document.querySelector(SELECTOR) || document.readyState !== 'loading') {
    callback();
    return;
  }

  let done = false;
  const run = () => {
    if (!done) {
      done = true;
      observer.disconnect();
      callback();
    }
  };
  const observer = new MutationObserver(() => {
    if (document.querySelector(SELECTOR)) {
      run();
    }
  });
  observer.observe(document, { childList: true, subtree: true });
  document.addEventListener('DOMContentLoaded', run, { once: true });
}

whenPlaceholder(() => {
  const placeholder = document.querySelector(SELECTOR);
  url = placeholder?.dataset.headlinerUrl;
  errorText = placeholder?.dataset.headlinerError ?? '';
  wasOpen = placeholder?.open ?? true;
  load();
});

// The page module changes content without loading the page again: hiding or showing an element, moving or
// dragging it. The structure changes with it, so the box is loaded again. Several changes in a row (or a change
// that is followed by a reload of the page module) give one request; one that arrives while the box is loading
// starts another load afterwards, as the first one may have read the page before the change.
let reloadTimer;
let loading = false;
let reloadAgain = false;
function reloadSoon() {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(async () => {
    if (loading) {
      reloadAgain = true;
      return;
    }
    loading = true;
    await load();
    loading = false;
    if (reloadAgain) {
      reloadAgain = false;
      reloadSoon();
    }
  }, 200);
}
// an element is hidden or shown (the core's own route, which does not fire the event of the DataHandler)
document.addEventListener('typo3:page-layout:hidden-content-count-changed', reloadSoon);
// a record was changed with the core's DataHandler (drag and drop of an element)
document.addEventListener('typo3:datahandler:process', reloadSoon);

// Changes the tag of a heading in the rich text through the route of the extension (the text is changed at the place
// the box names and saved through the DataHandler), then loads the box again, which shows what is in the text now.
// Resolves to whether the box was loaded again.
async function changeTagInText(select) {
  const box = select.closest(SELECTOR);
  const [table, uid, field, ordinal] = select.dataset.headlinerRte.split(':');
  try {
    await new AjaxRequest(box.dataset.headlinerRteUrl).post({
      table,
      uid,
      field,
      ordinal,
      tag: select.value,
      text: select.dataset.headlinerText,
    });
  } catch {
    // refused, or the text was changed since the box was drawn: say so, and show what is there now
    Notification.warning(box.dataset.headlinerRteError, '', 8);
    await load();
    return false;
  }
  return load();
}

// Changes the tag of a header through the core's DataHandler, then loads the box again so the structure and its
// problems are checked again.
document.addEventListener('change', (event) => {
  const select = event.target;
  if (!(select instanceof HTMLSelectElement) || !select.matches('.headliner select[data-headliner-edit]')) {
    return;
  }

  select.disabled = true;
  const restore = () => {
    select.value = select.dataset.current;
    select.disabled = false;
  };

  // a heading from the rich text of a content element: its tag is changed in the text itself
  if (select.dataset.headlinerRte) {
    changeTagInText(select).then((loaded) => loaded || restore()).catch(restore);
    return;
  }

  const [table, uid, field] = select.dataset.headlinerEdit.split(':');

  AjaxDataHandler.process({ data: { [table]: { [uid]: { [field]: select.value } } } })
    .then((result) => {
      if (result.hasErrors) {
        restore();
        return;
      }
      // a failed load shows its message in the box; the old box stays until the new one has arrived
      return load().then((loaded) => loaded || restore());
    })
    .catch(restore);
});
