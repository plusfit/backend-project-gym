import {
    RECENT_CONTACT_DAYS,
    UNDO_SENT_WINDOW_MINUTES,
    UNDO_WINDOW_EXPIRED_MESSAGE,
} from "@/src/context/notifications/notifications.constants";

import { CampaignActor, CampaignReason } from "./schemas/campaign.schema";

/**
 * Days during which a previous contact counts as recent. The admin warns
 * before contacting a recipient whose `flags.lastContact.sentAt` falls inside it.
 */
export { RECENT_CONTACT_DAYS, UNDO_SENT_WINDOW_MINUTES, UNDO_WINDOW_EXPIRED_MESSAGE };

/** Every period key and generator day is computed in the gym's timezone. */
export const CAMPAIGN_TIMEZONE = "America/Montevideo";

/** Author of the `added` attempts the automatic generators record. */
export const SYSTEM_ACTOR: CampaignActor = { id: "system", name: "Sistema" };

/**
 * Default message of each automatic campaign. The first four are the texts the
 * admin used to open per notification in wa.me, with the name as {nombre}.
 */
export const AUTOMATIC_CAMPAIGN_DEFAULTS: Record<
    Exclude<CampaignReason, CampaignReason.SPECIAL_EVENT | CampaignReason.OTHER>,
    { title: string; messageTemplate: string }
> = {
    [CampaignReason.FIRST_TIME]: {
        title: "Primera vez",
        messageTemplate:
            "¡Hola {nombre}! ¿Cómo estás?\n\nTe escribimos desde +FIT para agradecerte por haber empezado con nosotros. Queríamos saber cómo te sentiste después de tu primera sesión y cómo viene esa recuperación muscular.\n\n¡Cualquier duda que tengas con los ejercicios, estamos para ayudarte! Nos vemos pronto.",
    },
    [CampaignReason.INACTIVITY]: {
        title: "Inactividad",
        messageTemplate: "Holaa {nombre}, te contactamos desde el +FIT porque te extrañamos",
    },
    [CampaignReason.BIRTHDAY]: {
        title: "Cumpleaños",
        messageTemplate:
            "¡Feliz cumpleaños, {nombre}!\n\nTodo el equipo de +FIT te desea un día increíble. ¡Esperamos verte pronto para celebrar juntos!\n\nEntra a nuestra app, que te dejamos un detalle especial...",
    },
    [CampaignReason.WEEKLY_GOAL]: {
        title: "Meta semanal",
        messageTemplate:
            "¡Felicitaciones, {nombre}!\n\nCompletaste tu semana de entrenamiento al 100%. Sabemos bien que requiere constancia y compromiso, y nos pone muy contentos ver tu evolución de cerca.\n\nGracias por confiar en nuestro equipo para acompañar tu proceso. ¡Nos vemos la semana que viene con la energía de siempre!",
    },
    [CampaignReason.OVERDUE_PAYMENT]: {
        title: "Recordatorio de pago",
        messageTemplate:
            "¡Hola {nombre}! ¿Cómo estás?\n\nTe escribimos desde +FIT para recordarte que tu cuota está pendiente de pago. Cuando puedas, acercate a recepción o escribinos por acá y lo coordinamos.\n\nSi ya la abonaste, ¡muchas gracias y disculpá la molestia! Te esperamos en el gym.",
    },
};
