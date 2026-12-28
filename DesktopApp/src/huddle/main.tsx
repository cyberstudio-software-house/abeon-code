import '@fontsource/geist-sans/400.css';
import '@fontsource/geist-sans/500.css';
import '@fontsource/geist-mono/400.css';
import './huddle.css';
import ReactDOM from 'react-dom/client';
import { HuddleWidget } from './HuddleWidget';

document.documentElement.classList.toggle('huddle-opaque', navigator.platform.includes('Mac'));

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(<HuddleWidget />);
