import { POLICY_DOCUMENT_LIMIT } from './model.js';
import { downloadSensitive, fetchAccountData, requireSensitiveAccess } from './account-session.js';

export function setupPolicyDocuments(make) {
  const get = id => document.getElementById(id);
  const form = get('policy-upload-form');
  const file = get('policy-file');
  const upload = get('policy-upload');
  const list = get('policy-list');
  const feedback = get('policy-feedback');
  const viewer = get('policy-dialog');
  const frame = get('policy-preview');
  const download = get('policy-download');
  let documents = [];
  let uploading = false;
  let loadFailed = false;
  let refreshVersion = 0;

  download.addEventListener('click', downloadSensitive);

  async function openPolicy(entry) {
    if (!await requireSensitiveAccess()) return;
    const url = `/api/policy-documents/${encodeURIComponent(entry.id)}/pdf`;
    get('policy-dialog-title').textContent = entry.name;
    frame.src = url;
    download.href = url;
    download.download = entry.name;
    viewer.showModal();
  }

  function documentList(entries) {
    const items = make('ul', 'policy-list');
    for (const entry of entries) {
      const item = make('li');
      const button = make('button', 'link-button', entry.name);
      button.type = 'button';
      button.addEventListener('click', () => openPolicy(entry));
      item.append(button);
      items.append(item);
    }
    return items;
  }

  function renderLibrary() {
    list.replaceChildren(documents.length ? documentList(documents) :
      make('p', '', loadFailed ? 'Saved documents could not be loaded.' : 'No policy documents saved yet.'));
  }

  async function refresh() {
    const version = ++refreshVersion;
    try {
      const response = await fetchAccountData('/api/policy-documents');
      if (!response.ok) throw new Error('Could not load policy documents.');
      const saved = await response.json();
      if (version !== refreshVersion) return;
      documents = saved;
      loadFailed = false;
    } catch {
      if (version !== refreshVersion) return;
      loadFailed = true;
    }
    renderLibrary();
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (uploading) return;
    const entry = file.files[0];
    if (!entry || entry.size > POLICY_DOCUMENT_LIMIT) {
      feedback.textContent = 'Choose a PDF up to 20 MiB.';
      return;
    }
    uploading = file.disabled = upload.disabled = true;
    feedback.textContent = 'Saving PDF…';
    try {
      const response = await fetchAccountData('/api/policy-documents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/pdf', 'X-Policy-Name': encodeURIComponent(entry.name) },
        body: entry,
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not save the PDF.');
      refreshVersion++;
      documents = [result, ...documents.filter(document => document.id !== result.id)];
      renderLibrary();
      file.value = '';
      feedback.textContent = 'PDF saved. To link it, edit a purchase.';
    } catch (error) {
      feedback.textContent = error.message || 'Could not save the PDF.';
    } finally {
      uploading = file.disabled = upload.disabled = false;
    }
  });
  get('policy-close').addEventListener('click', () => viewer.close());
  viewer.addEventListener('close', () => {
    frame.removeAttribute('src');
    download.removeAttribute('href');
  });

  function renderEditor(purchase) {
    const choices = get('policy-choices');
    choices.replaceChildren();
    const linked = new Set(purchase?.policyDocumentIds);
    for (const entry of documents) {
      const label = make('label', 'policy-choice', entry.name);
      const checkbox = make('input');
      checkbox.type = 'checkbox';
      checkbox.value = entry.id;
      checkbox.checked = linked.has(entry.id);
      label.prepend(checkbox);
      choices.append(label);
    }
    get('policy-editor-hint').textContent = documents.length ? '' :
      loadFailed ? 'Saved documents could not be loaded.' : 'Upload PDFs in the Policy Documents tab before linking them.';
  }

  function selectedIds(previousIds = []) {
    const choices = [...get('policy-choices').querySelectorAll('input')];
    const available = new Set(choices.map(choice => choice.value));
    return [...previousIds.filter(id => !available.has(id)),
      ...choices.filter(choice => choice.checked).map(choice => choice.value)];
  }

  function linkedDocuments(purchase) {
    if (!purchase.policyDocumentIds?.length) return null;
    const group = make('section', 'linked-policies');
    const entries = documents.filter(entry => purchase.policyDocumentIds.includes(entry.id));
    group.append(make('h3', '', 'Linked policy documents'));
    if (entries.length) group.append(documentList(entries));
    if (entries.length < purchase.policyDocumentIds.length) {
      group.append(make('p', '', 'Some linked documents could not be loaded.'));
    }
    return group;
  }

  return { refresh, renderEditor, selectedIds, linkedDocuments };
}
