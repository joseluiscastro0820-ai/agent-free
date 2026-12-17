"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { noteDraftKey, readDraft, writeDraft } from "@/lib/inbox/drafts";

interface ContactNoteInputProps {
  contactId: string;
  /** Saves the note; resolves true on success (the draft is then cleared). */
  onAdd: (text: string) => Promise<boolean>;
}

/**
 * Private-note box of the contact panel. What is typed is kept per contact in
 * localStorage as it is typed and restored when the contact is opened again;
 * it is removed once the note is saved. Mount with `key={contactId}` so the
 * initial state is read for the right contact.
 */
export function ContactNoteInput({ contactId, onAdd }: ContactNoteInputProps) {
  const t = useTranslations("Inbox.sidebar");
  const [text, setText] = useState(() => readDraft(noteDraftKey(contactId)));
  const [adding, setAdding] = useState(false);

  function handleChange(value: string) {
    setText(value);
    writeDraft(noteDraftKey(contactId), value);
  }

  async function handleAdd() {
    const note = text.trim();
    if (!note || adding) return;
    setAdding(true);
    try {
      const ok = await onAdd(note);
      if (ok) {
        setText("");
        writeDraft(noteDraftKey(contactId), "");
      }
    } finally {
      setAdding(false);
    }
  }

  return (
    <div>
      <div className="flex gap-2">
        <textarea
          value={text}
          onChange={(e) => handleChange(e.target.value)}
          placeholder={t("addNotePlaceholder")}
          aria-label={t("addNotePlaceholder")}
          rows={2}
          className="flex-1 resize-none rounded-lg border border-border bg-muted px-3 py-2 text-xs text-foreground placeholder-muted-foreground outline-none focus:border-primary/50"
        />
        <Button
          size="sm"
          className="h-auto bg-primary px-2 hover:bg-primary/90"
          onClick={handleAdd}
          disabled={!text.trim() || adding}
          aria-label={t("addNote")}
        >
          <Plus className="h-3 w-3" />
        </Button>
      </div>
      <p className="mt-1 px-1 text-[10px] text-muted-foreground">{t("noteLegend")}</p>
      <p className="px-1 text-[10px] text-muted-foreground">{t("noteAutosave")}</p>
    </div>
  );
}
