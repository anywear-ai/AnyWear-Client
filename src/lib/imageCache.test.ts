import { describe, expect, it } from 'vitest';
import { cacheFileExtension } from './imageCache';

describe('cacheFileExtension', () => {
  it('follows the resolved URL path', () => {
    expect(cacheFileExtension('https://cdn.example.com/a/item-thumb.webp?X-Amz-Signature=abc')).toBe('webp');
    expect(cacheFileExtension('https://cdn.example.com/a/item-display.webp#fragment')).toBe('webp');
    expect(cacheFileExtension('https://cdn.example.com/a/item.PNG')).toBe('png');
    expect(cacheFileExtension('https://cdn.example.com/a/item.jpeg')).toBe('jpeg');
  });

  it('keeps .jpg when the path carries no extension', () => {
    expect(cacheFileExtension('https://cdn.example.com/a/download?X-Amz-Signature=abc')).toBe('jpg');
    expect(cacheFileExtension('wardrobe/user/reservation-1')).toBe('jpg');
    expect(cacheFileExtension('wardrobe/user/reservation-1?token=jpg')).toBe('jpg');
  });
});
