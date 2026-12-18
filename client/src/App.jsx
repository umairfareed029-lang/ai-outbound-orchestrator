import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './auth';
import Layout from './components/Layout';
import { Loading } from './components/ui';
import { Login, Forgot, Reset, Setup } from './pages/Auth';
import CampaignsList from './pages/CampaignsList';
import NewCampaign from './pages/NewCampaign';
import CampaignView from './pages/CampaignView';
import LeadsPage from './pages/LeadsPage';
import LeadDetail from './pages/LeadDetail';
import Inboxes from './pages/Inboxes';
import { RepliesList, ReplyReview } from './pages/Replies';
import Providers from './pages/Providers';
import Users from './pages/Users';
import Settings from './pages/Settings';
import Profile from './pages/Profile';
import Notifications from './pages/Notifications';
import NotFound from './pages/NotFound';

function Private({ children, admin }) {
  const { user, ready } = useAuth();
  const loc = useLocation();
  if (!ready) return <Loading />;
  if (!user) return <Navigate to="/login" replace state={{ from: loc.pathname }} />;
  if (admin && user.role !== 'admin') return <Navigate to="/campaigns" replace />;
  return children;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/forgot-password" element={<Forgot />} />
      <Route path="/reset-password" element={<Reset />} />
      <Route path="/setup" element={<Setup />} />
      <Route element={<Private><Layout /></Private>}>
        <Route index element={<Navigate to="/campaigns" replace />} />
        <Route path="/campaigns" element={<CampaignsList />} />
        <Route path="/campaigns/new" element={<NewCampaign />} />
        <Route path="/campaigns/:id/*" element={<CampaignView />} />
        <Route path="/leads" element={<LeadsPage />} />
        <Route path="/leads/:leadId" element={<LeadDetail />} />
        <Route path="/inboxes" element={<Inboxes />} />
        <Route path="/replies" element={<RepliesList />} />
        <Route path="/replies/:id" element={<ReplyReview />} />
        <Route path="/providers" element={<Private admin><Providers /></Private>} />
        <Route path="/users" element={<Private admin><Users /></Private>} />
        <Route path="/settings" element={<Settings />} />
        <Route path="/profile" element={<Profile />} />
        <Route path="/notifications" element={<Notifications />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
