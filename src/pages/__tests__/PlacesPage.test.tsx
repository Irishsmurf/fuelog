import type { ReactNode } from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Timestamp } from 'firebase/firestore';
import type { DistanceUnit } from '@fuelog/core';
import type { Log, Station } from '../../utils/types';
import { mapInstances, resetMapLibreMock, type MockMap } from '../../test/maplibreMock';

vi.mock('maplibre-gl', () => import('../../test/maplibreMock'));

vi.mock('../../components/map/styleHelpers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../components/map/styleHelpers')>();
  return {
    ...actual,
    addStationImages: vi.fn(async (map: MockMap) => {
      map.addImage(actual.STATION_IMAGE);
      map.addImage(actual.UNASSIGNED_STATION_IMAGE);
    }),
  };
});

vi.mock('recharts', () => ({
  LineChart: ({ children }: { children?: ReactNode }) => <div data-testid="line-chart">{children}</div>,
  Line: () => <div />,
  XAxis: () => <div />,
  YAxis: () => <div />,
  CartesianGrid: () => <div />,
  Tooltip: () => <div />,
  ResponsiveContainer: ({ children }: { children?: ReactNode }) => <div data-testid="responsive-container">{children}</div>,
}));

vi.mock('../../context/ThemeContext', () => ({
  useTheme: () => ({ theme: 'light' }),
}));

let mockDistanceUnit: DistanceUnit = 'km';
vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    user: { uid: 'user-1', displayName: 'Test Driver' },
    profile: { homeCurrency: 'EUR', distanceUnit: mockDistanceUnit },
  }),
}));

vi.mock('../../hooks/useHomeCurrency', () => ({
  useHomeCurrency: () => ({ code: 'EUR', symbol: '€' }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, defOrOpts?: string | Record<string, unknown>, maybeOpts?: Record<string, unknown>) => {
      const opts = typeof defOrOpts === 'object' ? defOrOpts : maybeOpts;
      const template = typeof defOrOpts === 'string' ? defOrOpts : key;
      const filled = opts ? template.replace(/\{\{(\w+)\}\}/g, (_m, n) => String(opts[n] ?? '')) : template;
      return opts && 'count' in opts ? `${filled}:${opts.count}` : filled;
    },
  }),
}));

const mockFetchFuelLocations = vi.fn<() => Promise<Log[]>>();
const mockFetchUserStations = vi.fn<(logs: Log[]) => Promise<Station[]>>();
const mockFetchFuelLogsByStationId = vi.fn<(stationId: string, maxResults?: number) => Promise<Log[]>>();
const mockFetchStationById = vi.fn<(stationId: string) => Promise<Station | null>>();

vi.mock('../../firebase/firestoreService', () => ({
  fetchFuelLocations: () => mockFetchFuelLocations(),
  fetchUserStations: (logs: Log[]) => mockFetchUserStations(logs),
  fetchFuelLogsByStationId: (stationId: string, maxResults?: number) =>
    mockFetchFuelLogsByStationId(stationId, maxResults),
  fetchStationById: (stationId: string) => mockFetchStationById(stationId),
}));

const mockGetCurrentPosition = vi.fn();
vi.mock('../../utils/locationService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../utils/locationService')>();
  return {
    ...actual,
    getCurrentPosition: () => mockGetCurrentPosition(),
  };
});

import PlacesPage, { type PlacesPageProps } from '../PlacesPage';
import { logKeys } from '../../data/keys';

const makeLog = (id: string, extra: Partial<Log>): Log => ({
  id,
  userId: 'user-1',
  timestamp: Timestamp.fromDate(new Date('2025-02-01T12:00:00')),
  brand: 'Circle K',
  cost: 60,
  distanceKm: 500,
  fuelAmountLiters: 40,
  ...extra,
});

const stations: Station[] = [
  {
    id: 'st-1',
    osmId: 'node/1',
    name: 'Circle K Ranelagh',
    brand: 'Circle K',
    address: 'Ranelagh Road, Dublin 6',
    latitude: 53.325,
    longitude: -6.255,
    avgPrice: 1.729,
    lastPrice: 1.749,
    logCount: 4,
  },
  {
    id: 'st-2',
    osmId: 'node/2',
    name: 'Maxol Cork Street',
    brand: 'Maxol',
    address: 'Cork Street, Dublin 8',
    latitude: 53.337,
    longitude: -6.286,
    avgPrice: 1.689,
    lastPrice: 1.699,
    logCount: 2,
  },
];

const logs: Log[] = [
  makeLog('l1', { stationId: 'st-1', brand: 'Circle K', latitude: 53.3251, longitude: -6.2551 }),
  makeLog('l2', { stationId: 'st-2', brand: 'Maxol', latitude: 53.3371, longitude: -6.2861 }),
];

function renderPlaces(props: PlacesPageProps = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const result = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/places']}>
        <PlacesPage {...props} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { client, ...result };
}

