import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect } from 'vitest';
import BottomNav from './BottomNav';

describe('BottomNav', () => {
  it('renders 5 primary navigation destinations hidden at md+', () => {
    const { container } = render(
      <MemoryRouter>
        <BottomNav />
      </MemoryRouter>,
    );

    const nav = container.querySelector('nav');
    expect(nav?.className).toContain('md:hidden');
    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(5);
  });

  it('links to Log, Dashboard, History, Service, and Places in order', () => {
    render(
      <MemoryRouter>
        <BottomNav />
      </MemoryRouter>,
    );

    const hrefs = screen.getAllByRole('link').map((link) => link.getAttribute('href'));
    expect(hrefs).toEqual(['/', '/dashboard', '/history', '/maintenance', '/places']);
  });

  it.each(['/places', '/places/', '/map', '/map/', '/stations', '/stations/'])(
    'highlights Places and sets aria-current when route is %s',
    (route) => {
      render(
        <MemoryRouter initialEntries={[route]}>
          <BottomNav />
        </MemoryRouter>,
      );

      const links = screen.getAllByRole('link');
      const placesLink = links.find((link) => link.getAttribute('href') === '/places');
      const logLink = links.find((link) => link.getAttribute('href') === '/');

      expect(placesLink?.className).toContain('text-brand-primary-hover');
      expect(placesLink).toHaveAttribute('aria-current', 'page');
      expect(logLink?.className).toContain('text-gray-500');
      expect(logLink).not.toHaveAttribute('aria-current');
    },
  );

  it.each(['/maintenance', '/maintenance/', '/service', '/service/'])(
    'highlights Service and sets aria-current when route is %s',
    (route) => {
      render(
        <MemoryRouter initialEntries={[route]}>
          <BottomNav />
        </MemoryRouter>,
      );

      const links = screen.getAllByRole('link');
      const serviceLink = links.find((link) => link.getAttribute('href') === '/maintenance');
      const logLink = links.find((link) => link.getAttribute('href') === '/');

      expect(serviceLink?.className).toContain('text-brand-primary-hover');
      expect(serviceLink).toHaveAttribute('aria-current', 'page');
      expect(logLink?.className).toContain('text-gray-500');
      expect(logLink).not.toHaveAttribute('aria-current');
    },
  );

  it.each([
    ['/dashboard/', '/dashboard'],
    ['/history/', '/history'],
  ])('highlights primary tab when route %s has a trailing slash', (route, targetHref) => {
    render(
      <MemoryRouter initialEntries={[route]}>
        <BottomNav />
      </MemoryRouter>,
    );

    const links = screen.getAllByRole('link');
    const activeLink = links.find((link) => link.getAttribute('href') === targetHref);
    expect(activeLink?.className).toContain('text-brand-primary-hover');
    expect(activeLink).toHaveAttribute('aria-current', 'page');
  });

  it('does not render a service dot when urgentServiceStatus is null', () => {
    render(
      <MemoryRouter>
        <BottomNav urgentServiceStatus={null} />
      </MemoryRouter>,
    );

    expect(screen.queryByTestId('nav-service-dot')).not.toBeInTheDocument();
  });

  it('renders a red overdue dot and sr-only label when urgentServiceStatus is overdue', () => {
    render(
      <MemoryRouter>
        <BottomNav urgentServiceStatus="overdue" />
      </MemoryRouter>,
    );

    const dot = screen.getByTestId('nav-service-dot');
    expect(dot.className).toContain('bg-red-500');
    expect(screen.getByText('nav.serviceOverdueSr')).toHaveClass('sr-only');
  });

  it('renders an orange due-soon dot and sr-only label when urgentServiceStatus is due_soon', () => {
    render(
      <MemoryRouter>
        <BottomNav urgentServiceStatus="due_soon" />
      </MemoryRouter>,
    );

    const dot = screen.getByTestId('nav-service-dot');
    expect(dot.className).toContain('bg-orange-500');
    expect(screen.getByText('nav.serviceDueSoonSr')).toHaveClass('sr-only');
  });
});
