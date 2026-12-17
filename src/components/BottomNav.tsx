import { JSX } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { History, LayoutDashboard, MapPin, PlusCircle, Wrench, type LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { UrgentMaintenanceStatus } from '../hooks/useUrgentMaintenanceStatus';

interface NavItem {
  path: string;
  label: string;
  icon: LucideIcon;
  matches?: string[];
  isService?: boolean;
}

interface BottomNavProps {
  urgentServiceStatus?: UrgentMaintenanceStatus;
}

const normalizePath = (p: string): string => (p.length > 1 ? p.replace(/\/+$/, '') || '/' : p);

/**
 * Mobile-first bottom navigation component.
 * Positioned fixed at the bottom of the screen.
 */
const BottomNav = ({ urgentServiceStatus = null }: BottomNavProps): JSX.Element => {
  const location = useLocation();
  const { t } = useTranslation();
  const currentPath = normalizePath(location.pathname);

  const navItems: NavItem[] = [
    { path: '/', label: t('nav.log'), icon: PlusCircle },
    { path: '/dashboard', label: t('nav.dashboard'), icon: LayoutDashboard },
    { path: '/history', label: t('nav.history'), icon: History },
    { path: '/maintenance', label: t('nav.service'), icon: Wrench, matches: ['/maintenance', '/service'], isService: true },
    { path: '/places', label: t('nav.places'), icon: MapPin, matches: ['/places', '/map', '/stations'] },
  ];

  return (
    <nav className="md:hidden glass-nav">
      <div className="grid items-center h-16" style={{ gridTemplateColumns: `repeat(${navItems.length}, minmax(0, 1fr))` }}>
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = item.matches
            ? item.matches.includes(currentPath)
            : currentPath === item.path;
          const showDot =
            Boolean(item.isService) &&
            (urgentServiceStatus === 'overdue' || urgentServiceStatus === 'due_soon');

          return (
            <Link
              key={item.path}
              to={item.path}
              aria-current={isActive ? 'page' : undefined}
              className={`flex flex-col items-center justify-center gap-0.5 w-full h-full transition-colors duration-200 active:scale-95 ${
                isActive
                  ? 'text-brand-primary-hover dark:text-brand-primary'
                  : 'text-gray-500 hover:text-brand-primary-hover dark:hover:text-brand-primary'
              }`}
            >
              <span className="relative inline-flex">
                <Icon size={18} strokeWidth={isActive ? 2.5 : 2} aria-hidden="true" />
                {showDot && (
                  <>
                    <span
                      data-testid="nav-service-dot"
                      aria-hidden="true"
                      className={`w-2 h-2 rounded-full ring-2 ring-white dark:ring-gray-800 absolute -top-0.5 -right-1 ${
                        urgentServiceStatus === 'overdue' ? 'bg-red-500' : 'bg-orange-500'
                      }`}
                    />
                    <span className="sr-only">
                      {t(
                        urgentServiceStatus === 'overdue'
                          ? 'nav.serviceOverdueSr'
                          : 'nav.serviceDueSoonSr',
                      )}
                    </span>
                  </>
                )}
              </span>
              <span className="text-[10px] leading-tight px-0.5 w-full text-center font-semibold tracking-normal truncate">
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
