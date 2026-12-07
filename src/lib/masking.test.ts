import { describe, expect, it } from 'vitest';
import { maskEmail, maskHandle, maskPhone } from './masking';

describe('maskEmail', () => {
  it('inserts the mask before the @ and keeps both sides', () => {
    expect(maskEmail('user@email.com')).toBe('user***@email.com');
  });

  it('keeps a multi-dot domain intact', () => {
    expect(maskEmail('test@anywear.local')).toBe('test***@anywear.local');
  });

  it('masks a value that carries no @ rather than returning it unmasked', () => {
    expect(maskEmail('not-an-address')).toBe('not-an-address***');
  });
});

describe('maskPhone', () => {
  it('keeps the first three and last four characters', () => {
    expect(maskPhone('+86 138 0013 8000')).toBe('+86**********8000');
  });

  it('always leaves at least two stars in the middle', () => {
    expect(maskPhone('12345678')).toBe('123**5678');
  });

  it('shows only the last two characters of a short value', () => {
    expect(maskPhone('1234567')).toBe('*****67');
  });

  it('masks an empty value as nothing', () => {
    expect(maskPhone('')).toBe('');
  });
});

describe('maskHandle', () => {
  it('keeps the first two characters and masks the rest', () => {
    expect(maskHandle('google-user')).toBe('go***');
  });

  it('masks a one-character handle too', () => {
    expect(maskHandle('x')).toBe('x***');
  });
});
