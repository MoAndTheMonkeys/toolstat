import { LIMIT_TOOLS, type LimitSourceId, type LimitToolId, type ToolAccount } from "../src/shared/types";

/** Each limit tool's Main sign-in, as a snapshot lists them, then the given ones. */
export const signIns = (...extra: ToolAccount[]): ToolAccount[] => [...LIMIT_TOOLS.map((tool) => ({ source: tool, tool, dir: `/h/.${tool}`, name: "Main" })), ...extra];
export const second = (tool: LimitToolId): ToolAccount => ({ source: `${tool}@/h/.${tool}-second` as LimitSourceId, tool, dir: `/h/.${tool}-second`, name: "Second" });
