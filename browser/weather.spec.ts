import { test, expect, WEATHER_CURRENT_FIXTURE } from './fixtures';

const QWEATHER_REFER = {
  sources: ['QWeather'],
  license: ['CC BY-NC 4.0'],
};

const SHANGHAI_SEARCH_RESULT = {
  id: '101020100',
  name: 'Shanghai',
  adm1: 'Shanghai',
  adm2: 'Shanghai',
  country: 'China',
  lat: '31.23',
  lon: '121.47',
  tz: 'Asia/Shanghai',
  utcOffset: '+08:00',
  isDst: '0',
  type: 'city',
  rank: '10',
  fxLink: 'https://www.qweather.com/weather/shanghai-101020100.html',
};

const BEIJING_TOP_CITY = {
  id: '101010100',
  name: 'Beijing',
  adm1: 'Beijing',
  adm2: 'Beijing',
  country: 'China',
  lat: '39.90499',
  lon: '116.40529',
  tz: 'Asia/Shanghai',
  utcOffset: '+08:00',
  isDst: '0',
  type: 'city',
  rank: '10',
  fxLink: 'https://www.qweather.com/weather/beijing-101010100.html',
};

const GUANGZHOU_TOP_CITY = {
  id: '101280101',
  name: 'Guangzhou',
  adm1: 'Guangdong',
  adm2: 'Guangzhou',
  country: 'China',
  lat: '23.125',
  lon: '113.28',
  tz: 'Asia/Shanghai',
  utcOffset: '+08:00',
  isDst: '0',
  type: 'city',
  rank: '10',
  fxLink: 'https://www.qweather.com/weather/guangzhou-101280101.html',
};

const SERVICE_CAPTURED_HANGZHOU = {
  id: '101210101',
  name: 'Hangzhou',
  adm1: 'Zhejiang',
  adm2: 'Hangzhou',
  country: 'China',
  lat: '30.28746',
  lon: '120.15358',
  tz: 'Asia/Shanghai',
  utcOffset: '+08:00',
  isDst: '0',
  type: 'city',
  rank: '10',
  fxLink: 'https://www.qweather.com/weather/hangzhou-101210101.html',
};

const REFRESHED_LOCATION = {
  id: 'new-id',
  name: 'New City',
  adm1: 'New Region',
  adm2: 'New City',
  country: 'China',
  lat: '30.27',
  lon: '120.15',
  tz: 'Asia/Shanghai',
  utcOffset: '+08:00',
  isDst: '0',
  type: 'city',
  rank: '10',
  fxLink: 'https://www.qweather.com/weather/new-city-new-id.html',
};

