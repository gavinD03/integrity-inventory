import type { ReactNode } from 'react';
import type { Role } from './types';

// Simple line icons (24×24, white stroke on the colored tile).
const I = ({ children }: { children: ReactNode }) => (
  <svg viewBox="0 0 24 24" width="100%" height="100%" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>{children}</svg>
);
export const ICONS = {
  chart: <I><path d="M4 20V4" /><path d="M4 20h16" /><path d="m7 15 4-4 3 3 5-6" /></I>,
  box: <I><path d="M3 7.5 12 3l9 4.5v9L12 21l-9-4.5z" /><path d="m3 7.5 9 4.5 9-4.5M12 12v9" /></I>,
  cart: <I><path d="M3 4h2l2.2 10.5a1 1 0 0 0 1 .8h8.9a1 1 0 0 0 1-.8L20 8H6.2" /><circle cx="9" cy="19" r="1.4" /><circle cx="17" cy="19" r="1.4" /></I>,
  receive: <I><path d="M12 3v11m0 0-4-4m4 4 4-4" /><path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4" /></I>,
  ticket: <I><path d="M4 7a2 2 0 0 0 2-2h12a2 2 0 0 0 2 2v3a2 2 0 0 0 0 4v3a2 2 0 0 0-2 2H6a2 2 0 0 0-2-2v-3a2 2 0 0 0 0-4z" /><path d="M9 9h6M9 12h6M9 15h4" /></I>,
  audit: <I><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4V3h6v1" /><path d="m9 13 2 2 4-4" /></I>,
  plus: <I><path d="M12 5v14M5 12h14" /></I>,
  orders: <I><path d="M7 3h7l4 4v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" /><path d="M14 3v4h4M9 12h6M9 16h6" /></I>,
  newOrder: <I><path d="M7 3h7l4 4v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" /><path d="M14 3v4h4M12 11v6M9 14h6" /></I>,
  pull: <I><path d="M9 6h11M9 12h11M9 18h11" /><path d="m3.5 6 1 1 2-2M3.5 12l1 1 2-2M3.5 18l1 1 2-2" /></I>,
  wrench: <I><path d="M14.5 6.5a4 4 0 0 0 5 5L12 19a2.1 2.1 0 0 1-3-3l7.5-7.5a4 4 0 0 0-2-2z" /><path d="M14.5 6.5 17 4l3 3-2.5 2.5" /></I>,
  book: <I><path d="M5 4h9a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z" /><path d="M5 17a3 3 0 0 1 3-3h9M9 8h5" /></I>,
  truck: <I><path d="M3 6h11v10H3zM14 9h4l3 3v4h-7z" /><circle cx="7" cy="17.5" r="1.8" /><circle cx="17" cy="17.5" r="1.8" /></I>,
  done: <I><circle cx="12" cy="12" r="8.5" /><path d="m8.5 12 2.5 2.5 4.5-5" /></I>,
  sliders: <I><path d="M5 4v16M12 4v16M19 4v16" /><circle cx="5" cy="9" r="2" fill="currentColor" /><circle cx="12" cy="15" r="2" fill="currentColor" /><circle cx="19" cy="7" r="2" fill="currentColor" /></I>,
  gear: <I><circle cx="12" cy="12" r="3" /><path d="M12 2.5v3M12 18.5v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2.5 12h3M18.5 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1" /></I>,
  tag: <I><path d="M3 12V4h8l9.5 9.5a1.5 1.5 0 0 1 0 2L15 21a1.5 1.5 0 0 1-2 0z" /><circle cx="7.5" cy="8" r="1.4" /></I>,
  stack: <I><path d="m12 3 9 4.5-9 4.5-9-4.5z" /><path d="m3 12 9 4.5 9-4.5M3 16.5 12 21l9-4.5" /></I>,
  upload: <I><path d="M12 15V4m0 0-4 4m4-4 4 4" /><path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4" /></I>,
  swap: <I><path d="M4 8h13l-3-3M20 16H7l3 3" /></I>,
  search: <I><circle cx="10.5" cy="10.5" r="6" /><path d="m15 15 5 5" /></I>,
  printer: <I><path d="M7 9V3h10v6" /><rect x="3" y="9" width="18" height="8" rx="1.5" /><path d="M7 14h10v7H7z" /><path d="M17.5 12h.01" /></I>,
  barcode: <I><path d="M4 5v14M7 5v14M10 5v14M14 5v14M17 5v14M20 5v14" /></I>,
  log: <I><rect x="5" y="3" width="14" height="18" rx="1.5" /><path d="M5 8h14M5 12h14M5 16h14M10 3v18" /></I>,
  play: <I><rect x="3" y="4" width="18" height="13" rx="2" /><path d="m10 8 5 2.5-5 2.5z" fill="currentColor" /><path d="M8 21h8M12 17v4" /></I>,
  grid: <I><rect x="4" y="4" width="6.5" height="6.5" rx="1.5" /><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" /><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" /><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" /></I>,
};

export interface AppDef { id: string; label: string; to: string; icon: keyof typeof ICONS; roles: Role[] }
export interface FolderDef { id: string; label: string; color: string; apps: AppDef[] }

const M: Role[] = ['manager', 'owner'];
/** Flip to true when the field and warehouse guides are ready; until then Training stays on managers' screens only. */
export const TRAINING_LIVE = false;

