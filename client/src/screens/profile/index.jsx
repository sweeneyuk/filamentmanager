import { LogOut, MonitorX, Shield, User } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useAlert } from '../../contexts/AlertContext';
import PageHeader from '../../ui/shell/PageHeader';
import Card from '../../ui/Card';
import Button from '../../ui/Button';
import StatusPill from '../../ui/StatusPill';
import '../login/auth.css';

export default function Profile() {
  const { user, logout, signOutEverywhere } = useAuth();
  const { showAlert, showConfirm } = useAlert();
  const everywhere = () => showConfirm('Sign out everywhere', 'This signs you out on every device, including this one. The Stream Deck plugin signs itself back in.', async () => {
    try {
      await signOutEverywhere();
    } catch (err) {
      showAlert('Error', err.response?.data?.error || 'Could not sign out everywhere', true);
    }
  });
  return (
    <>
      <PageHeader title="Profile" />
      <div className="au-profile">
        <Card className="au-profile__who">
          <span className="au-avatar" aria-hidden="true"><User size={40} /></span>
          <h2>{user?.username}</h2>
          {user?.is_admin === 1 && <StatusPill tone="warning"><Shield size={14} aria-hidden="true" /> Admin</StatusPill>}
          <Button variant="danger" icon={LogOut} onClick={logout}>Sign out</Button>
          <Button variant="outline" icon={MonitorX} onClick={everywhere}>Sign out everywhere</Button>
        </Card>
        <Card>
          <h3>Account details</h3>
          <p>You are currently logged in as <strong>{user?.username}</strong>.</p>
          <p>If you signed in via Authentik (SSO), logging out here will only end your local Filament Manager session.</p>
          <p>A login runs out after 30 days without use. If a device is lost, sign out everywhere.</p>
        </Card>
      </div>
    </>
  );
}
