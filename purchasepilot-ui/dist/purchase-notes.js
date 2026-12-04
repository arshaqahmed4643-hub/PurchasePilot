const inlineFormatting = /(\*{1,3})(?!\s)([^*\n]+?)(?<!\s)\1(?!\*)/g;

function appendInline(parent, line) {
  let offset = 0;
  for (const match of line.matchAll(inlineFormatting)) {
    const [source, markers, text] = match;
    parent.append(line.slice(offset, match.index));
    const formatted = document.createElement(markers.length === 1 ? 'em' : 'strong');
    if (markers.length === 3) {
      const emphasis = document.createElement('em');
      emphasis.textContent = text;
      formatted.append(emphasis);
    } else {
      formatted.textContent = text;
    }
    parent.append(formatted);
    offset = match.index + source.length;
  }
  parent.append(line.slice(offset));
}

export function renderPurchaseNotes(value) {
  const content = document.createElement('div');
  content.className = 'purchase-notes';
  let list;
  for (const line of (value || '—').split(/\r?\n/)) {
    const bullet = line.match(/^[-*] +(.+)$/);
    if (bullet) {
      if (!list) {
        list = document.createElement('ul');
        content.append(list);
      }
      const item = document.createElement('li');
      appendInline(item, bullet[1]);
      list.append(item);
    } else {
      list = undefined;
      const paragraph = document.createElement('p');
      appendInline(paragraph, line || '\u00a0');
      content.append(paragraph);
    }
  }
  return content;
}

export function setupPurchaseNotes(editor) {
  editor.parentElement.querySelector('.purchase-note-tools').addEventListener('click', event => {
    const button = event.target.closest('[data-note-format]');
    if (!button) return;

    const format = button.dataset.noteFormat;
    const { value } = editor;
    let { selectionStart: start, selectionEnd: end } = editor;
    let replacement;
    let selection;

    if (format === 'list') {
      start = value.slice(0, start).lastIndexOf('\n') + 1;
      const lineEnd = value.indexOf('\n', end);
      end = lineEnd === -1 ? value.length : lineEnd;
      replacement = (value.slice(start, end) || 'List item').split('\n')
        .map(line => /^[-*] /.test(line) ? line : '- ' + line).join('\n');
      selection = [start + 2, start + replacement.length];
    } else {
      const marker = format === 'bold' ? '**' : '*';
      const text = value.slice(start, end) || 'text';
      replacement = marker + text + marker;
      selection = [start + marker.length, start + marker.length + text.length];
    }

    editor.focus();
    if (value.length - (end - start) + replacement.length > editor.maxLength) return;
    editor.setRangeText(replacement, start, end, 'select');
    editor.setSelectionRange(...selection);
  });
}
