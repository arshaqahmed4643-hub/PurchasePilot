const { ipcRenderer } = require('electron');

window.addEventListener('DOMContentLoaded', () => {
  for (const action of ['minimize', 'close']) {
    document.getElementById('startup-' + action).addEventListener('click', () => {
      ipcRenderer.send('startup-window-action', action);
    });
  }
});
