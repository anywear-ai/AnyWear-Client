import { Input } from '@/components/ui/input';
import { Button } from '@/mobile/TouchButton';
import { Card, CardContent } from '@/components/ui/card';
import { Collapsible, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Item, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item';
import { Separator } from '@/components/ui/separator';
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
          locationProvider: city,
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

      <Card>
        <CardContent>
        <h2 className="text-lg font-semibold text-foreground mb-4">Current location</h2>

        {/* Current location display */}
        {user?.locationName && (
          <p className="text-sm text-muted-foreground mb-4">
            Current location: <span className="font-medium text-foreground">{user.locationName}</span>
          </p>
        )}

        {/* Auto-detect button */}
        <div className="mb-6">
          <div className="grid">
            <Button
              onClick={handleAutoDetect}
              disabled={geoStatus === 'loading' || updateProfile.isPending}
            >
              {geoStatus === 'loading' ? 'Detecting...' : 'Auto-Detect My Location'}
            </Button>
          </div>
          {geoStatus === 'success' && (
            <p role="status" className="mt-2 text-sm text-secondary-foreground">Location updated successfully.</p>
          )}
          {geoStatus === 'error' && (
            <p role="alert" className="mt-2 text-sm text-destructive">{geoError}</p>
          )}
        </div>

        {/* Divider */}
        <div className="mb-6 flex items-center gap-2">
          <Separator />
          <span className="text-sm text-muted-foreground">or search manually</span>
          <Separator />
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
                  variant="outline"
                  size="sm"
                  onClick={() => handleSelectCity(city)}
                  disabled={updateProfile.isPending}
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
          <div className="min-w-0 flex-1">
            <Input
              id="settings-city-search"
              type="text"
              value={cityQuery}
              onChange={(e) => {
                setCityQuery(e.target.value);
                setSearchEnabled(false);
              }}
              placeholder="Search for a city..."
            />
          </div>
          <Button
            type="submit"
            disabled={cityQuery.length < 2}
          >
            Search
          </Button>
        </form>

        {/* City results */}
        {cityLoading && (
          <p className="text-sm text-muted-foreground">Searching...</p>
        )}
        {cityResults?.locations && cityResults.locations.length > 0 && (
          <ul className="flex max-h-60 flex-col gap-1 overflow-y-auto">
            {cityResults.locations.map((city) => (
              <li key={city.id}>
                <Collapsible>
                  <CollapsibleTrigger
                    nativeButton={false}
                    disabled={updateProfile.isPending}
                    render={(
                      <Item
                        onClick={() => {
                          if (!updateProfile.isPending) handleSelectCity(city);
                        }}
                      />
                    )}
                  >
                    <ItemContent>
                      <ItemTitle>{city.name}</ItemTitle>
                      <ItemDescription>{city.adm1}, {city.country}</ItemDescription>
                    </ItemContent>
                  </CollapsibleTrigger>
                </Collapsible>
              </li>
            ))}
          </ul>
        )}
        {searchEnabled && cityResults?.locations?.length === 0 && (
          <p className="text-sm text-muted-foreground">No cities found. Try a different search.</p>
        )}
        </CardContent>
      </Card>
    </div>
  );
}
