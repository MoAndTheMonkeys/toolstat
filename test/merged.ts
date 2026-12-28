// The merged history in time order, as the page receives it.
import type { UsageRecord } from "@shared/types";
import type { HistoryDb } from "../src/main/history/db";

export const mergedRecords = (db: HistoryDb): UsageRecord[] => [...db.merged().values()].sort((a, b) => a.ts - b.ts);
