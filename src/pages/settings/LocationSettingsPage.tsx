import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { useState, useCallback } from 'react';
import { useGetUsersMe, usePutUsersProfile } from '../../api/endpoints/users/users';
import { useGetWeatherCityLookup, useGetWeatherTopCities } from '../../api/endpoints/weather/weather';
import { useQueryClient } from '@tanstack/react-query';
import { getGetWeatherCurrentQueryKey } from '../../api/endpoints/weather/weather';
import type { GetWeatherCityLookup200LocationsItem } from '../../api/model';

/**
 * The location settings the hub's `Location` entry opens. This is the content the
 * single `/settings` page carried before the hub: the current location, device
 * geolocation, the popular-city chips and the city search.
 */
export default function LocationSettingsPage() {
  const { data: user } = useGetUsersMe();
  const updateProfile = usePutUsersProfile();
  const queryClient = useQueryClient();

  const { data: topCities } = useGetWeatherTopCities({
    query: {
      staleTime: Infinity, // These don't change often
    },
  });

  const [geoStatus, setGeoStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [geoError, setGeoError] = useState('');

  // City search state
  const [cityQuery, setCityQuery] = useState('');
  const [searchEnabled, setSearchEnabled] = useState(false);
  const { data: cityResults, isLoading: cityLoading } = useGetWeatherCityLookup(
    { q: cityQuery },
    {
      query: {
        enabled: searchEnabled && cityQuery.length >= 2,
        staleTime: 30_000,
      },
    },
  );

  const invalidateWeather = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: getGetWeatherCurrentQueryKey() });
  }, [queryClient]);

  // --- Device Geolocation (Primary) ---
  function handleAutoDetect() {
    if (!navigator.geolocation) {
      setGeoStatus('error');
      setGeoError('Geolocation is not supported by your device.');
      return;
    }

    setGeoStatus('loading');
    setGeoError('');

    navigator.geolocation.getCurrentPosition(
      (position) => {
        updateProfile.mutate(
          {
            data: {
              latitude: position.coords.latitude,
              longitude: position.coords.longitude,
            },
          },
          {
            onSuccess: (updatedUser) => {
              if (!updatedUser.locationId || !updatedUser.locationName) {
                setGeoStatus('error');
                setGeoError('The server could not resolve your location. Please use the city search below.');
                return;
              }

              setGeoStatus('success');
              invalidateWeather();
              // Refetch user profile to update displayed location
              queryClient.invalidateQueries({ queryKey: ['/users/me'] });
            },
            onError: () => {
              setGeoStatus('error');
              setGeoError('Failed to update location on server.');
            },
          },
        );
      },
      (err) => {
        setGeoStatus('error');
        if (err.code === err.PERMISSION_DENIED) {
          setGeoError('Location permission denied. Please use the city search below instead.');
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          setGeoError('Location information is unavailable in your current environment. Please use the city search below.');
        } else {
          setGeoError('Could not determine your location. Please use the city search below.');
        }
      },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  }

  // --- Manual City Search (Fallback) ---
  function handleCitySearch(e: React.FormEvent) {
    e.preventDefault();
    setSearchEnabled(true);
  }

  function handleSelectCity(city: GetWeatherCityLookup200LocationsItem) {
    updateProfile.mutate(
      {
        data: {
          locationId: city.id,
          locationName: `${city.name}, ${city.adm1}`,
          latitude: parseFloat(city.lat),
          longitude: parseFloat(city.lon),
        },
      },
      {
        onSuccess: () => {
          setCityQuery('');
          setSearchEnabled(false);
          invalidateWeather();
          queryClient.invalidateQueries({ queryKey: ['/users/me'] });
        },
      },
    );
  }

  return (
    <div className="mx-auto max-w-lg space-y-8">
      <div>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight text-foreground">Location settings</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          The city the weather and the daily recommendation are read for.
        </p>
      </div>

      <div className="bg-background shadow rounded-lg p-6">
        <h2 className="text-lg font-semibold text-foreground mb-4">Current location</h2>

        {/* Current location display */}
        {user?.locationName && (
          <p className="text-sm text-muted-foreground mb-4">
            Current location: <span className="font-medium text-foreground">{user.locationName}</span>
          </p>
        )}

        {/* Auto-detect button */}
        <div className="mb-6">
          <Button
            onClick={handleAutoDetect}
            disabled={geoStatus === 'loading' || updateProfile.isPending}
            className="w-full inline-flex justify-center items-center rounded-lg border border-transparent bg-primary px-4 py-2 text-sm font-medium text-primary-foreground shadow-sm hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-ring disabled:opacity-50"
          >
            {geoStatus === 'loading' ? 'Detecting...' : 'Auto-Detect My Location'}
          </Button>
          {geoStatus === 'success' && (
            <p role="status" className="mt-2 text-sm text-secondary-foreground">Location updated successfully.</p>
          )}
          {geoStatus === 'error' && (
            <p role="alert" className="mt-2 text-sm text-destructive">{geoError}</p>
          )}
        </div>

        {/* Divider */}
        <div className="relative mb-6">
          <div className="absolute inset-0 flex items-center">
            <div className="w-full border-t border-border" />
          </div>
          <div className="relative flex justify-center text-sm">
            <span className="px-2 bg-background text-muted-foreground">or search manually</span>
          </div>
        </div>

        {/* Top Cities Quick Select */}
        {topCities?.locations && topCities.locations.length > 0 && (
          <div className="mb-6">
            <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-3">
              Popular Cities
            </p>
            <div className="flex flex-wrap gap-2">
              {topCities.locations.slice(0, 10).map((city) => (
                <Button
                  key={city.id}
                  onClick={() => handleSelectCity(city)}
                  disabled={updateProfile.isPending}
                  className="inline-flex items-center rounded-full border border-border bg-muted px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:border-primary hover:bg-accent hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                >
                  {city.name}
                </Button>
              ))}
            </div>
          </div>
        )}

        {/* City search form */}
        <form onSubmit={handleCitySearch} className="mb-4 flex flex-wrap gap-2 sm:flex-nowrap">
          <label htmlFor="settings-city-search" className="sr-only">Search for a city</label>
          <Input
            id="settings-city-search"
            type="text"
            value={cityQuery}
            onChange={(e) => {
              setCityQuery(e.target.value);
              setSearchEnabled(false);
            }}
            placeholder="Search for a city..."
            className="min-w-0 flex-1 rounded-lg border border-border px-3 py-2 text-sm shadow-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring"
          />
          <Button
            type="submit"
            disabled={cityQuery.length < 2}
            className="rounded-lg bg-foreground px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-ring disabled:opacity-50"
          >
            Search
          </Button>
        </form>

        {/* City results */}
        {cityLoading && (
          <p className="text-sm text-muted-foreground">Searching...</p>
        )}
        {cityResults?.locations && cityResults.locations.length > 0 && (
          <ul className="divide-y divide-border border border-border rounded-md max-h-60 overflow-y-auto">
            {cityResults.locations.map((city) => (
              <li key={city.id}>
                <Button
                  onClick={() => handleSelectCity(city)}
                  disabled={updateProfile.isPending}
                  className="w-full px-4 py-3 text-left text-sm transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-50"
                >
                  <span className="font-medium text-foreground">{city.name}</span>
                  <span className="text-muted-foreground ml-1">
                    {city.adm1}, {city.country}
                  </span>
                </Button>
              </li>
            ))}
          </ul>
        )}
        {searchEnabled && cityResults?.locations?.length === 0 && (
          <p className="text-sm text-muted-foreground">No cities found. Try a different search.</p>
        )}
      </div>
    </div>
  );
}
