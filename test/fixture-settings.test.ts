import { describe, expect, it } from "vitest";
import { folderKey, TOOL_IDS, withKnownFolders, type DataFolder } from "@shared/types";
import { FIXTURE_TOOLS, fixtureSettings } from "../scripts/measure/fixture.mjs";

describe("fixture settings", () => {
  it("name every tool Toolstat reads", () => {
    expect([...FIXTURE_TOOLS].sort()).toEqual([...TOOL_IDS].sort());
  });

  it("leave this computer's own folders unticked, so a run reads the fixture alone", () => {
    const s = fixtureSettings("/fx", { folders: { claude: ".claude/projects" } }) as { folders: DataFolder[]; seenFolders: string[] };
    const own = TOOL_IDS.map((kind) => ({ path: `/home/u/${kind}`, kind, exists: true }));
    const { folders } = withKnownFolders(s.folders, own, s.seenFolders);
    expect(folders.filter((f) => f.enabled).map(folderKey)).toEqual(s.folders.map(folderKey));
  });
});
