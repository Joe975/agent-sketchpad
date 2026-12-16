import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import ErrorBoundary from './ErrorBoundary.jsx';
import { applyTheme, readTheme } from './theme.js';
import './styles.css';

applyTheme(readTheme());
createRoot(document.getElementById('root')).render(<ErrorBoundary><App /></ErrorBoundary>);
