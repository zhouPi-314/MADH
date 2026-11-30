import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App';
import { UiSettingsProvider } from './i18n';
import './styles.css';

const root = document.getElementById('root');
if (!root) {
  throw new Error('root element was not found');
}

createRoot(root).render(
  <StrictMode>
    <UiSettingsProvider>
      <App />
    </UiSettingsProvider>
  </StrictMode>,
);
