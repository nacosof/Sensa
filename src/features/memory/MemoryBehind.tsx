import { AskPage } from "../ask/AskPage";
import { TimelinePage } from "../timeline/TimelinePage";
import { ToolsPage } from "../tools/ToolsPage";
import { readLastMainPath } from "../../shared/layout/lastMainPath";

export function MemoryBehind() {
  const path = readLastMainPath();
  if (path.startsWith("/timeline")) return <TimelinePage />;
  if (path.startsWith("/tools")) return <ToolsPage />;
  return <AskPage />;
}
