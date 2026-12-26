/** Rebuild the map from the reviewed graph in the selected data directory. */
import { settleGraphLayout } from "../src/core/layout-settle.ts";
import { stores } from "../src/server/stores.ts";

await settleGraphLayout(stores.graphStore, stores.chatStore, true);
