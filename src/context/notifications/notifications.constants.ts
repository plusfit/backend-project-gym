/**
 * Days during which a previous contact counts as recent. The admin warns
 * before contacting a client whose `clientLastContact.sentAt` falls inside it.
 */
export const RECENT_CONTACT_DAYS = 7;

/** Minutes after `sentAt` during which a mark-sent can still be undone. */
export const UNDO_SENT_WINDOW_MINUTES = 10;

export const UNDO_WINDOW_EXPIRED_MESSAGE = "Undo window expired";
