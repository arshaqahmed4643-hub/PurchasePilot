import { fetchAccountData, requireSensitiveAccess } from './account-session.js';

const sections = [
  ['purchases', 'Purchases'], ['photos', 'Receipt photos'], ['receiptPdfs', 'Receipt PDFs'],
  ['receiptEmails', 'Receipt emails'], ['policies', 'Policy PDFs'], ['warranties', 'Protection plans'],
  ['refunds', 'Refunds'], ['budgets', 'Budgets'], ['categories', 'Custom categories'],
  ['preferences', 'Saved preferences'], ['reminders', 'Dismissed reminders'],
];

export function setupBackup() {
  const $ = id => document.getElementById(id);
  const create = $('create-backup');
  const restore = $('restore-backup');
  const input = $('backup-file');
  const status = $('backup-status');
  const dialog = $('backup-review');
  const apply = $('backup-apply');
  const cancel = $('backup-cancel');
  const error = $('backup-error');
  let review;
  let file;
  let applying = false;
  const restoredKey = 'purchasepilot:backup-restored';

  function report(message) {
    status.textContent = message;
    status.hidden = !message;
  }

  async function request(path, options) {
    const response = await fetchAccountData(path, options);
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new Error(result.error || 'The backup request failed. Try again.');
    }
    return response;
  }

  async function prepare(operation) {
    create.disabled = restore.disabled = true;
    report('');
    try {
      if (await requireSensitiveAccess()) await operation();
    } catch (failure) {
      report(failure.message);
    } finally {
      create.disabled = restore.disabled = false;
    }
  }

  try {
    if (sessionStorage.getItem(restoredKey)) {
      sessionStorage.removeItem(restoredKey);
      report('Backup restored.');
    }
  } catch {
    // Restoring still works when browser storage is unavailable.
  }

  create.addEventListener('click', () => prepare(async () => {
    report('Creating backup…');
    const response = await request('/api/backup');
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement('a');
    link.href = url;
    link.download = 'PurchasePilot-backup-' + new Date().toISOString().slice(0, 10) + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    report('Backup download started.');
  }));

  restore.addEventListener('click', () => input.click());
  input.addEventListener('change', () => {
    const selected = input.files[0];
    input.value = '';
    if (!selected) return;
    void prepare(async () => {
      report('Validating backup…');
      const response = await request('/api/backup/preview', { method: 'POST', body: selected });
      review = await response.json();
      file = selected;
      $('backup-review-date').textContent = 'Created ' + new Date(review.createdAt).toLocaleString();
      const items = sections.map(([key, label]) => {
        const item = document.createElement('li');
        item.textContent = label + ': ' + review[key];
        return item;
      });
      $('backup-review-contents').replaceChildren(...items);
      $('backup-review-message').textContent = review.replacesData
        ? 'Restoring will replace this account’s purchases, files, refunds, warranties, budgets, and preferences.'
        : 'Restore this data into the current account?';
      apply.textContent = review.replacesData ? 'Replace data and restore' : 'Restore backup';
      apply.classList.toggle('danger', review.replacesData);
      apply.classList.toggle('primary', !review.replacesData);
      apply.disabled = false;
      error.hidden = true;
      report('');
      dialog.showModal();
    });
  });

  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => { if (applying) event.preventDefault(); });
  dialog.addEventListener('close', () => { review = file = undefined; });
  $('backup-restore-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (!review || applying) return;
    applying = apply.disabled = cancel.disabled = true;
    error.hidden = true;
    try {
      await request('/api/backup', {
        method: 'POST',
        headers: { 'X-Backup-Review': review.token, 'X-Backup-Replace': review.replacesData ? 'yes' : 'no' },
        body: file,
      });
      try { sessionStorage.setItem(restoredKey, 'yes'); } catch {
        // Reload to refresh the current account even when browser storage is unavailable.
      }
      location.reload();
    } catch (failure) {
      error.textContent = failure.message + ' Close this dialog and select the backup again to retry.';
      error.hidden = false;
    } finally {
      applying = cancel.disabled = false;
    }
  });
}
