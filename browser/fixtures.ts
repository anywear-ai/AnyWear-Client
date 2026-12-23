import { test as base, expect, type Page } from '@playwright/test';
import { mockClientBoundaries, expectOnlyMockedCalls, mockChatCapabilities } from './mock-boundaries';
import { mockAmplifySession } from './auth-session';
import type { GetWeatherCurrent200 } from '../src/api/model';

export const WEATHER_CURRENT_FIXTURE: GetWeatherCurrent200 = {
  locationName: 'Hangzhou, Zhejiang',
  temperature: '22',
  feelsLike: '24',
  icon: '100',
  conditionText: 'Sunny',
  humidity: '45',
  windDir: 'North',
  windScale: '1',
  wind360: '355',
  windSpeed: '12',
  precip: '0.0',
  pressure: '1012',
  vis: '25',
  cloud: '15',
  dew: '11',
  clothingIndex: {
    level: '1',
    category: 'Comfortable',
    suggestion: 'Light clothing is enough.',
  },
  clothingIndexDate: '2026-11-10',
  clothingIndexIsToday: true,
  clothingIndexType: '3',
  clothingIndexName: '穿衣指数',
  weatherUpdateTime: '2026-11-10T09:30+08:00',
  weatherFxLink: 'https://www.qweather.com/weather/hangzhou-101210101.html',
  weatherRefer: { sources: ['QWeather'], license: ['CC BY-NC 4.0'] },
  clothingIndexUpdateTime: '2026-11-10T09:30+08:00',
  clothingIndexFxLink: 'https://www.qweather.com/indices/hangzhou-101210101.html',
  clothingIndexRefer: { sources: ['QWeather'], license: ['CC BY-NC 4.0'] },
  // The Widget renders a reading only while its observation is at most six
  // hours old. These specs use the real browser clock, so start from the
  // fixture's load time rather than a fixed past timestamp.
  obsTime: new Date().toISOString(),
  stale: false,
};

type MyFixtures = {
  authenticatedPage: Page;
  mockGeolocation: (coords: { latitude: number; longitude: number }) => Promise<void>;
};

export const test = base.extend<MyFixtures>({
  // 1. Authenticated Page Fixture
  authenticatedPage: async ({ page }, use) => {
    await mockClientBoundaries(page);
    await mockAmplifySession(page);
    // Every chat-enabled shell mount reads the Agent's image-input capability (#500).
    await mockChatCapabilities(page);

    // Global Mocks for common endpoints
    await page.route('**/users/me', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'test-user-id',
          email: 'test@anywear.local',
          locationId: null,
          locationName: null,
          locationProvider: null,
          locationTimezone: null,
          createdAt: new Date().toISOString()
        })
      });
    });

    await page.route('**/weather/top-cities', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ locations: [], refer: null })
      });
    });

    await page.route('**/weather/current', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: 'null'
      });
    });

    try {
      await use(page);
    } finally {
      expectOnlyMockedCalls(page);
    }
  },

  // 2. Geolocation Mocking Helper
  mockGeolocation: async ({ page }, use) => {
    const helper = async (coords: { latitude: number; longitude: number }) => {
      await page.addInitScript((pos) => {
        const mockGeolocation = {
          getCurrentPosition: (success: any) => {
            success({
              coords: {
                latitude: pos.latitude,
                longitude: pos.longitude,
                accuracy: 100,
                altitude: null,
                altitudeAccuracy: null,
                heading: null,
                speed: null,
              },
              timestamp: Date.now(),
            });
          },
          watchPosition: (success: any) => {
            success({
              coords: {
                latitude: pos.latitude,
                longitude: pos.longitude,
                accuracy: 100,
              },
              timestamp: Date.now(),
            });
            return 0;
          },
          clearWatch: () => {},
        };
        // @ts-ignore
        navigator.geolocation.getCurrentPosition = mockGeolocation.getCurrentPosition;
        // @ts-ignore
        navigator.geolocation.watchPosition = mockGeolocation.watchPosition;
      }, coords);
    };
    await use(helper);
  },
});

export { expect };
