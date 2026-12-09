import { Link, Navigate, useParams } from 'react-router-dom';
import { useData } from '../lib/data';
import { foldersFor, homeAppsFor, ICONS, type AppDef, type FolderDef } from '../lib/apps';

function AppIcon({ app, color }: { app: AppDef; color: string }) {
  return (
    <Link to={app.to} className="hs-app">
      <span className="hs-tile" style={{ background: color }}><span className="hs-glyph">{ICONS[app.icon]}</span></span>
      <span className="hs-label">{app.label}</span>
    </Link>
  );
}

function FolderIcon({ folder }: { folder: FolderDef }) {
  return (
    <Link to={`/apps/${folder.id}`} className="hs-app">
      <span className="hs-tile hs-folder">
        {folder.apps.slice(0, 9).map((a) => <span key={a.id} className="hs-mini" style={{ background: folder.color }}><span className="hs-glyph">{ICONS[a.icon]}</span></span>)}
      </span>
      <span className="hs-label">{folder.label}</span>
    </Link>
  );
}

/** Home screen: one folder per area, like an iPhone home screen. */
export function HomeScreen() {
  const { me, roles } = useData();
  const folders = foldersFor(roles);
  const solo = homeAppsFor(roles);
  if (folders.length === 1 && !solo.length) return <Navigate to={`/apps/${folders[0].id}`} replace />;
  const hour = new Date().getHours();
  return (
    <main className="hs">
      <div className="hs-greet">{hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'}, {(me.full_name ?? '').split(' ')[0]}</div>
      <div className="hs-grid">{folders.map((f) => <FolderIcon key={f.id} folder={f} />)}{solo.map((a) => <AppIcon key={a.id} app={a} color={a.color} />)}</div>
    </main>
  );
}

/** An opened folder: its apps as icons. */
export function FolderScreen() {
  const { folder: id } = useParams();
  const { roles } = useData();
  const folders = foldersFor(roles);
  const folder = folders.find((f) => f.id === id);
  if (!folder) return <Navigate to="/" replace />;
  return (
    <main className="hs">
      <div className="hs-folder-title">{folder.label}</div>
      <div className="hs-grid">{folder.apps.map((a) => <AppIcon key={a.id} app={a} color={folder.color} />)}</div>
    </main>
  );
}
