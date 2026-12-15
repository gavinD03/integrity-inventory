import { useEffect, useState } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import type { Session } from '@supabase/supabase-js';
import { supabase } from './lib/supabase';
import { DataProvider, rolesOf } from './lib/data';
import type { Profile, Role } from './lib/types';
import Login from './pages/Login';
import OfficeLayout from './components/OfficeLayout';
import TechHome from './pages/tech/TechHome';
import CloseJob from './pages/tech/CloseJob';
import ScanJob from './pages/tech/ScanJob';
import Dashboard from './pages/office/Dashboard';
import ItemEdit from './pages/office/ItemEdit';
import BulkBuy from './pages/office/BulkBuy';
import Tickets from './pages/office/Tickets';
import AuditList from './pages/office/AuditList';
import AuditRun from './pages/office/AuditRun';
import Settings from './pages/office/Settings';
import InventorySettings from './pages/office/InventorySettings';
import PrintLogs from './pages/print/PrintLogs';
import PrintBarcodes from './pages/print/PrintBarcodes';
import PrintJobs from './pages/print/PrintJobs';
import PrintTickets from './pages/print/PrintTickets';
import PrintSystems from './pages/print/PrintSystems';
import Analytics from './pages/office/Analytics';
import Training from './pages/office/Training';
import { TRAINING_LIVE } from './lib/apps';
import QuotesPage from './pages/office/quotes/QuotesPage';
import BuildBook from './pages/office/BuildBook';
import Orders from './pages/office/Orders';
import OrderEdit from './pages/office/OrderEdit';
import PullList from './pages/office/PullList';
import Shop from './pages/office/Shop';
import Lookbook from './pages/office/Lookbook';
import { FolderScreen, HomeScreen } from './pages/Home';

export default function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [me, setMe] = useState<Profile | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!session) { setMe(null); return; }
    supabase.from('profiles').select('*').eq('id', session.user.id).single().then(({ data, error }) => {
      if (error) setProfileError(error.message);
      else setMe(data as Profile);
    });
  }, [session]);

  if (session === undefined) return <div className="center-msg">Loading…</div>;
  if (!session) return <Login />;
  if (profileError) return <div className="center-msg">Couldn't load your account: {profileError}</div>;
  if (!me) return <div className="center-msg">Loading…</div>;

  const roles = rolesOf(me);
  const manager = me.role === 'manager' || me.role === 'owner';
  const has = (...r: Role[]) => roles.some((x) => r.includes(x));

  if (!manager && roles.every((r) => r === 'tech')) {
    return (
      <DataProvider me={me}>
        <Routes>
          <Route path="/" element={<TechHome />} />
          <Route path="/job" element={<CloseJob />} />
          <Route path="/scan-job" element={<ScanJob />} />
          {TRAINING_LIVE && <Route path="/training" element={<Training />} />}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </DataProvider>
    );
  }

  // Sales, dispatch and shop get the build workflow; a tech role on top adds the truck screens.
  if (!manager) {
    return (
      <DataProvider me={me}>
        <Routes>
          <Route element={<OfficeLayout />}>
            <Route path="/" element={<HomeScreen />} />
            <Route path="/apps/:folder" element={<FolderScreen />} />
            <Route path="/orders" element={<Orders />} />
            <Route path="/orders/new" element={<OrderEdit />} />
            <Route path="/orders/:id" element={<OrderEdit />} />
            <Route path="/lookbook" element={<Lookbook />} />
            {has('dispatch', 'shop') && <Route path="/pull" element={<PullList />} />}
            {has('shop') && <Route path="/shop" element={<Shop buildMode key="build-mode" />} />}
            {has('shop') && <Route path="/build-mode" element={<Shop buildMode key="build-mode" />} />}
            {has('dispatch') && <Route path="/print/jobs" element={<PrintJobs />} />}
            {has('dispatch', 'shop') && <Route path="/print/systems" element={<PrintSystems />} />}
            {TRAINING_LIVE && has('shop', 'tech') && <Route path="/training" element={<Training />} />}
          </Route>
          {has('tech') && <Route path="/truck" element={<TechHome />} />}
          {has('tech') && <Route path="/job" element={<CloseJob />} />}
          {has('tech', 'shop') && <Route path="/scan-job" element={<ScanJob />} />}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </DataProvider>
    );
  }

  return (
    <DataProvider me={me}>
      <Routes>
        <Route element={<OfficeLayout />}>
          <Route path="/" element={<HomeScreen />} />
          <Route path="/apps/:folder" element={<FolderScreen />} />
          <Route path="/inventory" element={<Dashboard />} />
          <Route path="/orders" element={<Orders />} />
          <Route path="/orders/new" element={<OrderEdit />} />
          <Route path="/orders/:id" element={<OrderEdit />} />
          <Route path="/pull" element={<PullList />} />
          <Route path="/shop" element={<Shop buildMode key="build-mode" />} />
          <Route path="/build-mode" element={<Shop buildMode key="build-mode" />} />
          <Route path="/build-book" element={<BuildBook />} />
          <Route path="/lookbook" element={<Lookbook />} />
          <Route path="/items/new" element={<ItemEdit />} />
          <Route path="/items/:id" element={<ItemEdit />} />
          <Route path="/bulk" element={<BulkBuy />} />
          <Route path="/tickets" element={<Tickets />} />
          <Route path="/audits" element={<AuditList />} />
          <Route path="/audits/:id" element={<AuditRun />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/inventory-settings" element={<InventorySettings />} />
          <Route path="/print/logs" element={<PrintLogs />} />
          <Route path="/print/barcodes" element={<PrintBarcodes />} />
          <Route path="/print/jobs" element={<PrintJobs />} />
          <Route path="/print/tickets" element={<PrintTickets />} />
          <Route path="/print/systems" element={<PrintSystems />} />
          <Route path="/analytics" element={<Analytics />} />
          <Route path="/training" element={<Training />} />
          <Route path="/quotes" element={<QuotesPage />} />
        </Route>
        <Route path="/truck" element={<TechHome />} />
        <Route path="/job" element={<CloseJob />} />
        <Route path="/scan-job" element={<ScanJob />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </DataProvider>
  );
}
