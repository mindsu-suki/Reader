import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import MobileApp from './mobile/MobileApp';
import { PanelApp } from './PanelApp';
import { isMobileRuntime } from './services/api';
import { getInitialPanelTab } from './store/useReaderStore';
import './index.css';

const panelTab = getInitialPanelTab();
const mobileMode = isMobileRuntime();

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    {mobileMode ? <MobileApp /> : panelTab ? <PanelApp initialTab={panelTab} /> : <App />}
  </React.StrictMode>,
);
