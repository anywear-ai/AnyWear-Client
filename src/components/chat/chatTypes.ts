/** The maximum size accepted by the Stylist composer. */
export const MAX_CHAT_MESSAGE_LENGTH = 1000;

/** Result of the application's guarded send operation. */
export interface SendResult {
  readonly ok: boolean;
}

export type ChatSend = (text: string) => Promise<SendResult>;
