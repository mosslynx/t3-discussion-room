import { createFileRoute } from "@tanstack/react-router";

import { validateChatThreadDiscussionSearch } from "../components/chat/discussion.logic";

// _chat owns ChatView; omitting component avoids fetching an empty code-split chunk on entry.
export const Route = createFileRoute("/_chat/$environmentId/$threadId")({
  validateSearch: validateChatThreadDiscussionSearch,
});
