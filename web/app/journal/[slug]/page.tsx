"use client";

import { useParams } from "next/navigation";
import { JournalFeed } from "../../../components/JournalFeed";

/** One entry, open in the side panel (a sheet on a phone) over the journal list. */
export default function JournalEntryPage() {
  const params = useParams<{ slug: string }>();
  return <JournalFeed selectedSlug={String(params.slug || "")} />;
}
