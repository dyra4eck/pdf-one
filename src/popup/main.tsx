import { useTheme } from '../theme';
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../styles/shared.css';
function Popup() {
  useTheme();
  const [message, setMessage] = React.useState('');
  async function openLocal() {
    await chrome.tabs.create({ url: chrome.runtime.getURL('editor.html') });
    window.close();
  }
  async function openCurrent() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url || !/^https?:\/\//i.test(tab.url)) {
      setMessage('Откройте PDF по ссылке или выберите файл с компьютера.');
      return;
    }
    await chrome.tabs.create({
      url: chrome.runtime.getURL('editor.html') + '?source=' + encodeURIComponent(tab.url),
    });
    window.close();
  }
  return (
    <main className="popup">
      <div className="brand">
        <span className="brand-mark">P</span>
        <div>
          <b>PDF.ONE</b>
          <small>Версия {chrome.runtime.getManifest().version}</small>
        </div>
      </div>
      <button className="primary" onClick={openLocal}>
        Открыть PDF с компьютера
      </button>
      <button className="secondary" onClick={openCurrent}>
        Открыть PDF из текущей вкладки
      </button>
      <p className="muted">Документы обрабатываются локально на устройстве.</p>
      {message && <p className="notice">{message}</p>}
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<Popup />);
