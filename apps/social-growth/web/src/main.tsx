import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import './styles/globals.css';
import './styles/neo-business.css';
import './styles/neo-operations.css';
import './styles/neo-collaboration.css';
import App from './App';
import { ROUTER_BASE } from '@/lib/appBase';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter basename={ROUTER_BASE}><App /></BrowserRouter>
  </React.StrictMode>,
);
