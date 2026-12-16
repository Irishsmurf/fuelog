import { JSX } from 'react';
import { useAuth } from '../context/AuthContext';
import Login from './Login';
import AuthenticatedApp from './AuthenticatedApp';

/** Component deciding Login vs AuthenticatedApp */
function AppContent(): JSX.Element {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="flex flex-col justify-center items-center min-h-screen bg-gray-50 dark:bg-brand-dark-surface gap-4 transition-colors duration-300">
        <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-brand-primary" />
        <p className="font-mono text-[10px] text-gray-500 dark:text-gray-400 uppercase tracking-[0.2em] animate-pulse">Fuelog</p>
      </div>
    );
  }
  return user ? <AuthenticatedApp /> : <Login />;
}

export default AppContent;