describe('PlacesPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMapLibreMock();
    mockDistanceUnit = 'km';
    mockGetCurrentPosition.mockResolvedValue(null);
    mockFetchFuelLocations.mockResolvedValue(logs);
    mockFetchUserStations.mockResolvedValue(stations);
    mockFetchFuelLogsByStationId.mockResolvedValue([logs[0]]);
    mockFetchStationById.mockResolvedValue(stations[0]);
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('fetches via cached hooks, renders the station list (initialView="list"), and filters by search query', async () => {
    renderPlaces({ initialView: 'list' });

    await waitFor(() => {
      expect(screen.getByText('Circle K Ranelagh')).toBeInTheDocument();
      expect(screen.getByText('Maxol Cork Street')).toBeInTheDocument();
    });

    expect(mockFetchFuelLocations).toHaveBeenCalledTimes(1);
    expect(mockFetchUserStations).toHaveBeenCalledWith(logs);
    expect(screen.getByText('places.stationCount:2')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'nav.stations' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'nav.map' })).toHaveAttribute('aria-pressed', 'false');

    const searchInput = screen.getByPlaceholderText('places.searchPlaceholder');
    fireEvent.change(searchInput, { target: { value: 'dublin 8' } });

    expect(screen.queryByText('Circle K Ranelagh')).not.toBeInTheDocument();
    expect(screen.getByText('Maxol Cork Street')).toBeInTheDocument();
    expect(screen.getByText('places.stationCount:1')).toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: 'nonexistent' } });
    expect(screen.getByText('places.noMatches')).toBeInTheDocument();
    expect(screen.getByText('places.stationCount:0')).toBeInTheDocument();
  });

  it('displays station distances in the user preferred distanceUnit', async () => {
    mockDistanceUnit = 'mi';
    mockGetCurrentPosition.mockResolvedValue({ latitude: 53.325, longitude: -6.255 });

    renderPlaces({ initialView: 'list' });

    await waitFor(() => {
      expect(screen.getByText(/0\.0 mi/)).toBeInTheDocument();
      expect(screen.getByText(/1\.5 mi/)).toBeInTheDocument();
    });
    expect(screen.queryByText(/2\.5 km/)).not.toBeInTheDocument();
  });

  it('switches between Map and Stations views and keeps mobile view synced with initialView prop', async () => {
    const { client, rerender } = renderPlaces({ initialView: 'map' });

    await waitFor(() => expect(mapInstances).toHaveLength(1));

    const mapBtn = screen.getByRole('button', { name: 'nav.map' });
    const stationsBtn = screen.getByRole('button', { name: 'nav.stations' });
    expect(mapBtn).toHaveAttribute('aria-pressed', 'true');
    expect(stationsBtn).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('places-sidebar')).toHaveClass('hidden');
    expect(screen.getByTestId('places-map-pane')).not.toHaveClass('hidden');

    fireEvent.click(stationsBtn);
    expect(stationsBtn).toHaveAttribute('aria-pressed', 'true');
    expect(mapBtn).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('places-sidebar')).not.toHaveClass('hidden');
    expect(screen.getByTestId('places-map-pane')).toHaveClass('hidden');

    fireEvent.click(mapBtn);
    expect(mapBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('places-map-pane')).not.toHaveClass('hidden');

    // Updating initialView prop (e.g. navigating from /places to /stations) updates mobileView cleanly.
    rerender(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/stations']}>
          <PlacesPage initialView="list" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByRole('button', { name: 'nav.stations' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('defers fitBounds while hidden on mobile /stations and resizes + fits when switching Stations -> Map', async () => {
    const mockMatchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: () => false,
    }));

    let resizeCallback: ResizeObserverCallback | null = null;
    const disconnect = vi.fn();
    class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        resizeCallback = cb;
      }
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = disconnect;
    }

    vi.stubGlobal('matchMedia', mockMatchMedia);
    vi.stubGlobal('ResizeObserver', MockResizeObserver);

    try {
      const { unmount } = renderPlaces({ initialView: 'list' });

      await waitFor(() => expect(mapInstances).toHaveLength(1));
      const map = mapInstances[0] as MockMap & { resize?: ReturnType<typeof vi.fn> };
      map.resize = vi.fn();

      // While mobile map pane starts hidden on /stations, fitBounds must wait until visible.
      expect(screen.getByTestId('places-map-pane')).toHaveClass('hidden');
      expect(map.fitBounds).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: 'nav.map' }));

      expect(screen.getByTestId('places-map-pane')).not.toHaveClass('hidden');
      expect(map.resize).toHaveBeenCalled();
      expect(map.fitBounds).toHaveBeenCalledTimes(1);

      // First ResizeObserver expansion calls instance.resize; subsequent window resizes do not re-fit.
      const callsBeforeResize = map.resize.mock.calls.length;
      act(() => {
        resizeCallback?.(
          [{ contentRect: { width: 390, height: 600 } } as ResizeObserverEntry],
          {} as ResizeObserver,
        );
      });
      expect(map.resize.mock.calls.length).toBeGreaterThan(callsBeforeResize);

      const fitCallsAfterFirstResize = map.fitBounds.mock.calls.length;
      act(() => {
        resizeCallback?.(
          [{ contentRect: { width: 412, height: 640 } } as ResizeObserverEntry],
          {} as ResizeObserver,
        );
      });
      expect(map.fitBounds).toHaveBeenCalledTimes(fitCallsAfterFirstResize);

      unmount();
      expect(disconnect).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('opens StationDetail with History deep-link when selecting a station from list or map, and closes cleanly', async () => {
    renderPlaces({ initialView: 'map' });

    await waitFor(() => expect(mapInstances).toHaveLength(1));
    const map = mapInstances[0];
    await act(async () => {
      map.loadStyle();
    });

    // Click station marker on the map -> opens popup AND opens StationDetail panel.
    act(() => {
      map.fire('click', { features: [{ properties: { key: 'station-st-1' } }] }, 'fuelog-station-points');
    });

    await waitFor(() => {
      expect(screen.getByTestId('station-detail-panel')).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Circle K Ranelagh' })).toBeInTheDocument();
    });

    const historyLink = screen.getByRole('link', { name: 'places.viewInHistory' });
    expect(historyLink).toHaveAttribute('href', '/history?stationId=st-1');

    // Close button (shared between desktop drawer and mobile bottom sheet) closes the panel.
    fireEvent.click(screen.getByRole('button', { name: 'places.closeDetail' }));
    expect(screen.queryByTestId('station-detail-panel')).not.toBeInTheDocument();

    // Selecting from the station list opens StationDetail and clicking mobile backdrop closes it.
    mockFetchStationById.mockResolvedValueOnce(stations[1]);
    mockFetchFuelLogsByStationId.mockResolvedValueOnce([logs[1]]);
    fireEvent.click(screen.getByText('Maxol Cork Street'));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Maxol Cork Street' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'places.viewInHistory' })).toHaveAttribute(
        'href',
        '/history?stationId=st-2',
      );
    });

    fireEvent.click(screen.getByTestId('station-detail-backdrop'));
    expect(screen.queryByTestId('station-detail-panel')).not.toBeInTheDocument();
  });

  it('renders empty state when the user has no fuel logs or stations', async () => {
    mockFetchFuelLocations.mockResolvedValue([]);
    mockFetchUserStations.mockResolvedValue([]);

    renderPlaces({ initialView: 'map' });

    await waitFor(() => {
      expect(screen.getByText('stations.noStationsFound')).toBeInTheDocument();
      expect(screen.getByText('places.emptyMap')).toBeInTheDocument();
    });
    expect(mockFetchUserStations).not.toHaveBeenCalled();
  });

  it('renders an error state when loading fuel locations fails', async () => {
    mockFetchFuelLocations.mockRejectedValue(new Error('network error'));

    renderPlaces({ initialView: 'map' });

    await waitFor(() => {
      expect(screen.getByText('places.loadError')).toBeInTheDocument();
    });
  });

  it('shows an inline dismissible geolocation error status rather than alert when Locate Me fails', async () => {
    const getCurrentPosition = vi.fn((_ok: PositionCallback, err?: PositionErrorCallback | null) =>
      err?.({ message: 'User denied Geolocation' } as GeolocationPositionError));
    vi.stubGlobal('navigator', { ...navigator, geolocation: { getCurrentPosition } });
    try {
      renderPlaces({ initialView: 'map' });
      await waitFor(() => expect(mapInstances).toHaveLength(1));

      fireEvent.click(screen.getByTitle('Locate Me'));

      expect(screen.getByRole('status')).toHaveTextContent('User denied Geolocation');
      fireEvent.click(screen.getByRole('button', { name: 'logCard.closeReceipt' }));
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('places query keys live under logKeys.all(uid) so log mutations invalidate and refetch them automatically', async () => {
    const { client } = renderPlaces({ initialView: 'list' });

    await waitFor(() => {
      expect(screen.getByText('Circle K Ranelagh')).toBeInTheDocument();
    });

    const locationsKey = logKeys.locations('user-1');
    const stationsKey = logKeys.userStations('user-1', logs.length, 'st-1,st-2');

    expect(locationsKey.slice(0, 2)).toEqual(logKeys.all('user-1'));
    expect(stationsKey.slice(0, 2)).toEqual(logKeys.all('user-1'));
    expect(mockFetchFuelLocations).toHaveBeenCalledTimes(1);
    expect(mockFetchUserStations).toHaveBeenCalledTimes(1);

    await act(async () => {
      await client.invalidateQueries({ queryKey: logKeys.all('user-1') });
    });

    await waitFor(() => {
      expect(mockFetchFuelLocations).toHaveBeenCalledTimes(2);
      expect(mockFetchUserStations).toHaveBeenCalledTimes(2);
    });
  });
});
