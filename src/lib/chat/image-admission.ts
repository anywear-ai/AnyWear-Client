// Agent admission refusal codes for image-bearing chat turns (#500, AC8).
//
// The Agent rejects an image turn before any run row exists with one of three
// machine-readable 422 codes, or answers 503 `image_service_unavailable` when
// it could not reach AnyWear-Service's image reads. These are the only codes
// the Client special-cases: every other 422/503 keeps the existing failure
// routing.

export const IMAGE_REFUSAL_CODES = [
  'image_reference_invalid',
  'image_unavailable',
  'image_input_unavailable',
] as const;

export type ImageRefusalCode = (typeof IMAGE_REFUSAL_CODES)[number];

export const IMAGE_SERVICE_UNAVAILABLE_CODE = 'image_service_unavailable';

export type ImageAdmissionCode = ImageRefusalCode | typeof IMAGE_SERVICE_UNAVAILABLE_CODE;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The Agent image error code named by one HTTP response, or null for every
 * other response (including generic 422/503 bodies).
 */
export function imageAdmissionCodeFrom(status: unknown, payload: unknown): ImageAdmissionCode | null {
  if (typeof status !== 'number' || !isRecord(payload) || typeof payload.error !== 'string') return null;
  if (status === 422 && (IMAGE_REFUSAL_CODES as readonly string[]).includes(payload.error)) {
    return payload.error as ImageRefusalCode;
  }
  if (status === 503 && payload.error === IMAGE_SERVICE_UNAVAILABLE_CODE) {
    return IMAGE_SERVICE_UNAVAILABLE_CODE;
  }
  return null;
}
