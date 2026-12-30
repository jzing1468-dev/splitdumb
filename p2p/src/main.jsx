import React from 'react';
import ReactDOM from 'react-dom/client';
import { I18nProvider } from '@splitdumb/ui';
import App from './App';
import '@splitdumb/ui/styles.css';

try {
  const savedTheme = localStorage.getItem('splitdumb_theme');
  if (savedTheme === 'dark' || savedTheme === 'light') {
    document.documentElement.dataset.theme = savedTheme;
  }
} catch {}

document.addEventListener('DOMContentLoaded', () => {
  ReactDOM.createRoot(document.getElementById('root')).render(
    <I18nProvider>
      <App />
    </I18nProvider>
  );
});