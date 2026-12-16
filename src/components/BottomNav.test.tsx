import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect } from 'vitest';
import BottomNav from './BottomNav';

describe('BottomNav', () => {
  it('renders 4 primary navigation destinations', () => {
    render(
      <MemoryRouter>
        <BottomNav />
      </MemoryRouter>
    );

    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(4);
  });

  it('links to Log, Dashboard, History, and Places', () => {
    render(
      <MemoryRouter>
        <BottomNav />
      </MemoryRouter>
    );

    const hrefs = screen.getAllByRole('link').map((link) => link.getAttribute('href'));
    expect(hrefs).toEqual(['/', '/dashboard', '/history', '/places']);
  });

  it.each(['/places', '/places/', '/map', '/map/', '/stations', '/stations/'])('highlights Places when route is %s', (route) => {
    render(
      <MemoryRouter initialEntries={[route]}>
        <BottomNav />
      </MemoryRouter>
    );

    const links = screen.getAllByRole('link');
    const placesLink = links.find((link) => link.getAttribute('href') === '/places');
    const logLink = links.find((link) => link.getAttribute('href') === '/');

    expect(placesLink?.className).toContain('text-brand-primary-hover');
    expect(logLink?.className).toContain('text-gray-500');
  });

  it.each([
    ['/dashboard/', '/dashboard'],
    ['/history/', '/history'],
  ])('highlights primary tab when route %s has a trailing slash', (route, targetHref) => {
    render(
      <MemoryRouter initialEntries={[route]}>
        <BottomNav />
      </MemoryRouter>
    );

    const links = screen.getAllByRole('link');
    const activeLink = links.find((link) => link.getAttribute('href') === targetHref);
    expect(activeLink?.className).toContain('text-brand-primary-hover');
  });
});