test.describe('Weather Integration', () => {
  
  test('should show empty state on dashboard when no location is configured', async ({ authenticatedPage: page }) => {
    // 1. Mock weather/current to return null (empty state)
    await page.route('**/weather/current', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: 'null'
      });
    });

    await page.goto('/dashboard');
    
    // 2. Verify empty state message and CTA
    await expect(page.getByText(/Set your location to see today's weather/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Set Location' })).toBeVisible();
  });

  test('should manually set location via city search', async ({ authenticatedPage: page }) => {
    let updateBody: Record<string, unknown> | undefined;

    // 1. Mock endpoints
    await page.route('**/weather/current', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: 'null' });
    });

    await page.route('**/weather/city-lookup?q=shanghai*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          locations: [SHANGHAI_SEARCH_RESULT],
          refer: QWEATHER_REFER,
        })
      });
    });

    await page.route('**/users/profile', async (route) => {
      updateBody = route.request().postDataJSON();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'test-user-id',
          locationId: SHANGHAI_SEARCH_RESULT.id,
          locationName: `${SHANGHAI_SEARCH_RESULT.name}, ${SHANGHAI_SEARCH_RESULT.adm1}`,
          locationProvider: SHANGHAI_SEARCH_RESULT,
          locationTimezone: SHANGHAI_SEARCH_RESULT.tz,
        }),
      });
    });

    // 2. Go to settings and search
    await page.goto('/settings/location');
    await page.getByPlaceholder('Search for a city...').fill('shanghai');
    await page.getByRole('button', { name: 'Search' }).click();
    
    // 3. Wait for results and select
    const resultButton = page.locator('ul').getByRole('button', { name: /Shanghai/ });
    await expect(resultButton).toBeVisible();
    await resultButton.click();

    // 4. Verify the search result's complete record is sent unchanged.
    await expect.poll(() => updateBody).toEqual({
      locationId: SHANGHAI_SEARCH_RESULT.id,
      locationName: 'Shanghai, Shanghai',
      latitude: 31.23,
      longitude: 121.47,
      locationProvider: SHANGHAI_SEARCH_RESULT,
    });
    const provider = (updateBody as { locationProvider?: Record<string, unknown> } | undefined)?.locationProvider ?? {};
    expect(Object.keys(provider)).toHaveLength(13);
  });

  test('should manually set location via Popular City chips', async ({ authenticatedPage: page }) => {
    let updateBody: Record<string, unknown> | undefined;

    // 1. Mock top-cities and profile update
    await page.route('**/weather/top-cities', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          locations: [BEIJING_TOP_CITY, GUANGZHOU_TOP_CITY],
          refer: QWEATHER_REFER,
        })
      });
    });

    await page.route('**/users/profile', async (route) => {
      updateBody = route.request().postDataJSON();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'test-user-id',
          locationId: BEIJING_TOP_CITY.id,
          locationName: `${BEIJING_TOP_CITY.name}, ${BEIJING_TOP_CITY.adm1}`,
          locationProvider: BEIJING_TOP_CITY,
          locationTimezone: BEIJING_TOP_CITY.tz,
        }),
      });
    });

    // 2. Go to settings and click a chip
    await page.goto('/settings/location');
    await page.getByRole('button', { name: 'Beijing' }).click();

    // 3. Verify the chip's complete record is sent unchanged.
    await expect.poll(() => updateBody).toEqual({
      locationId: BEIJING_TOP_CITY.id,
      locationName: 'Beijing, Beijing',
      latitude: 39.90499,
      longitude: 116.40529,
      locationProvider: BEIJING_TOP_CITY,
    });
    const provider = (updateBody as { locationProvider?: Record<string, unknown> } | undefined)?.locationProvider ?? {};
    expect(Object.keys(provider)).toHaveLength(13);
  });

  test('should set location via auto-detect (geolocation)', async ({ authenticatedPage: page, mockGeolocation }) => {
    let updateBody: Record<string, unknown> | undefined;

    // 1. Mock coordinates via fixture (more reliable in CI than native browser geolocation)
    await mockGeolocation({ latitude: 30.27, longitude: 120.15 });
    await page.context().grantPermissions(['geolocation']);

    // 2. Mock profile update
    await page.route('**/users/profile', async (route) => {
      updateBody = route.request().postDataJSON();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'test-user-id',
          locationId: SERVICE_CAPTURED_HANGZHOU.id,
          locationName: 'Hangzhou, Zhejiang',
          // The Service resolves the coordinates and captures the full location record.
          locationProvider: SERVICE_CAPTURED_HANGZHOU,
          locationTimezone: SERVICE_CAPTURED_HANGZHOU.tz,
        }),
      });
    });

    // 3. Go to settings and click auto-detect
    await page.goto('/settings/location');
    await page.getByRole('button', { name: 'Auto-Detect My Location' }).click();

    // 4. Verify coordinates-only update; the Service captures the provider record.
    await expect(page.getByText('Location updated successfully')).toBeVisible();
    await expect.poll(() => updateBody).toEqual({ latitude: 30.27, longitude: 120.15 });
    expect(updateBody).not.toHaveProperty('locationProvider');
    expect(updateBody).not.toHaveProperty('locationTimezone');
  });

  test('should refresh the dashboard location after auto-detecting from settings', async ({ authenticatedPage: page, mockGeolocation }) => {
    let locationName = 'Old City, Old Region';
    let weatherRequests = 0;
    const weatherLocations: string[] = [];

    await mockGeolocation({ latitude: 30.27, longitude: 120.15 });
    await page.context().grantPermissions(['geolocation']);
    await page.route('**/users/me', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'test-user-id',
          locationId: 'old-id',
          locationName,
          locationProvider: null,
          locationTimezone: null,
        }),
      });
    });
    await page.route('**/weather/current', async (route) => {
      weatherRequests += 1;
      weatherLocations.push(locationName);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ...WEATHER_CURRENT_FIXTURE,
          locationName,
          obsTime: new Date().toISOString(),
          clothingIndex: {
            level: '1',
            category: 'Comfortable',
            suggestion: 'A light layer is fine.',
          },
        }),
      });
    });
    await page.route('**/users/profile', async (route) => {
      locationName = 'New City, New Region';
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'test-user-id',
          locationId: REFRESHED_LOCATION.id,
          locationName,
          locationProvider: REFRESHED_LOCATION,
          locationTimezone: REFRESHED_LOCATION.tz,
        }),
      });
    });

    await page.goto('/dashboard');
    await expect(page.getByText('Old City, Old Region')).toBeVisible();
    await page.goto('/settings/location');
    await page.getByRole('button', { name: 'Auto-Detect My Location' }).click();
    await expect(page.getByText('Location updated successfully')).toBeVisible();
    await page.getByRole('link', { name: 'Dashboard' }).first().click();

    await expect(page.getByText('New City, New Region')).toBeVisible();
    await expect.poll(() => weatherLocations).toContain('New City, New Region');
    expect(weatherRequests).toBeGreaterThan(1);
  });

  test('should not report success when the profile response has no resolved location', async ({ authenticatedPage: page, mockGeolocation }) => {
    await mockGeolocation({ latitude: 30.27, longitude: 120.15 });
    await page.context().grantPermissions(['geolocation']);
    await page.route('**/users/profile', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, locationProvider: null, locationTimezone: null }),
      });
    });

    await page.goto('/settings/location');
    await page.getByRole('button', { name: 'Auto-Detect My Location' }).click();

    await expect(page.getByText(/server could not resolve your location/i)).toBeVisible();
    await expect(page.getByText('Location updated successfully')).not.toBeVisible();
  });

  test('should show an error when saving the detected location fails', async ({ authenticatedPage: page, mockGeolocation }) => {
    await mockGeolocation({ latitude: 30.27, longitude: 120.15 });
    await page.context().grantPermissions(['geolocation']);
    await page.route('**/users/profile', async (route) => {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'DATABASE_ERROR' }),
      });
    });

    await page.goto('/settings/location');
    await page.getByRole('button', { name: 'Auto-Detect My Location' }).click();

    await expect(page.getByText('Failed to update location on server.')).toBeVisible();
    await expect(page.getByText('Location updated successfully')).not.toBeVisible();
  });

  test('should show helpful error when geolocation permission is denied', async ({ authenticatedPage: page }) => {
    // 1. Mock permission denied
    await page.context().grantPermissions([]); // Clear any previously granted permissions
    await page.addInitScript(() => {
      // @ts-ignore
      navigator.geolocation.getCurrentPosition = (_success, error) => {
        const err = new Error('User denied Geolocation');
        // @ts-ignore
        err.code = 1; // PERMISSION_DENIED
        // @ts-ignore
        err.PERMISSION_DENIED = 1;
        error(err);
      };
    });

    // 2. Click auto-detect
    await page.goto('/settings/location');
    await page.getByRole('button', { name: 'Auto-Detect My Location' }).click();

    // 3. Verify error message
    await expect(page.getByText(/Location permission denied/)).toBeVisible();
  });

  test('should show helpful error when position is unavailable', async ({ authenticatedPage: page }) => {
    // 1. Mock position unavailable
    await page.addInitScript(() => {
      // @ts-ignore
      navigator.geolocation.getCurrentPosition = (_success, error) => {
        const err = new Error('Position unavailable');
        // @ts-ignore
        err.code = 2; // POSITION_UNAVAILABLE
        // @ts-ignore
        err.POSITION_UNAVAILABLE = 2;
        error(err);
      };
    });

    // 2. Click auto-detect
    await page.goto('/settings/location');
    await page.getByRole('button', { name: 'Auto-Detect My Location' }).click();

    // 3. Verify error message
    await expect(page.getByText(/Location information is unavailable/)).toBeVisible();
  });

  test('should display weather data on dashboard when location is set', async ({ authenticatedPage: page }) => {
    // 1. Mock weather/current with data
    await page.route('**/weather/current', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ...WEATHER_CURRENT_FIXTURE,
          locationName: 'Hangzhou, Zhejiang',
          obsTime: new Date().toISOString(),
          clothingIndex: {
            level: '1',
            category: 'Comfortable',
            suggestion: 'T-shirt and light trousers are fine.',
          }
        })
      });
    });

    // 2. Mock users/me to have a location
    await page.route('**/users/me', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'test-user-id',
          email: 'test@anywear.local',
          locationId: '101210101',
          locationName: 'Hangzhou, Zhejiang',
          locationProvider: SERVICE_CAPTURED_HANGZHOU,
          locationTimezone: 'Asia/Shanghai',
        })
      });
    });

    await page.goto('/dashboard');

    // 3. Verify widget content
    const widget = page.locator('[data-slot="card"]').filter({
      has: page.getByRole('img', { name: 'weather icon', exact: true }),
    });
    await expect(widget.getByText('Hangzhou, Zhejiang')).toBeVisible();
    await expect(widget.getByText('22°C')).toBeVisible();
    await expect(widget.getByText('Sunny')).toBeVisible();
    await expect(widget.getByText(/T-shirt and light trousers/)).toBeVisible();
  });
});
