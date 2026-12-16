"use client";

import { memo } from "react";
import { format } from "date-fns";
import type { Locale } from "date-fns";
import { useTranslations } from "next-intl";
import { Bot, GitBranch, Megaphone, PhoneMissed, StickyNote, UserCheck } from "lucide-react";
import type { Profile } from "@/types";
import { str } from "@/lib/inbox/timeline";
import type { TimelineEvent, TimelineNote } from "@/lib/inbox/timeline";

function nameOf(profiles: Profile[], userId: string | null | undefined) {
  if (!userId) return null;
  return profiles.find((p) => p.user_id === userId)?.full_name || null;
}

/** Internal note card: amber, centered, clearly not a WhatsApp message. */
export const ThreadNote = memo(function ThreadNote({
  note,
  profiles,
  dateLocale,
}: {
  note: TimelineNote;
  profiles: Profile[];
  dateLocale: Locale;
}) {
  const t = useTranslations("Inbox.messageThread");
  const author = nameOf(profiles, note.user_id);
  return (
    <div className="mx-auto w-full max-w-[85%] rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2">
      <div className="mb-1 flex items-center gap-1.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">
        <StickyNote className="h-3 w-3" />
        <span>{t("noteLabel")}</span>
        {author && <span className="font-normal">· {author}</span>}
        <span className="ml-auto font-normal">
          {format(new Date(note.created_at), "HH:mm", { locale: dateLocale })}
        </span>
      </div>
      <p className="whitespace-pre-wrap break-words text-sm text-foreground">
        {note.note_text}
      </p>
    </div>
  );
});

/** One-line system event: stage change, assignment, AI pause/resume/handoff. */
export const ThreadEvent = memo(function ThreadEvent({
  event,
  profiles,
  dateLocale,
}: {
  event: TimelineEvent;
  profiles: Profile[];
  dateLocale: Locale;
}) {
  const t = useTranslations("Inbox.messageThread");
  const p = event.payload ?? {};
  const actor = nameOf(profiles, event.actor_user_id);
  const deal = str(p.order_code) ?? str(p.deal_title) ?? "";

  let Icon = GitBranch;
  let text = "";

  switch (event.type) {
    case "stage_changed":
      text = t("eventStageChanged", {
        deal,
        from: str(p.from) ?? "-",
        to: str(p.to) ?? "-",
      });
      break;
    case "deal_status": {
      const status = str(p.to) ?? "";
      const label =
        status === "won"
          ? t("eventDealWon", { deal })
          : status === "lost"
            ? t("eventDealLost", { deal })
            : t("eventDealReopened", { deal });
      text = label;
      break;
    }
    case "assigned": {
      Icon = UserCheck;
      const to = str(p.to);
      text = to
        ? t("eventAssigned", { name: nameOf(profiles, to) ?? t("assigned") })
        : t("eventUnassigned");
      break;
    }
    case "ai_paused":
      Icon = Bot;
      text = t("eventAiPaused");
      break;
    case "ai_resumed":
      Icon = Bot;
      text = t("eventAiResumed");
      break;
    case "ai_handoff": {
      Icon = Bot;
      const summary = str(p.summary);
      text = summary
        ? t("eventAiHandoff", { summary })
        : t("eventAiHandoffNoSummary");
      break;
    }
    case "call":
      Icon = PhoneMissed;
      text = p.notice_sent === true ? t("eventCall") : t("eventCallNoNotice");
      break;
    case "ad_referral": {
      Icon = Megaphone;
      const headline = str(p.headline);
      text = headline
        ? t("eventAdReferral", { headline })
        : t("eventAdReferralNoHeadline");
      break;
    }
    default:
      return null;
  }

  const showActor =
    actor &&
    event.type !== "assigned" &&
    event.type !== "ai_handoff" &&
    event.type !== "ad_referral";

  return (
    <div className="flex items-center justify-center">
      <span className="inline-flex max-w-[90%] items-center gap-1.5 rounded-full bg-muted px-3 py-1 text-[11px] text-muted-foreground">
        <Icon className="h-3 w-3 shrink-0" />
        <span className="min-w-0 break-words">
          {text}
          {showActor ? ` · ${actor}` : ""}
        </span>
        <span className="shrink-0 opacity-70">
          {format(new Date(event.created_at), "HH:mm", { locale: dateLocale })}
        </span>
      </span>
    </div>
  );
});
