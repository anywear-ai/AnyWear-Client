import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render } from '@testing-library/react';
import { AuthListener } from './App';
import { useAuthStore } from './store/authStore';
import { Hub } from 'aws-amplify/utils';

// Mock Hub
vi.mock('aws-amplify/utils', () => ({
  Hub: {
    listen: vi.fn(),
  },
}));

// Mock the Zustand store explicitly to prevent real implementation details
vi.mock('./store/authStore', () => ({
  useAuthStore: vi.fn(),
}));

// The cache's session release: the listener revokes the ended account's images.
vi.mock('./lib/imageCache', () => ({
  releaseImageSession: vi.fn(),
}));

import { releaseImageSession } from './lib/imageCache';

describe('AuthListener', () => {
  let mockClearLocalAuth: ReturnType<typeof vi.fn>;
  
  beforeEach(() => {
    vi.clearAllMocks();
    mockClearLocalAuth = vi.fn();
    
    // Setup Zustand mock
    (useAuthStore as unknown as ReturnType<typeof vi.fn>).mockImplementation((selector: any) => {
      const state = { clearLocalAuth: mockClearLocalAuth };
      return selector(state);
    });
  });

  it('registers a Hub listener on mount', () => {
    const mockUnsubscribe = vi.fn();
    (Hub.listen as ReturnType<typeof vi.fn>).mockReturnValue(mockUnsubscribe);

    const { unmount } = render(<AuthListener />);

    expect(Hub.listen).toHaveBeenCalledWith('auth', expect.any(Function));

    unmount();
    expect(mockUnsubscribe).toHaveBeenCalled();
  });

  it('calls clearLocalAuth when signedOut event is received', () => {
    let capturedCallback: any;
    (Hub.listen as ReturnType<typeof vi.fn>).mockImplementation((channel, callback) => {
      if (channel === 'auth') {
        capturedCallback = callback;
      }
      return vi.fn();
    });

    render(<AuthListener />);

    // Simulate Amplify Hub event
    capturedCallback({
      payload: { event: 'signedOut' }
    });

    expect(mockClearLocalAuth).toHaveBeenCalledTimes(1);
  });

  it('calls clearLocalAuth when tokenRefresh_failure event is received', () => {
    let capturedCallback: any;
    (Hub.listen as ReturnType<typeof vi.fn>).mockImplementation((channel, callback) => {
      if (channel === 'auth') {
        capturedCallback = callback;
      }
      return vi.fn();
    });

    render(<AuthListener />);

    // Simulate Amplify Hub event
    capturedCallback({
      payload: { event: 'tokenRefresh_failure' }
    });

    expect(mockClearLocalAuth).toHaveBeenCalledTimes(1);
  });

  it('does not call clearLocalAuth for other events', () => {
    let capturedCallback: any;
    (Hub.listen as ReturnType<typeof vi.fn>).mockImplementation((channel, callback) => {
      if (channel === 'auth') {
        capturedCallback = callback;
      }
      return vi.fn();
    });

    render(<AuthListener />);

    // Simulate other Amplify Hub events
    capturedCallback({
      payload: { event: 'signedIn' }
    });
    
    capturedCallback({
      payload: { event: 'configured' }
    });

    expect(mockClearLocalAuth).not.toHaveBeenCalled();
  });

  /**
   * Issue 366 - the cache holds object URLs and ledger entries for the ended
   * account's images, so a signed-out surface cannot keep painting them.
   */
  it('releases the image cache session when authentication ends', () => {
    let capturedCallback: any;
    (Hub.listen as ReturnType<typeof vi.fn>).mockImplementation((channel, callback) => {
      if (channel === 'auth') {
        capturedCallback = callback;
      }
      return vi.fn();
    });

    render(<AuthListener />);

    capturedCallback({ payload: { event: 'signedOut' } });
    expect(releaseImageSession).toHaveBeenCalledTimes(1);

    capturedCallback({ payload: { event: 'tokenRefresh_failure' } });
    expect(releaseImageSession).toHaveBeenCalledTimes(2);

    // A sign-in is not an ending, and it releases nothing.
    capturedCallback({ payload: { event: 'signedIn' } });
    expect(releaseImageSession).toHaveBeenCalledTimes(2);
  });
});
