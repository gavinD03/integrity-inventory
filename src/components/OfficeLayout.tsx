import { useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { useData } from '../lib/data';
import { ROLE_LABEL } from '../lib/format';
import ChangePassword from './ChangePassword';

export default function OfficeLayout() {
  const { me } = useData();
  const [pw, setPw] = useState(false);
  const all = [
    { to: '/', label: 'Inventory', end: true, roles: ['manager', 'owner'] },
    { to: '/orders', label: 'Orders', roles: ['sales', 'dispatch', 'shop', 'manager', 'owner'] },
    { to: '/pull', label: 'Pull list', roles: ['dispatch', 'shop', 'manager', 'owner'] },
    { to: '/shop', label: 'Shop', roles: ['shop', 'manager', 'owner'] },
    { to: '/build-book', label: 'Build book', roles: ['manager', 'owner'] },
    { to: '/tickets', label: 'Tickets', roles: ['manager', 'owner'] },
    { to: '/audits', label: 'Audits', roles: ['manager', 'owner'] },
    { to: '/quotes', label: 'Quotes', roles: ['manager', 'owner'] },
    { to: '/bulk', label: 'Bulk buy', roles: ['manager', 'owner'] },
    { to: '/inventory-settings', label: 'Inventory settings', roles: ['manager', 'owner'] },
    { to: '/settings', label: 'Company settings', roles: ['manager', 'owner'] },
    { to: '/truck', label: 'Tech view', roles: ['manager', 'owner'] },
  ];
  const links = all.filter((l) => l.roles.includes(me.role));
  return (
    <>
      <header className="topbar">
        <div className="brand">Integrity Inventory</div>
        <nav className="nav" aria-label="Main">
          {links.map((l) => (
            <NavLink key={l.to} to={l.to} end={l.end} className={({ isActive }) => (isActive ? 'active' : '')}>{l.label}</NavLink>
          ))}
        </nav>
        <div className="who">
          <span>{me.full_name} · {ROLE_LABEL[me.role] ?? me.role}</span>
          <button className="linkbtn" onClick={() => setPw(true)}>Change password</button>
          <button className="linkbtn" onClick={() => supabase.auth.signOut()}>Sign out</button>
        </div>
      </header>
      <Outlet />
      {pw && <ChangePassword onClose={() => setPw(false)} />}
    </>
  );
}