export const FOLDERS: FolderDef[] = [
  {
    id: 'inventory', label: 'Warehouse manager', color: 'linear-gradient(160deg, #2d7be0, #075fcd)',
    apps: [
      { id: 'stock', label: 'Stock', to: '/inventory', icon: 'box', roles: M },
      { id: 'reorder', label: 'Reorder', to: '/inventory?tab=reorder', icon: 'cart', roles: M },
      { id: 'receive', label: 'Receive', to: '/inventory?tab=receive', icon: 'receive', roles: M },
      { id: 'tickets', label: 'Tickets', to: '/tickets', icon: 'ticket', roles: M },
      { id: 'audits', label: 'Audits', to: '/audits', icon: 'audit', roles: M },
      { id: 'additem', label: 'Add item', to: '/items/new', icon: 'plus', roles: M },
      { id: 'pull', label: 'Pull list', to: '/pull', icon: 'pull', roles: ['dispatch', 'shop', ...M] },
      { id: 'buildmode', label: 'Build mode', to: '/build-mode', icon: 'stack', roles: ['shop', ...M] },
    ],
  },
  {
    id: 'sales', label: 'Sales', color: 'linear-gradient(160deg, #2c3a86, #182152)',
    apps: [
      { id: 'orders', label: 'Orders', to: '/orders', icon: 'orders', roles: ['sales', 'dispatch', 'shop', ...M] },
      { id: 'neworder', label: 'New order', to: '/orders/new', icon: 'newOrder', roles: ['sales', 'dispatch', ...M] },
      { id: 'lookbook', label: 'Lookbook', to: '/lookbook', icon: 'book', roles: ['sales', 'dispatch', 'shop', ...M] },
    ],
  },
  {
    id: 'tech', label: 'Tech', color: 'linear-gradient(160deg, #f2a33a, #d9731b)',
    apps: [
      { id: 'truck', label: 'Truck view', to: '/truck', icon: 'truck', roles: ['tech', ...M] },
      { id: 'scanjob', label: 'Scan job', to: '/scan-job', icon: 'done', roles: ['tech', 'shop', ...M] },
      { id: 'closejob', label: 'Close a job', to: '/job', icon: 'done', roles: ['tech', ...M] },
    ],
  },
  {
    id: 'print', label: 'Print', color: 'linear-gradient(160deg, #6b6f76, #2b2e33)',
    apps: [
      { id: 'print-logs', label: 'Maintenance logs', to: '/print/logs', icon: 'log', roles: M },
      { id: 'print-barcodes', label: 'Print barcodes', to: '/print/barcodes', icon: 'barcode', roles: M },
      { id: 'print-systems', label: 'System scan book', to: '/print/systems', icon: 'book', roles: ['shop', 'dispatch', ...M] },
      { id: 'print-jobs', label: 'Job labels', to: '/print/jobs', icon: 'printer', roles: ['dispatch', ...M] },
      { id: 'print-tickets', label: 'Tickets', to: '/print/tickets', icon: 'ticket', roles: M },
      { id: 'print-pull', label: 'Pull list', to: '/pull', icon: 'pull', roles: ['dispatch', 'shop', ...M] },
    ],
  },
  {
    id: 'settings', label: 'Settings', color: 'linear-gradient(160deg, #8e9aa3, #5d6870)',
    apps: [
      { id: 'invsettings', label: 'Inventory settings', to: '/inventory-settings', icon: 'sliders', roles: M },
      { id: 'company', label: 'Company settings', to: '/settings', icon: 'gear', roles: M },
      { id: 'quotes', label: 'Quotes', to: '/quotes', icon: 'tag', roles: M },
      { id: 'bulk', label: 'Bulk buy', to: '/bulk', icon: 'stack', roles: M },
      { id: 'buildbook', label: 'Build book', to: '/build-book', icon: 'book', roles: M },
    ],
  },
];

/** Apps that sit on the home screen by themselves, outside any folder. */
export const HOME_APPS: (AppDef & { color: string })[] = [
  { id: 'analytics', label: 'Analytics', to: '/analytics', icon: 'chart', roles: M, color: 'linear-gradient(160deg, #1f3b5c, #0f1f33)' },
  { id: 'training', label: 'Training/Build Data', to: '/training', icon: 'play', roles: TRAINING_LIVE ? ['shop', 'tech', ...M] : M, color: 'linear-gradient(160deg, #c2410c, #7c2d12)' },
];
export const homeAppsFor = (roles: Role[]) => HOME_APPS.filter((a) => a.roles.some((r) => roles.includes(r)));

/** Folders and apps any of these roles can open (empty folders are hidden). */
export function foldersFor(roles: Role[]): FolderDef[] {
  return FOLDERS.map((f) => ({ ...f, apps: f.apps.filter((a) => a.roles.some((r) => roles.includes(r))) })).filter((f) => f.apps.length);
}

/** The app (and its folder) a path belongs to, for the top bar. */
export function appForPath(path: string, search: string): { folder: FolderDef; app: AppDef } | null {
  const full = path + search;
  let best: { folder: FolderDef; app: AppDef; score: number } | null = null;
  for (const folder of FOLDERS) for (const app of folder.apps) {
    const [p, q] = app.to.split('?');
    const pathMatch = path === p || (p !== '/' && path.startsWith(`${p}/`) && !(p === '/orders' && path === '/orders/new'));
    if (!pathMatch) continue;
    const score = p.length + (q && full.includes(q) ? 100 : q ? -1000 : 0);
    if (!best || score > best.score) best = { folder, app, score };
  }
  if (path.startsWith('/items/') && !best) { const f = FOLDERS[0]; return { folder: f, app: f.apps[0] }; }
  return best && best.score > 0 ? { folder: best.folder, app: best.app } : null;
}
