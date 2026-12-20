/** The Service's name bound, in UTF-16 code units, after trimming. */
export const ROOM_NAME_MAX_LENGTH = 200;

/** Why the submit is held, or null when the typed name is acceptable. */
export function roomNameRefusal(mode: 'create' | 'rename', rawName: string): string | null {
  const name = rawName.trim();
  // A create with no name is not an error: the Service stores the blank-name
  // default the dialog states and returns that row. A rename has to name
  // something, so a blank one is refused on the Client rather than by a round
  // trip that writes nothing.
  if (name.length === 0) {
    return mode === 'create' ? null : `Enter a name of 1 to ${ROOM_NAME_MAX_LENGTH} characters.`;
  }
  if (name.length > ROOM_NAME_MAX_LENGTH) {
    return `A room name is at most ${ROOM_NAME_MAX_LENGTH} characters. Shorten it to save.`;
  }
  return null;
}
