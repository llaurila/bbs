---
name: bbs-messages
description: Implement numbered public message areas and reliable unread tracking
---

Messages are plain text with server-derived From and UTC date, To nick or All, subject/body, optional reply reference. Reply quotes each original line with > and adds Re: only once. Area-local unique monotonically increasing numbers, gaps allowed; never reuse deleted IDs. Ensure committed visibility order cannot skip late lower-number posts. Navigation uses existing committed numbers, not +/-1 assumptions. Pointer is a high-water mark, not a set of unread holes; jumping ahead marks earlier messages read by design. CAS max updates never regress across sessions. Counts reflect visible messages after pointer, not sequence arithmetic. Define empty/deleted area behavior. Test concurrent post, mark all, gaps, retry and quote formatting.
