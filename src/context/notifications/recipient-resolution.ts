import { toUruguayE164 } from "@/src/context/shared/utils/whatsapp-message.utils";

import { SkippedRecipient } from "./dto/bulk-send.dto";

export interface ResolvedRecipient {
    clientId: string;
    /** Display name used for {nombre}: the client's name, else its email, else "". */
    name: string;
    /** E.164 phone, e.g. +59899123456. */
    phone: string;
}

export interface RecipientResolution {
    recipients: ResolvedRecipient[];
    skipped: SkippedRecipient[];
}

/**
 * Turns requested client ids into reachable WhatsApp recipients, in request
 * order. Shared by bulk-send and notification campaigns so both drop the same
 * clients for the same reasons: not_found, no_phone, invalid_phone and
 * duplicate_phone (two clients sharing a handset would get the message twice).
 *
 * @param clientIds Requested ids. A repeated id resolves to the same phone, so it is
 *   reported as duplicate_phone, as bulk-send always did.
 * @param clients Client documents loaded for those ids.
 * @param takenPhones Phones already used by other recipients (e.g. of the same campaign).
 */
export function resolveRecipients(
    clientIds: string[],
    clients: any[],
    takenPhones: Iterable<string> = [],
): RecipientResolution {
    const byId = new Map(clients.map((client: any) => [String(client._id), client]));
    const seenPhones = new Set<string>(takenPhones);

    const recipients: ResolvedRecipient[] = [];
    const skipped: SkippedRecipient[] = [];

    for (const clientId of clientIds) {
        const client = byId.get(clientId);

        if (!client) {
            skipped.push({ clientId, name: null, reason: "not_found" });
            continue;
        }

        const name = client.userInfo?.name || client.email || null;
        const rawPhone = client.userInfo?.phone;

        if (!rawPhone) {
            skipped.push({ clientId, name, reason: "no_phone" });
            continue;
        }

        const phone = toUruguayE164(rawPhone);
        if (!phone) {
            skipped.push({ clientId, name, reason: "invalid_phone" });
            continue;
        }

        if (seenPhones.has(phone)) {
            skipped.push({ clientId, name, reason: "duplicate_phone" });
            continue;
        }

        seenPhones.add(phone);
        recipients.push({ clientId, phone, name: name ?? "" });
    }

    return { recipients, skipped };
}
