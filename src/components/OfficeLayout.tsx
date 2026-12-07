import { useState } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { useData } from '../lib/data';
import { ROLE_LABEL } from '../lib/format';
import { appForPath, foldersFor, ICONS } from '../lib/apps';
import ChangePassword from './ChangePassword';

/** Slim bar: Home button, where you are (folder › app), and the account menu. No row of tabs. */
export default function OfficeLayout() {
  const { me, roles } = useData();
  const loc = useLocation();
  const [pw, setPw] = useState(false);
  const [menu, setMenu] = useState(false);
  const here = appForPath(loc.pathname, loc.search);
  const onHome = loc.pathname === '/';
  const folderId = loc.pathname.startsWith('/apps/') ? loc.pathname.split('/')[2] : null;
  const folder = folderId ? foldersFor(roles).find((f) => f.id === folderId) : here?.folder;
  const single = foldersFor(roles).length === 1;

  return (
    <>
      <header className="topbar slim">
        {!onHome && !(single && folderId) && (
          <Link to={single ? `/apps/${foldersFor(roles)[0].id}` : '/'} className="home-btn" aria-label="Home">
            <span className="hs-glyph" style={{ width: 22, height: 22 }}>{ICONS.grid}</span>
          </Link>
        )}
        <nav className="crumbs" aria-label="Breadcrumb">
          {onHome && <span className="brand">Integrity Inventory</span>}
          {!onHome && folder && (here || folderId) && (
            folderId ? <span className="brand">{folder.label}</span>
              : <><Link to={`/apps/${folder.id}`}>{folder.label}</Link><span aria-hidden> › </span><span className="brand">{here?.app.label}</span></>
          )}
          {!onHome && !folder && <span className="brand">Integrity Inventory</span>}
        </nav>
        <div className="who">
          <button className="linkbtn" aria-expanded={menu} onClick={() => setMenu(!menu)}>{me.full_name} · {roles.map((r) => ROLE_LABEL[r] ?? r).join(' + ')} ▾</button>
          {menu && (
            <div className="menu" role="menu" onMouseLeave={() => setMenu(false)}>
              <button role="menuitem" onClick={() => { setMenu(false); setPw(true); }}>Change password</button>
              <button role="menuitem" onClick={() => supabase.auth.signOut()}>Sign out</button>
            </div>
          )}
        </div>
      </header>
      <Outlet />
      {pw && <ChangePassword onClose={() => setPw(false)} />}
    </>
  );
}
