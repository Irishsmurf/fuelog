import { JSX } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { History, LayoutDashboard, MapPin, PlusCircle, type LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

interface NavItem {
  path: string;
  label: string;
  icon: LucideIcon;
  matches?: string[];
}

const normalizePath = (p: string): string => (p.length > 1 ? p.replace(/\/+$/, '') || '/' : p);

/**
 * Mobile-first bottom navigation component.
 * Positioned fixed at the bottom of the screen.
 */
const BottomNav = (): JSX.Element => {
  const location = useLocation();
  const { t } = useTranslation();
  const currentPath = normalizePath(location.pathname);

  const navItems: NavItem[] = [
    { path: '/', label: t('nav.log'), icon: PlusCircle },
    { path: '/dashboard', label: t('nav.dashboard'), icon: LayoutDashboard },
    { path: '/history', label: t('nav.history'), icon: History },
    { path: '/places', label: t('nav.places'), icon: MapPin, matches: ['/places', '/map', '/stations'] },
  ];


  return (
    <nav className="sm:hidden glass-nav">
      <div className="grid items-center h-16" style={{ gridTemplateColumns: "repeat(" + navItems.length + ", minmax(0, 1fr))" }}>
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = item.matches
            ? item.matches.includes(currentPath)
            : currentPath === item.path;
          return (
            <Link
              key={item.path}
              to={item.path}
              className={`flex flex-col items-center justify-center gap-0.5 w-full h-full transition-colors duration-200 active:scale-95 ${
                isActive
                  ? 'text-brand-primary-hover dark:text-brand-primary'
                  : 'text-gray-500 hover:text-brand-primary-hover dark:hover:text-brand-primary'
              }`}
            >
              <Icon size={18} strokeWidth={isActive ? 2.5 : 2} />
              <span className="text-[11px] px-1 w-full text-center font-semibold tracking-wide truncate">
                {item.label}
              </span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
};

export default BottomNav;
