// Shared notification types - safe for client and server imports

/** The emails a member can turn off. Each one is checked where it is sent. */
export interface NotificationPreferences {
  /** An artist they support posted something new. */
  newContent: boolean;
  /** Someone commented on their content. */
  comments: boolean;
  /** Renewals, receipts and failed payments. */
  billing: boolean;
}

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  newContent: false,
  comments: true,
  billing: true,
};

/** Reads the stored JSON, filling in the default for anything missing or odd. */
export function readNotificationPreferences(stored: unknown): NotificationPreferences {
  const saved = (stored && typeof stored === 'object' ? stored : {}) as Record<string, unknown>;
  const pick = (key: keyof NotificationPreferences) =>
    typeof saved[key] === 'boolean' ? saved[key] : DEFAULT_NOTIFICATION_PREFERENCES[key];
  return {
    newContent: pick('newContent'),
    comments: pick('comments'),
    billing: pick('billing'),
  };
}
