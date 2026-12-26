document.documentElement.dataset.probe = 'on';
addEventListener('probe', (e) => chrome.runtime.sendMessage(e.detail, (r) => { document.documentElement.dataset.answer = JSON.stringify(r); }));
